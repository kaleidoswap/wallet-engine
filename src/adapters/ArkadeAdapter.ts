/**
 * Arkade Protocol Adapter
 * Implements IProtocolAdapter using @arkade-os/sdk v0.4.x.
 *
 * Amounts are sats; `wallet.getBalance()` carries `assets: { assetId, amount }[]`
 * and asset metadata resolves via `wallet.assetManager.getAssetDetails(assetId)`.
 */

import { IProtocolAdapter, type ProtocolConfig } from "./IProtocolAdapter";
import { resolveWalletSeed } from "../lib/wallet-seed";
import { HDKey } from "@scure/bip32";
import { signLnMessage, verifyLnMessage } from "../lib/ln-message-sign";
import { log } from "../lib/log";
import {
  getArkadeBalanceCached,
  getArkadeVtxosCached,
  invalidateArkadeSnapshotCache,
} from "../lib/arkade-snapshot-cache";
import { arkadeClientManager } from "../lib/arkade-client-manager";
import {
  SharedClientConnection,
  assertOwnedSession,
  sessionSupersededError,
  type WalletSessionToken,
} from "../lib/wallet-session";
import { arkadeIntentsClientManager } from "../lib/arkade-intents-client-manager";
import { cleanupLegacyArkadeSwapsDb } from "../lib/legacy-arkade-swaps-cleanup";
import {
  ArkadeIntentsLightning,
  transactionStatusOf,
  type ArkadeLightningReconcileReport,
  type ArkadeLightningSendQuote,
  type ArkadeLightningSwap,
} from "../lib/arkade-intents-lightning";
import {
  Ramps,
  canSpendOffchain,
  isValidArkAddress,
  type ExtendedVirtualCoin,
  type Wallet,
  type ArkTransaction,
  type ExtendedCoin,
  type Asset as ArkAsset,
} from "@arkade-os/sdk";
import { ArkadeConfig } from "../types/arkade";
import { PROTOCOL_OPERATIONS, ARKADE_LIGHTNING_OPERATIONS } from "../capabilities/operations";
import {
  formatSats,
  formatUnits,
  getAssetMetadata,
  getAssetName,
  getAssetPrecision,
  getAssetTicker,
  normalizeVtxos,
  summarizeBtcVtxos,
  selectVtxosByExpiry,
  sortVtxosByExpiry,
  toNumber,
  toPositiveIntegerBigInt,
  toStringValue,
} from "../lib/arkade-helpers";
import { convertArkTxToUnifiedAll } from "../lib/arkade-converters";
import { applyTransactionFilter } from "../lib/transaction-filter";
import { decodeBolt11Invoice } from "../lib/bolt11";
import { stripLightningScheme } from "../lib/lightning-uri";
import {
  ProtocolType,
  Layer,
  NodeInfo,
  UnifiedAsset,
  UnifiedTransaction,
  InvoiceRequest,
  Invoice,
  DecodedInvoice,
  PaymentRequest,
  PaymentResult,
  PaymentStatus,
  Address,
  ConnectionInfo,
  TransactionFilter,
  QuoteRequest,
  Quote,
  SwapResult,
  CapabilityError,
  ProtocolError,
  ConnectionError,
  ErrorCode,
  TransactionStatus,
} from "../types/base";

/** Bare bolt11 prefixes (lnbc / lntb / lnbcrt / lnsb) — case-insensitive. */
function isLightningInvoice(value: string): boolean {
  if (!value) return false;
  // Same `lightning:` normalisation as the spend policy (finding 13).
  const body = stripLightningScheme(value).toLowerCase();
  return /^ln(bc|tb|bcrt|sb)/.test(body);
}

/**
 * An `ark1`/`tark1` prefix is NOT enough: bark (Second's Ark) mints addresses
 * under the same HRP. The two payloads differ — Arkade encodes 65 bytes
 * (version + server key + VTXO key), bark 75 — and each SDK's validator
 * rejects the other's, so ask the SDK rather than the prefix.
 */
function isArkadeAddress(value: string): boolean {
  return isValidArkAddress(value.trim());
}

export class ArkadeAdapter implements IProtocolAdapter {
  readonly protocolName: ProtocolType = "ARKADE";
  readonly supportedLayers: Layer[] = ["BTC_ARKADE", "BTC_L1", "ARKADE_ARKADE"];
  readonly version = "1.0.0";
  /** Lightning operations appear only while an Arkade Intents venue is live. */
  get capabilities() {
    return this.intents?.isAvailable()
      ? [...PROTOCOL_OPERATIONS.ARKADE, ...ARKADE_LIGHTNING_OPERATIONS]
      : PROTOCOL_OPERATIONS.ARKADE;
  }

  private config: ArkadeConfig | null = null;
  /**
   * Ownership token of the wallet THIS instance's connect() installed on the
   * shared arkadeClientManager. A later connect() on any instance replaces the
   * wallet; every operation checks the token so this instance then fails
   * closed instead of spending from the replacement.
   */
  private session: WalletSessionToken | null = null;
  private readonly connection = new SharedClientConnection({
    ownsSession: (token) => arkadeClientManager.ownsSession(token),
    release: () => arkadeClientManager.disconnect(),
    cancelInitialize: (pending) => arkadeClientManager.cancelInitialize(pending),
  });
  private connectAttempt = 0;
  private assetDetailsCache = new Map<string, Record<string, unknown> | null>();
  private intents: ArkadeIntentsLightning | null = null;
  private arkNetwork: string | null = null;

  // =========================================================================
  // Connection Management
  // =========================================================================

  async connect(config: ProtocolConfig): Promise<void> {
    const arkadeConfig = config as ArkadeConfig;

    if (!arkadeConfig.mnemonic) {
      throw new ConnectionError("Wallet recovery secret is required for Arkade wallet", "ARKADE");
    }
    if (!arkadeConfig.arkServerUrl) {
      throw new ConnectionError("arkServerUrl is required for Arkade wallet", "ARKADE");
    }

    // The singleton tears the previous wallet down before it opens the new one,
    // so drop the previous binding and its secret first: a failed re-connect
    // must leave nothing this adapter could still sign with.
    const attempt = ++this.connectAttempt;
    const replaced = arkadeClientManager.ownsSession(this.session);
    this.clearSession();
    let session: WalletSessionToken | null = null;
    try {
      // The previous wallet's venue must not outlive it. Not awaited: a
      // disconnect() must not slip in before open() starts tracking.
      if (replaced) void arkadeIntentsClientManager.dispose();
      await this.connection.open(
        () => arkadeClientManager.initialize(arkadeConfig),
        (token) => {
          session = token;
          this.session = token;
          this.config = arkadeConfig;
        },
      );
      const installed = session;
      log.info("[ArkadeAdapter] Connected to Arkade successfully");

      // Boltz swaps are retired; drop their store unless it still tracks funds.
      void cleanupLegacyArkadeSwapsDb();

      const intents = new ArkadeIntentsLightning({
        config: arkadeConfig.intents ?? {},
        getWallet: () => this.wallet(),
        getNetwork: () => this.getArkNetwork(),
        arkServerUrl: arkadeConfig.arkServerUrl,
        fund: async (address, amount) => {
          // Fund from the wallet that approved the quote, never a later one.
          if (this.session !== installed) throw sessionSupersededError("ARKADE");
          return String((await this.sendBtcOnchain({ address, amount })).txid ?? "");
        },
      });
      this.intents = intents;
      // Opt-in: a host that wires its own venue still gets the Lightning paths.
      if (arkadeConfig.intents) await intents.start();
      if (this.session !== installed) throw sessionSupersededError("ARKADE");
    } catch (error: unknown) {
      // Fail closed: no config to sign with, no Intents venue, and no wallet
      // left live for an adapter that reports its connect() as failed. A later
      // connect() on this instance keeps what it installed.
      if (attempt === this.connectAttempt) {
        this.clearSession();
        if (arkadeClientManager.ownsSession(session)) await arkadeClientManager.disconnect();
      }
      const msg = error instanceof Error ? error.message : String(error);
      throw new ConnectionError(`Failed to connect to Arkade: ${msg}`, "ARKADE");
    }
  }

  /**
   * Tear down the wallet this instance installed. An instance whose wallet was
   * already replaced by a later connect() only forgets its binding: it must
   * not tear down the wallet another instance now owns.
   */
  async disconnect(): Promise<void> {
    // Close the Intents transport first so it never uses the wallet after
    // teardown. Defensive: Intents is host-initialized, so this no-ops when the
    // host never wired it.
    const owned = arkadeClientManager.ownsSession(this.session);
    this.clearSession();
    const cancelled = this.connection.cancel();
    if (owned) {
      await arkadeIntentsClientManager.dispose();
      await arkadeClientManager.disconnect();
    }
    await cancelled;
    log.info("[ArkadeAdapter] Disconnected from Arkade");
  }

  private clearSession(): void {
    this.intents?.stop();
    this.intents = null;
    this.session = null;
    this.config = null;
    this.arkNetwork = null;
    this.assetDetailsCache = new Map();
  }

  isConnected(): boolean {
    return arkadeClientManager.ownsSession(this.session);
  }

  /** NOT_CONNECTED before/after this instance's own session, SESSION_SUPERSEDED once replaced. */
  private assertConnected(): void {
    assertOwnedSession("ARKADE", this.session, (token) => arkadeClientManager.ownsSession(token));
  }

  /** The shared wallet, only while this instance's session still owns it. */
  private wallet(): ReturnType<typeof arkadeClientManager.getWallet> {
    this.assertConnected();
    return arkadeClientManager.getWallet();
  }

  async getConnectionInfo(): Promise<ConnectionInfo> {
    this.assertConnected();
    return {
      protocol: "ARKADE",
      connected: true,
      network: this.config?.network ?? "signet",
      syncStatus: { synced: true, progress: 100 },
    };
  }

  // =========================================================================
  // Asset Operations
  // =========================================================================

  async listAssets(): Promise<UnifiedAsset[]> {
    this.assertConnected();
    try {
      const wallet = this.wallet();
      // Both reads go through the shared snapshot — the summary reuses the
      // same getBalance() RPC instead of issuing a second one.
      const rawBalance = await getArkadeBalanceCached(wallet);
      const balance = await this.getWalletBalanceSummary(wallet);
      const totalSats = balance.total;
      const preconfirmed = balance.preconfirmed;

      const btcAsset: UnifiedAsset = {
        id: "BTC",
        name: "Bitcoin (Arkade)",
        ticker: "BTC",
        precision: 8,
        protocol: "ARKADE",
        layer: "BTC_ARKADE",
        balance: {
          total: totalSats,
          // preconfirmed VTXOs are spendable (canSpendOffchain excludes the
          // spent/swept/exiting states),
          // so they count as available just like settled ones.
          available: balance.available,
          pending: 0,
          locked: 0,
          totalDisplay: formatSats(totalSats),
          availableDisplay: formatSats(balance.available),
        },
        capabilities: {
          canSend: true,
          canReceive: true,
          canSwap: false,
          supportsLightning: false,
          supportsOnchain: true,
        },
        metadata: {
          boarding: balance.boardingTotal,
          settled: balance.settled,
          preconfirmed,
          recoverable: balance.recoverable,
        },
      };

      const rawAssets = Array.isArray(rawBalance?.assets) ? rawBalance.assets : [];
      const arkadeAssets = await Promise.all(
        rawAssets
          .filter(
            (entry: ArkAsset) =>
              toStringValue(entry?.assetId) !== "" && toNumber(entry?.amount) > 0,
          )
          .map(async (entry: ArkAsset) => {
            const assetId = toStringValue(entry.assetId);
            const amount = toNumber(entry.amount);
            const details = await this.getCachedAssetDetails(wallet, assetId);
            const metadata = getAssetMetadata(details);
            const precision = getAssetPrecision(metadata);
            const ticker = getAssetTicker(assetId, metadata);
            const name = getAssetName(assetId, ticker, metadata);
            const icon = typeof metadata?.icon === "string" ? metadata.icon : undefined;

            const asset: UnifiedAsset = {
              id: assetId,
              name,
              ticker,
              precision,
              protocol: "ARKADE",
              layer: "ARKADE_ARKADE",
              balance: {
                total: amount,
                available: amount,
                pending: 0,
                locked: 0,
                totalDisplay: formatUnits(amount, precision),
                availableDisplay: formatUnits(amount, precision),
              },
              icon,
              capabilities: {
                canSend: true,
                canReceive: true,
                canSwap: false,
                supportsLightning: false,
                supportsOnchain: false,
              },
              // Don't spread `details` — the Arkade SDK returns BigInt /
              // Uint8Array fields (totalSupply, raw identifiers) that crash
              // chrome.runtime.sendMessage with "Could not serialize message".
              metadata: {
                arkadeAssetId: assetId,
                decimals: precision,
              },
            };

            return asset;
          }),
      );

      return [btcAsset, ...arkadeAssets];
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to list assets: ${msg}`, "ARKADE", "LIST_ASSETS_ERROR");
    }
  }

  async getAsset(assetId: string): Promise<UnifiedAsset> {
    const assets = await this.listAssets();
    const asset = assets.find((a) => a.id === assetId || a.ticker === assetId);
    if (!asset) {
      throw new ProtocolError(`Asset not found: ${assetId}`, "ARKADE", "ASSET_NOT_FOUND");
    }
    return asset;
  }

  async getAssetBalance(assetId: string): Promise<UnifiedAsset["balance"]> {
    if (assetId === "BTC" || assetId.toLowerCase() === "btc") {
      const asset = await this.getAsset("BTC");
      return asset.balance;
    }

    const asset = await this.getAsset(assetId);
    return asset.balance;
  }

  /** Drop the shared snapshot so the next balance/VTXO read reaches Ark. */
  async refreshBalances(): Promise<void> {
    invalidateArkadeSnapshotCache();
  }

  // =========================================================================
  // Transaction Operations
  // =========================================================================

  async listTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]> {
    this.assertConnected();
    try {
      const wallet = this.wallet();
      const history: ArkTransaction[] = await wallet.getTransactionHistory();

      const resolveDetails = (assetId: string) => this.getCachedAssetDetails(wallet, assetId);
      const expanded = await Promise.all(
        (history ?? []).map((item: ArkTransaction) =>
          convertArkTxToUnifiedAll(item, resolveDetails),
        ),
      );
      const validTxs: UnifiedTransaction[] = expanded.flat();

      return applyTransactionFilter(validTxs, filter);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(
        `Failed to list transactions: ${msg}`,
        "ARKADE",
        "LIST_TRANSACTIONS_ERROR",
      );
    }
  }

  async getTransaction(txId: string): Promise<UnifiedTransaction> {
    const txs = await this.listTransactions();
    const tx = txs.find((t) => t.id === txId);
    if (!tx) {
      throw new ProtocolError(`Transaction not found: ${txId}`, "ARKADE", "TX_NOT_FOUND");
    }
    return tx;
  }

  // =========================================================================
  // Payment Operations
  // =========================================================================

  /** Never answer a Lightning request with an Ark address. */
  async createInvoice(request: InvoiceRequest): Promise<Invoice> {
    this.assertConnected();
    if (request.layer === "BTC_LN") {
      const receive = await this.requireIntents().createReceive(request.amount ?? 0, { amountSide: "from" });
      return {
        invoice: receive.invoice,
        paymentHash: receive.paymentHash,
        amount: receive.payAmountSats,
        expiresAt: receive.invoiceExpiresAt * 1000,
        description: request.description ?? "Lightning into Arkade via Arkade Intents",
      };
    }
    try {
      const wallet = this.wallet();
      const address: string = await wallet.getAddress();
      return {
        invoice: address,
        paymentHash: "",
        amount: request.amount,
        expiresAt: Date.now() + (request.expirySeconds ?? 3600) * 1000,
        description: request.description ?? "Arkade receiving address",
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to create invoice: ${msg}`, "ARKADE", "CREATE_INVOICE_ERROR");
    }
  }

  async decodeInvoice(invoice: string): Promise<DecodedInvoice> {
    const destination = invoice.trim();
    if (isArkadeAddress(destination)) {
      return { paymentHash: "", expiresAt: 0, destination };
    }
    if (isLightningInvoice(destination)) {
      try {
        const decoded = decodeBolt11Invoice(stripLightningScheme(destination));
        return {
          paymentHash: decoded.paymentHash,
          amount: decoded.amountSat == null ? undefined : Number(decoded.amountSat),
          amountMsat: decoded.amountMsat == null ? undefined : Number(decoded.amountMsat),
          expiresAt: decoded.expiresAtUnixSeconds * 1000,
          destination,
        };
      } catch (error: unknown) {
        throw new ProtocolError(
          "Invalid Arkade Lightning invoice",
          "ARKADE",
          "INVALID_INVOICE",
          error,
        );
      }
    }
    throw new ProtocolError(
      "Input is neither an Arkade address nor a valid Lightning invoice",
      "ARKADE",
      "INVALID_INVOICE",
    );
  }

  defaultLightningFeeSats(amountSats: number): number | undefined {
    return this.intents?.feeCeiling(amountSats)
  }

  async sendPayment(request: PaymentRequest): Promise<PaymentResult> {
    this.assertConnected();

    // Checked before the amount so a bolt11 never falls through to send().
    if (isLightningInvoice(request.invoice)) {
      // Calling sendPayment is the approval to pay this invoice; the fee is
      // bounded by `maxFeeSats` (or the configured ceiling) before funding.
      const intents = this.requireIntents();
      const quote = await intents.quoteSend(request.invoice, { maxFeeSats: request.maxFeeSats });
      const swap = await intents.executeSend(quote.id, { maxFeeSats: request.maxFeeSats });
      return {
        paymentHash: quote.paymentHash,
        txid: swap.fundingTxid,
        amount: quote.invoiceAmountSats,
        fee: quote.feeSats,
        feeKnown: true,
        status: transactionStatusOf(swap.status) as TransactionStatus,
        timestamp: Date.now(),
      };
    }

    // Non-Lightning destinations: existing Ark / on-chain BTC path.
    if (!request.amount || request.amount <= 0) {
      throw new ProtocolError("Amount is required for Arkade payments", "ARKADE", "INVALID_AMOUNT");
    }
    try {
      const txid = await this.sendBtcOffchain(request.invoice, request.amount);
      return {
        paymentHash: txid,
        amount: request.amount,
        fee: 0,
        // Ark VTXO sends are immediately valid once send() resolves.
        // On-chain destinations still need confirmation, so callers should
        // keep polling via getPaymentStatus.
        status: (isArkadeAddress(request.invoice) ? "confirmed" : "pending") as TransactionStatus,
        timestamp: Date.now(),
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to send payment: ${msg}`, "ARKADE", "SEND_PAYMENT_ERROR");
    }
  }

  // =========================================================================
  // Lightning over Arkade Intents
  // =========================================================================

  private requireIntents(): ArkadeIntentsLightning {
    this.assertConnected();
    if (!this.intents) {
      throw new ProtocolError("Lightning on Arkade needs Arkade Intents", "ARKADE", "NOT_CONFIGURED");
    }
    return this.intents;
  }

  private async getArkNetwork(): Promise<string> {
    if (this.arkNetwork) return this.arkNetwork;
    const session = this.session;
    const info = await this.wallet().arkProvider.getInfo();
    if (this.session !== session) throw sessionSupersededError("ARKADE");
    this.arkNetwork = String(info?.network ?? "");
    return this.arkNetwork;
  }

  /** Quote paying a bolt11 from Arkade. Persists the quote; moves nothing. */
  async quoteLightningSend(invoice: string, opts?: { maxFeeSats?: number }): Promise<ArkadeLightningSendQuote> {
    return this.requireIntents().quoteSend(invoice, opts);
  }

  /** Fund a quote the user approved. Resolves `pending`; poll `getLightningSwap`. */
  async executeLightningSend(quoteId: string): Promise<ArkadeLightningSwap> {
    const swap = await this.requireIntents().executeSend(quoteId);
    invalidateArkadeSnapshotCache();
    return swap;
  }

  async getLightningSwap(id: string): Promise<ArkadeLightningSwap | null> {
    return this.requireIntents().getSwap(id);
  }

  async listLightningSwaps(): Promise<ArkadeLightningSwap[]> {
    return this.requireIntents().listSwaps();
  }

  async refundLightningSend(id: string): Promise<ArkadeLightningSwap> {
    return this.requireIntents().refundSend(id);
  }

  /** One claim/refund pass; call from the host scheduler (e.g. an MV3 alarm). */
  async reconcileLightningSwaps(): Promise<ArkadeLightningReconcileReport | null> {
    return this.requireIntents().reconcile();
  }

  /** Resolve public payment IDs against transaction history. */
  async getPaymentStatus(paymentHash: string): Promise<PaymentStatus> {
    // Disconnection is a lookup failure, not evidence that payment is pending.
    this.assertConnected();
    if (!paymentHash) {
      return { paymentHash, status: "pending" as TransactionStatus };
    }
    const swap = await this.intents?.findByPaymentHash(paymentHash);
    if (swap) {
      return {
        paymentHash,
        status: transactionStatusOf(swap.status) as TransactionStatus,
        amount: swap.lightningAmountSats,
        fee: swap.feeSats,
        timestamp: swap.createdAt * 1000,
        ...(swap.failureReason ? { error: swap.failureReason } : {}),
      };
    }
    try {
      const wallet = this.wallet();
      const history = await wallet.getTransactionHistory();
      // Unused key fields are empty strings; `paymentHash` is non-empty here.
      const match = history.find(({ key }) =>
        [key?.arkTxid, key?.commitmentTxid, key?.boardingTxid].includes(paymentHash),
      );
      if (!match) {
        return { paymentHash, status: "pending" as TransactionStatus };
      }
      return {
        paymentHash,
        status: (match.settled ? "confirmed" : "pending") as TransactionStatus,
        amount: Math.abs(match.amount),
        timestamp: match.createdAt || Date.now(),
      };
    } catch (error: unknown) {
      log.warn("[ArkadeAdapter] getPaymentStatus history lookup failed:", error);
      return { paymentHash, status: "unknown" as TransactionStatus };
    }
  }

  // =========================================================================
  // Address Operations
  // =========================================================================

  async getReceiveAddress(assetId?: string): Promise<Address> {
    this.assertConnected();
    try {
      const wallet = this.wallet();

      // 'onchain' or 'boarding' → return on-chain boarding address
      if (assetId === "onchain" || assetId === "boarding") {
        const address: string = await wallet.getBoardingAddress();
        return { address, format: "BTC_ADDRESS", asset: "BTC" };
      }

      // Default → Ark address (off-chain)
      const address: string = await wallet.getAddress();
      return {
        address,
        format: "ARKADE_ADDRESS",
        asset: assetId && assetId !== "BTC" ? assetId : "BTC",
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(
        `Failed to get receive address: ${msg}`,
        "ARKADE",
        "GET_ADDRESS_ERROR",
      );
    }
  }

  // =========================================================================
  // Node & Balance Operations
  // =========================================================================

  async getNodeInfo(): Promise<NodeInfo> {
    this.assertConnected();
    try {
      const wallet = this.wallet();
      const balance = await this.getWalletBalanceSummary(wallet);
      const spendableSats = balance.available;
      return {
        channelsBalanceMsat: spendableSats * 1000,
        maxPayableMsat: spendableSats * 1000,
        onchainBalanceMsat: balance.boardingConfirmed * 1000,
        pendingOnchainBalanceMsat: balance.boardingUnconfirmed * 1000,
        maxReceivableMsat: 0,
        inboundLiquidityMsats: 0,
        connectedPeers: [],
        utxos: 0,
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to get node info: ${msg}`, "ARKADE", "NODE_INFO_ERROR");
    }
  }

  async getBtcBalance(): Promise<{ confirmed: number; unconfirmed: number; total: number }> {
    this.assertConnected();
    try {
      const wallet = this.wallet();
      const balance = await this.getWalletBalanceSummary(wallet);
      // preconfirmed VTXOs are spendable (canSpendOffchain excludes the
      // spent/swept/exiting states),
      // so include them in `confirmed` so the Withdraw UI sees the full spendable balance.
      const confirmed = balance.available; // settled + preconfirmed
      const total = balance.total;
      const unconfirmed = Math.max(total - confirmed, 0);
      return { confirmed, unconfirmed, total };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to get BTC balance: ${msg}`, "ARKADE", "BALANCE_ERROR");
    }
  }

  async listChannels(): Promise<[]> {
    return [];
  }

  async listPayments(): Promise<{ payments?: unknown[] }> {
    const txs = await this.listTransactions();
    return { payments: txs };
  }

  /**
   * All VTXOs, sorted by batchExpiry ascending, so consumers see soon-to-expire
   * VTXOs first and manual coin selection picks the shortest-lived coins.
   */
  async getVtxos(): Promise<Record<string, unknown>[]> {
    this.assertConnected();
    try {
      const wallet = this.wallet();
      const vtxos = await getArkadeVtxosCached(wallet);
      const sorted = sortVtxosByExpiry(vtxos);
      return normalizeVtxos(sorted).map((vtxo) => ({
        txid: vtxo.txid,
        vout: vtxo.vout,
        value: vtxo.value,
        state: vtxo.state,
        batchTxid: vtxo.batchTxid,
        batchExpiry: vtxo.batchExpiry,
        createdAt: vtxo.createdAt,
        assets: vtxo.assets,
      }));
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to get VTXOs: ${msg}`, "ARKADE", "GET_VTXOS_ERROR");
    }
  }

  async getBoardingUtxos(): Promise<Record<string, unknown>[]> {
    this.assertConnected();
    try {
      const wallet = this.wallet();
      const utxos: ExtendedCoin[] = await wallet.getBoardingUtxos();
      return (utxos ?? []).map((u: ExtendedCoin) => ({
        txid: u.txid,
        vout: u.vout,
        value: u.value,
        confirmed: u.status?.confirmed ?? false,
      }));
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(
        `Failed to get boarding UTXOs: ${msg}`,
        "ARKADE",
        "GET_BOARDING_UTXOS_ERROR",
      );
    }
  }

  /**
   * Onboard — settle boarding UTXOs into VTXOs via a Commitment Transaction.
   * Requires a confirmed boarding UTXO; returns the commitment txid.
   */
  async onboard(): Promise<{ txid: string }> {
    this.assertConnected();
    try {
      const wallet = this.wallet();
      // Get current fee info from server
      const info = await wallet.arkProvider.getInfo();
      const commitmentTxid: string = await new Ramps(wallet).onboard(info.fees);
      invalidateArkadeSnapshotCache();
      return { txid: commitmentTxid };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Onboard failed: ${msg}`, "ARKADE", "ONBOARD_ERROR");
    }
  }

  /**
   * Offboard — collaborative exit: VTXOs back to an on-chain UTXO.
   * @param address  Bitcoin on-chain destination (bc1/tb1)
   * @param amount   Optional sats; undefined = exit all
   */
  async offboard(address: string, amount?: number): Promise<{ txid: string }> {
    this.assertConnected();
    if (!address) {
      throw new ProtocolError(
        "Destination address required for offboard",
        "ARKADE",
        "INVALID_ADDRESS",
      );
    }
    if (amount !== undefined && (!Number.isInteger(amount) || amount <= 0)) {
      throw new ProtocolError(
        `Invalid offboard amount: ${amount} (must be a positive integer of sats)`,
        "ARKADE",
        "INVALID_AMOUNT",
      );
    }
    try {
      const wallet = this.wallet();
      const info = await wallet.arkProvider.getInfo();
      const exitTxid: string = await new Ramps(wallet).offboard(
        address,
        info.fees,
        amount !== undefined ? BigInt(amount) : undefined,
      );
      invalidateArkadeSnapshotCache();
      return { txid: exitTxid };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Offboard failed: ${msg}`, "ARKADE", "OFFBOARD_ERROR");
    }
  }

  async listTransfers(_options?: { asset_id?: string }): Promise<{ transfers: [] }> {
    return { transfers: [] };
  }

  // =========================================================================
  // Asset / On-chain Send
  // =========================================================================

  async sendAsset(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.assertConnected();

    const request = (params ?? {}) as {
      assetId?: string;
      amount?: number | string | bigint;
      recipientId?: string;
    };

    const assetId = toStringValue(request.assetId);
    const amount = toPositiveIntegerBigInt(request.amount);
    const recipientId = toStringValue(request.recipientId);

    if (!assetId) {
      throw new ProtocolError("Asset ID is required", "ARKADE", "INVALID_ASSET");
    }
    if (!recipientId) {
      throw new ProtocolError("Recipient address is required", "ARKADE", "INVALID_ADDRESS");
    }
    if (amount <= 0n) {
      throw new ProtocolError("Amount must be greater than zero", "ARKADE", "INVALID_AMOUNT");
    }

    try {
      const wallet = this.wallet();
      const txid: string = await wallet.send({
        address: recipientId,
        assets: [{ assetId, amount }],
      });
      invalidateArkadeSnapshotCache();
      return { txid };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to send Arkade asset: ${msg}`, "ARKADE", "SEND_ASSET_ERROR");
    }
  }

  async sendBtcOnchain(params: {
    address: string;
    amount: number;
    feeRate?: number;
  }): Promise<Record<string, unknown>> {
    this.assertConnected();
    if (params.feeRate !== undefined) {
      throw new CapabilityError("Arkade on-chain sends do not take a fee rate", "ARKADE");
    }
    try {
      const txid = await this.sendBtcOffchain(params.address, params.amount);
      return { txid };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new ProtocolError(`Failed to send BTC: ${msg}`, "ARKADE", "SEND_BTC_ERROR");
    }
  }

  // =========================================================================
  // Swap Operations (Not supported)
  // =========================================================================

  supportsSwaps(): boolean {
    return false;
  }

  async getSwapQuote(_request: QuoteRequest): Promise<Quote> {
    throw new ProtocolError("Not supported", "ARKADE", "NOT_SUPPORTED");
  }

  async executeSwap(_quote: Quote): Promise<SwapResult> {
    throw new ProtocolError("Not supported", "ARKADE", "NOT_SUPPORTED");
  }

  async getSwapStatus(_swapId: string): Promise<SwapResult> {
    throw new ProtocolError("Not supported", "ARKADE", "NOT_SUPPORTED");
  }

  // =========================================================================
  // Message Signing
  // =========================================================================

  async signMessage(message: string): Promise<string> {
    // Same invariant as Spark: never sign for a wallet that is not live, and
    // never with a secret left over from a wallet that was torn down.
    this.assertConnected();
    if (!this.config?.mnemonic) {
      throw new ProtocolError("Wallet mnemonic not available", "ARKADE", "NOT_CONNECTED");
    }
    const seed = resolveWalletSeed(this.config.mnemonic);
    const node = HDKey.fromMasterSeed(seed).derive("m/138'/1");
    if (!node.privateKey) {
      throw new ProtocolError(
        "Failed to derive message-signing key",
        "ARKADE",
        "KEY_DERIVATION_ERROR",
      );
    }
    return signLnMessage(message, node.privateKey);
  }

  async verifyMessage(message: string, signature: string): Promise<string> {
    return verifyLnMessage(message, signature);
  }

  // =========================================================================
  // Private Helpers
  // =========================================================================

  /**
   * Off-chain BTC transfer to an Arkade address. `send` rejects any other
   * address; `sendOnchain` spends on-chain contract coins, not VTXOs.
   */
  private async sendBtcOffchain(address: string, amount: number): Promise<string> {
    const wallet = this.wallet();
    const selectedVtxos = await this.selectSpendableBtcVtxos(wallet, amount);
    const txid = await wallet.send({
      recipients: [{ address, amount }],
      ...(selectedVtxos ? { selectedVtxos } : {}),
    });
    invalidateArkadeSnapshotCache();
    return txid;
  }

  /**
   * Pre-select spendable BTC VTXOs for `send` using the expiry-first policy.
   * Returns `undefined` (not `[]`) when no override applies, letting the SDK fall
   * back to its own selection. Mixed-asset VTXOs are filtered out.
   */
  private async selectSpendableBtcVtxos(
    wallet: Wallet,
    targetSats: number,
  ): Promise<ExtendedVirtualCoin[] | undefined> {
    if (!Number.isFinite(targetSats) || targetSats <= 0) return undefined;
    try {
      // Deliberately NOT the snapshot cache: coin selection from a stale
      // VTXO list could double-select a just-spent VTXO. Always fresh here.
      // The SDK applies its spending gates to this read, not to explicit inputs.
      const raw =
        typeof wallet.getSpendableVtxos === "function"
          ? await wallet.getSpendableVtxos({ withRecoverable: false, genericallySpendableOnly: true })
          : await (wallet as Wallet).getVtxos();
      const list: ExtendedVirtualCoin[] = Array.isArray(raw)
        ? raw
        : Array.isArray((raw as { vtxos?: unknown[] } | null | undefined)?.vtxos)
          ? (raw as { vtxos: ExtendedVirtualCoin[] }).vtxos
          : [];
      const spendableBtc = list.filter((vtxo) => {
        if (!canSpendOffchain(vtxo, { timestamp: new Date() })) return false;
        // Exclude VTXOs carrying assets — send() would either reject
        // them or accidentally burn the asset side. Pure BTC only.
        const assets = (vtxo as unknown as { assets?: unknown[] }).assets;
        if (Array.isArray(assets) && assets.length > 0) return false;
        return true;
      });
      const selected = selectVtxosByExpiry(spendableBtc, targetSats);
      return selected ?? undefined;
    } catch (error) {
      log.warn(
        "[ArkadeAdapter] selectSpendableBtcVtxos failed; falling back to SDK default selection:",
        error,
      );
      return undefined;
    }
  }

  private async getWalletBalanceSummary(wallet: Wallet): Promise<{
    boardingConfirmed: number;
    boardingUnconfirmed: number;
    boardingTotal: number;
    settled: number;
    preconfirmed: number;
    available: number;
    recoverable: number;
    total: number;
  }> {
    const balance = await getArkadeBalanceCached(wallet);
    const normalized = {
      boardingConfirmed: toNumber(balance?.boarding?.confirmed),
      boardingUnconfirmed: toNumber(balance?.boarding?.unconfirmed),
      boardingTotal: toNumber(balance?.boarding?.total),
      settled: toNumber(balance?.settled),
      preconfirmed: toNumber(balance?.preconfirmed),
      available: toNumber(balance?.available),
      recoverable: toNumber(balance?.recoverable),
      total: toNumber(balance?.total),
    };

    let normalizedVtxos: ReturnType<typeof normalizeVtxos> = [];
    try {
      normalizedVtxos = normalizeVtxos(await getArkadeVtxosCached(wallet));
    } catch (error) {
      log.warn(
        "[ArkadeAdapter] Failed to derive balance from VTXOs, falling back to wallet.getBalance()",
        error,
      );
    }
    if (normalizedVtxos.length === 0) {
      // Mirror the vtxo path: boarding UTXOs must be counted in total even
      // when there are no VTXOs. The SDK's top-level balance.total omits the
      // boarding portion, so we compute it the same way as the vtxo path below.
      const available = normalized.settled + normalized.preconfirmed;
      return {
        ...normalized,
        available,
        total: normalized.boardingTotal + available + normalized.recoverable,
      };
    }

    const vtxoSummary = summarizeBtcVtxos(normalizedVtxos);

    const available = vtxoSummary.settled + vtxoSummary.preconfirmed;
    const total = normalized.boardingTotal + available + vtxoSummary.recoverable;

    return {
      ...normalized,
      settled: vtxoSummary.settled,
      preconfirmed: vtxoSummary.preconfirmed,
      available,
      recoverable: vtxoSummary.recoverable,
      total,
    };
  }

  private async getCachedAssetDetails(
    wallet: Wallet,
    assetId: string,
  ): Promise<Record<string, unknown> | null> {
    // This session's cache: a disconnect() replaces it.
    const cache = this.assetDetailsCache;
    if (cache.has(assetId)) {
      return cache.get(assetId) ?? null;
    }

    try {
      const details = await wallet.assetManager.getAssetDetails(assetId);
      const normalized =
        details && typeof details === "object" ? (details as Record<string, unknown>) : null;
      cache.set(assetId, normalized);
      return normalized;
    } catch (error) {
      log.warn("[ArkadeAdapter] Failed to fetch asset details for", assetId, error);
      cache.set(assetId, null);
      return null;
    }
  }
}
