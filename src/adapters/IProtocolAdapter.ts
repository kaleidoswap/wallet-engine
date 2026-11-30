/**
 * Protocol Adapter Interface
 *
 * The canonical contract shared by every host (rate-extension, mobile, desktop).
 * Hosts shipping their own adapters implement it and must NOT redeclare it.
 *
 * `ICoreProtocolAdapter` is the universal surface every adapter implements;
 * protocol-specific groups live in their own interfaces (`IRgbOperations`,
 * `ISparkOperations`, …). `IProtocolAdapter` recomposes them as
 * `Core & Partial<each group>`, so it stays structurally identical to the old
 * flat interface. An adapter may instead `implements ICoreProtocolAdapter &
 * IRgbOperations` to make a group's methods required, and callers can narrow
 * with `asRgbOperations(adapter)`. Third-party protocols need no edit here.
 */

import {
  ProtocolType,
  Layer,
  NodeInfo,
  UnifiedAsset,
  UnifiedTransaction,
  InvoiceRequest,
  Invoice,
  DecodedInvoice,
  KeysendRequest,
  PaymentRequest,
  PaymentResult,
  PaymentStatus,
  Address,
  ConnectionInfo,
  TransactionFilter,
  QuoteRequest,
  Quote,
  SwapResult,
} from '../types/base'
import type { ProtocolCapability } from '../capabilities/operations'
import type {
  ArkadeLightningReconcileReport,
  ArkadeLightningSendQuote,
  ArkadeLightningSwap,
} from '../lib/arkade-intents-lightning'
import type { KaleidoswapSwapRecord } from '../swap/kaleidoswap-swap-store'
import type { RgbConfig } from '../types/rgb'
import type { SparkConfig } from '../types/spark'
import type { BarkConfig } from '../types/bark.js'
import type { ArkadeConfig } from '../types/arkade'
import type {
  LiquidPsetReview,
  LiquidPsetSignRequest,
  LiquidPsetSignResult,
  SimplicityCapabilities,
  SimplicityCompileRequest,
  SimplicityCompileResult,
} from '../types/simplicity'

/**
 * Base configuration common to all protocols.
 */
export interface BaseProtocolConfig {
  protocol: ProtocolType
  network?: 'mainnet' | 'testnet' | 'regtest' | 'signet' | 'mutinynet' | 'signetcustom'
}

/**
 * Configuration accepted by `connect()`. Known first-party configs are named
 * members (autocomplete + narrowing); any other `BaseProtocolConfig`-shaped
 * object is accepted, so third-party protocols need not edit this union.
 */
export type ProtocolConfig =
  | RgbConfig
  | SparkConfig
  | ArkadeConfig
  | BarkConfig
  | (BaseProtocolConfig & Record<string, unknown>)

// ===========================================================================
// Core — the universal surface every adapter MUST implement.
// ===========================================================================

export interface ICoreProtocolAdapter {
  // --- Metadata ---
  readonly protocolName: ProtocolType
  readonly supportedLayers: Layer[]
  readonly version: string
  /**
   * Native operations this adapter supports. Static — readable before connect —
   * so the UI can gate actions without per-call-site network checks.
   */
  readonly capabilities: readonly ProtocolCapability[]

  // --- Connection ---
  connect(config: ProtocolConfig): Promise<void>
  disconnect(): Promise<void>
  isConnected(): boolean
  getConnectionInfo(): Promise<ConnectionInfo>

  // --- Assets ---
  listAssets(): Promise<UnifiedAsset[]>
  getAsset(assetId: string): Promise<UnifiedAsset>
  getAssetBalance(assetId: string): Promise<UnifiedAsset['balance']>
  refreshBalances(): Promise<void>

  // --- Transactions ---
  /** Transactions ordered newest-first; filtering/pagination preserve that order. */
  listTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]>
  /** @param assetId - Required for RGB protocol (transfers are per-asset) */
  getTransaction(txId: string, assetId?: string): Promise<UnifiedTransaction>

  // --- Payments ---
  createInvoice(request: InvoiceRequest): Promise<Invoice>
  decodeInvoice(invoice: string): Promise<DecodedInvoice>
  sendPayment(request: PaymentRequest): Promise<PaymentResult>
  getPaymentStatus(paymentHash: string): Promise<PaymentStatus>

  // --- Address ---
  /** @param assetId - Optional asset ID (for multi-asset protocols) */
  getReceiveAddress(assetId?: string): Promise<Address>

  // --- Node & balance ---
  /** Get node info (pubkey, channels, local_balance_sat, etc.). */
  getNodeInfo(): Promise<NodeInfo>
  getBtcBalance(): Promise<{ confirmed: number; unconfirmed: number; total: number }>
  /** Returns empty array for protocols without channels (e.g. Spark). */
  listChannels(): Promise<unknown[]>
  listPayments(): Promise<unknown>
  listTransfers(options?: { asset_id?: string }): Promise<unknown>

  /** Whether this protocol offers native cross-asset swaps (see `ISwapOperations`). */
  supportsSwaps(): boolean
}

// --- Capability groups: optional on IProtocolAdapter, required when an adapter
// opts in explicitly (`implements Core & IRgbOperations`). --------------------

/** Spontaneous Lightning keysend. Not every backend exposes a keysend primitive. */
export interface IKeysendOperations {
  payKeysend(request: KeysendRequest): Promise<PaymentResult>
}

/** Message + PSBT signing with the wallet's keys. */
export interface ISigningOperations {
  /**
   * Sign a PSBT (BIP 174) using wallet-owned inputs. Implementations MUST parse
   * before any confirmation UI, sign only inputs matching a wallet key, and
   * return { psbt: originalHex, unchanged: true } when no owned inputs exist.
   */
  signPsbt(psbtHex: string): Promise<{ psbt: string; unchanged: boolean }>
  /**
   * Sign a message with the wallet's Lightning identity key (LND-style zbase32).
   */
  signMessage(message: string): Promise<string>
  /**
   * Verify an LND-style zbase32 signature, returning the signer's hex pubkey.
   */
  verifyMessage(message: string, signature: string): Promise<string>
}

/** Raw on-chain BTC operations. */
export interface IOnchainOperations {
  sendBtcOnchain(params: { address: string; amount: number; feeRate?: number }): Promise<unknown>
  /**
   * Broadcast a raw signed tx (hex) through the adapter's node. Callers fall back
   * to a public broadcaster when absent.
   */
  broadcastTransaction(txHex: string): Promise<{ txid: string }>
}

/**
 * Liquid PSET review/signing and optional Simplicity compilation.
 *
 * EXPERIMENTAL: real availability depends on the resolved LWK binding, so the
 * Liquid adapter advertises these only when `getSimplicityCapabilities()` reports
 * runtime support. `ProtocolManager` routes them exclusively to the LIQUID adapter
 * and policy-gates the mutating ones.
 *
 * `finalizeLiquidPset`/`broadcastLiquidPset` are declared for the raw adapter
 * surface but DISABLED on `ProtocolManager` (NOT_SUPPORTED): a PSET can carry
 * multiple assets and blinded values the `amountSat` policy model cannot
 * authorize, so they stay fail-closed.
 */
export interface ISimplicityOperations {
  getSimplicityCapabilities(): Promise<SimplicityCapabilities>
  inspectLiquidPset(psetBase64: string): Promise<LiquidPsetReview>
  blindLiquidPset(psetBase64: string): Promise<string>
  signLiquidPset(request: LiquidPsetSignRequest): Promise<LiquidPsetSignResult>
  /** @deprecated Disabled on ProtocolManager until exact-byte spend authorization exists. */
  finalizeLiquidPset(psetBase64: string): Promise<{ pset: string; transactionHex: string; txid: string }>
  /** @deprecated Disabled on ProtocolManager until exact-byte spend authorization exists. */
  broadcastLiquidPset(psetBase64: string): Promise<{ txid: string }>
  deriveSimplicityPublicKey(derivationPath?: string): Promise<{ publicKey: string; derivationPath: string }>
  compileSimplicityProgram(request: SimplicityCompileRequest): Promise<SimplicityCompileResult>
}

/** RGB asset operations (RGB-LN / RGB-L1). */
export interface IRgbOperations {
  /** Create an RGB on-chain invoice. */
  createRgbInvoice(params: Record<string, unknown>): Promise<unknown>
  /** Decode an RGB invoice. */
  decodeRgbInvoice(params: Record<string, unknown>): Promise<unknown>
  /** Create colorable (uncolored) UTXOs for receiving RGB assets. */
  createRgbUtxos(params: { num?: number; size?: number; feeRate?: number; upTo?: boolean }): Promise<{
    success: boolean
  }>
  /** List the node's unspent outputs with their RGB allocations. */
  listRgbUnspents(): Promise<{
    unspents: Array<{
      utxo: { outpoint: string; btc_amount: number; colorable: boolean }
      rgb_allocations: Array<{ asset_id?: string | null; assignment: unknown; settled: boolean }>
    }>
  }>
  /** Estimate the on-chain fee rate for a confirmation target. */
  estimateRgbFee(blocks: number): Promise<{ fee_rate: number }>
  /** Detailed BTC balance with vanilla / colored split. */
  getRgbDetailedBalance(): Promise<{
    vanilla: { settled: number; future: number; spendable: number }
    colored: { settled: number; future: number; spendable: number }
  }>
  getInvoiceStatus(params: { invoice: string }): Promise<unknown>
  /** Send an RGB asset on-chain. */
  sendAsset(params: Record<string, unknown>): Promise<unknown>
}

/**
 * A BFA mint this wallet received and checked, waiting for (or past) its lock
 * on the bridge's EVM chain. Amounts and block numbers are decimal strings.
 */
export interface RgbReceivedMint {
  lockId: string
  amount: string
  beforeBlock: string
  evmChainId: string
  bridgeContract: string
}

/** A PSBT read without signing it; amounts are satoshis. */
export interface RgbPsbtSummary {
  txid: string
  inputs: Array<{ outpoint: string; amountSat: number; isMine: boolean }>
  outputs: Array<{ address: string | null; amountSat: number; isOpReturn: boolean; isMine: boolean }>
  totalInputSat: number
  totalOutputSat: number
  feeSat: number
  sizeVbytes: number
  signatureCount: number
}

/** RGB on-chain wallets that can show what an operation does before it is signed. */
export interface IRgbPreviewOperations {
  /** Inputs, outputs and fee of a PSBT, with the wallet's own ones marked. */
  inspectRgbPsbt(psbt: string): Promise<RgbPsbtSummary>
  /** The PSBT an asset send would sign. Saves, signs and broadcasts nothing. */
  previewSendAsset(params: Record<string, unknown>): Promise<RgbPsbtSummary>
  /** The PSBT a BTC send would sign. Reserves nothing. */
  previewSendBtc(params: { address: string; amount: number; feeRate?: number; signal?: AbortSignal }): Promise<RgbPsbtSummary>
  /** The PSBT creating colorable UTXOs would sign. Reserves nothing. */
  previewCreateRgbUtxos(params: {
    num?: number
    size?: number
    feeRate?: number
    upTo?: boolean
    signal?: AbortSignal
  }): Promise<RgbPsbtSummary>
  /** Imports an asset from a transfer consignment so invoices can be made for it. */
  importRgbAsset(params: { consignment: Uint8Array | string; txid: string }): Promise<void>
}

/** RGB on-chain wallets that receive BFA mints. */
export interface IRgbMintOperations {
  /** The checked mint received on `recipientId`, or null when there is none. */
  getReceivedMint(recipientId: string): Promise<RgbReceivedMint | null>
}

/** One assignment an RGB HTLC operation's transition makes. */
export interface RgbHtlcAllocation {
  assetId: string
  /** Output of the spend the assignment is sealed to; null when concealed. */
  vout: number | null
  /** Fungible amount in contract units; null for a non-fungible assignment. */
  amount: number | null
}

export type RgbHtlcOperationStatus = 'prepared' | 'applied' | 'failed' | 'settled'

/** A recorded spend of RGB held outside the wallet (e.g. a swap HTLC). */
export interface RgbHtlcOperation {
  operationId: string
  /** Colored, unsigned PSBT (base64). */
  coloredPsbt: string
  txid: string
  status: RgbHtlcOperationStatus
  broadcast: 'not_attempted' | 'attempted' | 'observed' | 'ambiguous'
  allocations: RgbHtlcAllocation[]
}

/**
 * Taking RGB out of an HTLC the wallet does not own (RGB-L1 wasm). The host
 * builds and signs the HTLC spend (swap-sdk); the adapter accepts the lock's
 * consignment, colors the spend and records the operation so the asset lands
 * in this wallet once the spend is broadcast. Nothing here broadcasts.
 */
export interface IRgbHtlcOperations {
  /**
   * Lock `amount` of `assetId` in a swap HTLC: a witness send to the
   * counterparty's `recipientId` on an output of `htlcSat`, sealed with its
   * `blinding` (a u64 as a decimal string, passed to rgb-lib unrounded).
   * Transport endpoints default to the wallet's own.
   */
  fundRgbHtlcLock(params: {
    assetId: string
    amount: number
    recipientId: string
    blinding: string
    htlcSat: number
    transportEndpoints?: string[]
    minConfirmations?: number
    feeRate?: number
  }): Promise<{ txid: string }>
  /**
   * Accept the counterparty's lock consignment for `recipientId` and register the
   * asset. `awaitingConfirmations` while the lock has fewer than `minConfirmations`.
   * Fails if the lock assigns anything other than `amount` of `assetId`.
   */
  acceptRgbHtlcLock(params: {
    recipientId: string
    consignmentEndpoint: string
    /** Lock blinding as a decimal string (u64). */
    blinding: string
    minConfirmations: number
    assetId: string
    amount: number
    lockTxid: string
  }): Promise<{ status: 'accepted' | 'awaitingConfirmations' }>
  /** A fresh witness receive of this wallet, as an address, for an HTLC payout. */
  rgbHtlcPayoutAddress(params?: { assetId?: string }): Promise<{ address: string; recipientId: string }>
  /**
   * Color `psbt` (base64): the transition moves every unit of `assetId` held on
   * `inputOutpoints` to `outputIndex`, an absolute output index. The PSBT must
   * already carry its empty OP_RETURN, which receives the commitment.
   * The operation never expires on its own; abort it if it is not broadcast.
   */
  prepareRgbHtlcSpend(params: {
    psbt: string
    assetId: string
    outputIndex: number
    amount: number
    inputOutpoints: string[]
  }): Promise<RgbHtlcOperation>
  /** The operation whose spend has `txid`, or null. */
  getRgbHtlcOperation(txid: string): Promise<RgbHtlcOperation | null>
  /** Operations that spend `outpoint` (`txid:vout`). */
  listRgbHtlcOperationsSpending(outpoint: string): Promise<RgbHtlcOperation[]>
  /** Record that the spend is about to be broadcast. Await before broadcasting. */
  markRgbHtlcBroadcast(operationId: string): Promise<void>
  /** After the broadcast: move the spend into the wallet's RGB state. */
  applyRgbHtlcOperation(operationId: string): Promise<void>
  /**
   * Hand the applied spend's consignment to the wallet's own receive so the payout
   * settles. `alreadyProvided` when an earlier call already did it.
   */
  provideRgbHtlcReceive(params: { operationId: string; assetId: string; txid: string }): Promise<{
    status: 'provided' | 'alreadyProvided'
  }>
  /** Drop an operation whose spend was never broadcast. */
  abortRgbHtlcOperation(operationId: string): Promise<void>
  /** Finalize the wallet's own signed inputs of a PSBT (base64). */
  finalizeRgbPsbt(psbt: string): Promise<string>
}

/**
 * A pre-signed RGB sale ("instant offer") listing, in the shared versioned
 * envelope (UniSat's v1 package). The template PSBT carries the seller's input 1
 * signed SIGHASH_SINGLE|ANYONECANPAY; any buyer completes it with its own coins.
 */
export interface RgbInstantOfferPackage {
  version: 1
  /** Seller-side id, opaque to others: the seller's outpoint. */
  transferId: string
  assetId: string
  /** Amount in base units, decimal string. */
  amount: string
  priceSats: string
  /** Template PSBT (base64). */
  psbt: string
  /** Consignment of the template TX (base64). */
  consignment: string
  templateTxid: string
  sellerOutpoint: { txid: string; vout: number }
  sellerInputIndex: 1
  sellerPayoutVout: 1
  receiverVout: 2
  /** Relayed unchanged. */
  protocolState: string
  /**
   * The asset's media files, base64 by hex SHA-256 digest. The buyer has no proxy to fetch
   * them from; each is checked against the digest the contract names.
   */
  media?: Record<string, string>
}

/**
 * What a buyer is given: the v1 package, or the smaller shape some markets
 * store (`psbt`, `consignment`, `templateTxid`, `sellerOutpoint`).
 */
export type RgbInstantOfferListing =
  | RgbInstantOfferPackage
  | {
      psbt: string
      consignment: string
      templateTxid: string
      sellerOutpoint: string | { txid: string; vout: number }
      assetId?: string
      amount?: string | number
      priceSats?: string | number
      media?: Record<string, string>
    }

/** `ready`: signed and live; `cancelling`: the cancel move is pending, a buyer can still win. */
export type RgbInstantOfferStage = 'ready' | 'cancelling' | 'sold' | 'cancelled'

/** A pre-signed sale this wallet listed. */
export interface RgbInstantOffer {
  /** The seller's outpoint, `txid:vout`. */
  offerId: string
  assetId: string
  amount: string
  priceSats: string
  stage: RgbInstantOfferStage
  /** UTC unix seconds. */
  createdAt: number
  /** The confirmed TX that spent the offer's output (sale or cancel). */
  txid?: string
  listing: RgbInstantOfferPackage
}

/** What the page displayed, checked against the listing. */
export interface RgbInstantOfferTerms {
  assetId: string
  amount: string | number
  priceSats: string | number
}

export interface RgbInstantOfferBuyParams {
  listing: RgbInstantOfferListing
  offer: RgbInstantOfferTerms
  /** Refuse when the purchase costs the wallet more (own inputs - own outputs), in sats. */
  maxBtcSpend?: number
  /** A market fee output after the seal, at most 5% of the price. */
  marketFee?: { address: string; sats: number }
  /** sat/vB; the wallet's estimate when omitted. */
  feeRate?: number
  signal?: AbortSignal
}

/** A begun purchase, waiting for the user's approval. */
export interface RgbInstantOfferPurchase {
  /** Pass to complete or abort; the TXID of the purchase. */
  purchaseId: string
  assetId: string
  amount: string
  priceSats: string
  feeSats: number
  marketFeeSats: number
  /** This wallet's inputs minus its outputs (price + fees). */
  netSpendSats: number
  /** Seller payout address. */
  payoutAddress: string
  sellerOutpoint: string
  /** Bought tokens settle after this many confirmations. */
  minConfirmations: number
}

/**
 * Pre-signed RGB sales (RGB-L1 wasm, NIA only): list an output holding exactly
 * the amount for sale, and buy another wallet's listing with this wallet's coins.
 * Needs the instant-offer bindings of our rgb-lib-wasm build; NOT_SUPPORTED otherwise.
 */
export interface IRgbInstantOfferOperations {
  /**
   * Spendable amount of `assetId` and the outputs that hold it alone and can be
   * listed at once (settled, not already listed).
   */
  getInstantOfferCapacity(params: { assetId: string }): Promise<{
    spendable: string
    ready: Array<{ outpoint: string; amount: string }>
  }>
  /**
   * Move `amount` of `assetId` alone onto a new output of this wallet (an asset
   * send to its own witness receive). List it once the move settles.
   */
  prepareInstantOfferOutput(params: {
    assetId: string
    amount: string | number
    feeRate?: number
    signal?: AbortSignal
  }): Promise<{ txid: string; recipientId: string }>
  /**
   * Sign a sale of `amount` of `assetId` for `priceSats`, paid to a new address of
   * this wallet. Takes `outpoint`, or the first ready output holding exactly `amount`.
   */
  createInstantOffer(params: {
    assetId: string
    amount: string | number
    priceSats: string | number
    outpoint?: string
  }): Promise<RgbInstantOffer>
  getInstantOffer(offerId: string): Promise<RgbInstantOffer | null>
  /** Newest first. */
  listInstantOffers(): Promise<RgbInstantOffer[]>
  /**
   * Cancel by moving the tokens back to this wallet. Until that TX confirms a
   * buyer can still take the offer at its price.
   */
  cancelInstantOffer(params: { offerId: string; feeRate?: number; signal?: AbortSignal }): Promise<{ txid: string }>
  /** Settle offers whose output a confirmed TX spent; returns the ones that changed. */
  syncInstantOffers(): Promise<RgbInstantOffer[]>
  /**
   * Run every buyer check and build the purchase; nothing is signed or broadcast.
   * Fails with OFFER_INVALID, OFFER_UNAVAILABLE or SPEND_LIMIT_EXCEEDED.
   */
  beginInstantOfferPurchase(params: RgbInstantOfferBuyParams): Promise<RgbInstantOfferPurchase>
  /**
   * Sign the begun purchase, stage the receive, and broadcast it unless
   * `broadcast` is false (then the signed PSBT is returned for the market).
   */
  completeInstantOfferPurchase(params: { purchaseId: string; broadcast?: boolean }): Promise<{
    txid: string
    signedPsbt?: string
  }>
  /** Drop a begun purchase the user declined (fails its pending receive). */
  abortInstantOfferPurchase(purchaseId: string): Promise<void>
}

export type RgbP2pSaleStage = 'coloured' | 'signed' | 'committed' | 'done' | 'cancelling' | 'cancelled'

/** A sale of this wallet in an interactive swap. */
export interface RgbP2pSale {
  /** The swap TXID, fixed once coloured; the sale's id. */
  txid: string
  stage: RgbP2pSaleStage
  assetId: string
  amount: string
  sealAmount: string
  priceSats: string
  sealOutpoint: string
  payoutScript: string
  /** Output getting the rest of the seal's tokens (partial fill). */
  changeVout?: number
  recipientId: string
  /** Unsigned coloured PSBT: what the buyer signs. */
  colouredPsbtHex: string
  /** The coloured PSBT with the seal input signed, once `signed`. */
  makerSignedPsbtHex?: string
  commitment?: string
  createdAt: number
}

/** What the seller lists: the RGB output sold from and where the price goes. */
export interface RgbP2pListing {
  sealTxid: string
  sealVout: number
  sealSatoshis: number
  sealScriptPubKey: string
  sealAmount: string
  sellerAddress: string
}

/** A receive of this wallet in an interactive swap. */
export interface RgbP2pBuy {
  recipientId: string
  assetId?: string
  amount?: string
  priceSats?: string
  txid?: string
  signed: boolean
  accepted: boolean
  /** What the seller's held transfer delivers, once checked. */
  received?: { txid: string; assetId: string; amount: string }
  createdAt: number
}

/**
 * Interactive RGB ↔ BTC swaps between two wallets taking turns online (UniSat's
 * "pure P2P", Masked's `p2p*`): seller lists → buyer drafts → seller colours and
 * signs → buyer signs → seller commits → buyer accepts and broadcasts → seller
 * finishes. Once both have signed the swap can go out without further messages.
 */
export interface IRgbP2pSwapOperations {
  /** An output holding only `assetId`: exactly `amount`, or at least it with `partial`. */
  p2pListable(params: { assetId: string; amount: string | number; partial?: boolean }): Promise<RgbP2pListing>
  /** Check and colour the buyer side's draft; nothing is signed or sent. Show the sale, then publish or cancel. */
  beginP2pSale(params: {
    assetId: string
    amount: string | number
    priceSats: string | number
    sealOutpoint: string
    payoutAddress: string
    invoice: string
    draftPsbt: string
    partial?: boolean
  }): Promise<RgbP2pSale>
  /** Sign the seal input and post the transfer to the buyer: the buyer can complete the swap from now on. */
  publishP2pSale(txid: string): Promise<RgbP2pSale>
  /** Bind the buyer-signed PSBT and sign the commitment; the same PSBT again gives the same commitment. */
  commitP2pSale(params: { txid: string; buyerSignedPsbt: string }): Promise<{
    commitment: string
    proxyTransferId: string
    senderPublicKey: string
    txid: string
    buyerSignedPsbtHash: string
  }>
  /** Pick up the buyer's ACK, broadcast and settle; returns the sale. */
  finishP2pSale(txid: string): Promise<RgbP2pSale>
  /** Before signing: dropped. After: the tokens move back to this wallet on-chain (`txid`); a buyer may win the race. */
  cancelP2pSale(params: { txid: string; feeRate?: number; signal?: AbortSignal }): Promise<{
    stage: RgbP2pSaleStage
    txid?: string
  }>
  listP2pSales(): Promise<RgbP2pSale[]>
  /** A held blind receive and the draft from this wallet's coins (reserved). Fails with SPEND_LIMIT_EXCEEDED. */
  beginP2pBuy(params: {
    assetId: string
    amount: string | number
    priceSats: string | number
    seller: { sealTxid: string; sealVout: number; address: string }
    partial?: boolean
    sealAmount?: string | number
    feeRate?: number
    maxBtcSpend?: string | number
  }): Promise<{
    invoice: string
    recipientId: string
    draftPsbtHex: string
    feeSats: string
    netSpendSats: string
  }>
  /** Wait for the seller's transfer, check it and the coloured PSBT, sign this wallet's inputs. */
  signP2pBuy(params: { recipientId: string; colouredPsbt: string; signal?: AbortSignal }): Promise<{
    buyerSignedPsbtHex: string
    txid: string
    buyerSignedPsbtHash: string
  }>
  /** Check the seller's commitment, ACK, and broadcast the released TX. */
  acceptP2pBuy(params: { recipientId: string; commitment: string; signal?: AbortSignal }): Promise<{
    status: 'accepted'
    txid: string
  }>
  /** Leave before signing: the receive fails and the coins are released. */
  cancelP2pBuy(recipientId: string): Promise<void>
  listP2pBuys(): Promise<RgbP2pBuy[]>
}

/**
 * Wallet-state backup (RGB-L1 wasm). RGB allocations/consignments cannot be
 * rebuilt from the seed, so state is backed up after every settled transfer.
 * `backup`/`restoreBackup` produce a local encrypted artifact; the `vss*` methods
 * push the same state to a versioned cloud store (encrypted client-side).
 */
export interface IBackupOperations {
  /** Encrypted wallet backup bytes (rgb-lib's own format). */
  backup(password: string): Promise<Uint8Array>
  /** Restore wallet state from encrypted backup bytes produced by `backup`. */
  restoreBackup(params: { backupBytes: Uint8Array; password: string }): Promise<void>
  /** Whether local wallet state has changed since the last backup. */
  backupInfo(): Promise<{ required: boolean }>
  /**
   * Configure VSS backup: server URL, stable per-wallet store id, and the 32-byte
   * signing key (hex, on a dedicated path — never a spend key).
   */
  configureVssBackup(params: { serverUrl: string; storeId: string; signingKeyHex: string }): Promise<void>
  /** Disable VSS (cloud) backup for this wallet. */
  disableVssBackup(): Promise<void>
  /** Upload an encrypted backup to the configured VSS server. Returns the new server version. */
  vssBackup(): Promise<{ serverVersion: number | null }>
  /** VSS backup status: whether a backup exists, the server version, and if a fresh backup is due. */
  vssBackupInfo(): Promise<{ backupExists: boolean; serverVersion: number | null; backupRequired: boolean }>
  /** Download and restore wallet state from the configured VSS server. */
  vssRestoreBackup(): Promise<void>
}

/** Spark-specific operations. */
export interface ISparkOperations {
  /** Create a Spark-native invoice. */
  createSparkInvoice(request: InvoiceRequest): Promise<Invoice>
  /**
   * Auto-claim deposits to a Spark L1 address: the static receive address, or a
   * single-use one issued earlier. `awaiting` while nothing is claimable yet
   * (static deposits need the SSP's confirmations, 3 by default).
   */
  claimSparkL1Deposit(params: { address: string }): Promise<{
    status: 'awaiting' | 'claimed' | 'error'
    txids?: string[]
    error?: string
  }>
  /**
   * Claim unclaimed deposits to the static receive address, then sweep
   * previously-generated single-use Spark deposit addresses with unclaimed
   * UTXOs. Costs one UTXO lookup per single-use address scanned, and that set only
   * grows, so a caller on a timer should window it: pass `limit` (and the
   * previous result's `nextOffset`) to walk the set a slice at a time. Unbounded
   * when no `limit` is given.
   */
  sweepSparkL1Deposits(options?: { limit?: number; offset?: number }): Promise<{
    addressesChecked: number
    /** Size of the full unused-address set, whether or not this call scanned it all. */
    addressesTotal: number
    /** Offset to resume from, wrapping to 0 once the set has been walked. */
    nextOffset: number
    claimedTxids: string[]
    errors: string[]
  }>
}

/** Arkade-specific operations. */
export interface IArkadeOperations {
  /** List virtual transaction outputs. */
  getVtxos(): Promise<Record<string, unknown>[]>
  /** List boarding UTXOs. */
  getBoardingUtxos(): Promise<Record<string, unknown>[]>
  /** Onboard funds to Arkade. */
  onboard(): Promise<{ txid: string }>
  /** Offboard funds from Arkade to on-chain. */
  offboard(address: string, amount?: number): Promise<{ txid: string }>
  /**
   * Lightning over Arkade Intents, in two steps so the host can show the quote:
   * `quoteLightningSend` persists a quote and moves nothing; the host calls
   * `executeLightningSend` only after the user approved it.
   */
  quoteLightningSend?(invoice: string, opts?: { maxFeeSats?: number }): Promise<ArkadeLightningSendQuote>
  executeLightningSend?(quoteId: string): Promise<ArkadeLightningSwap>
  getLightningSwap?(id: string): Promise<ArkadeLightningSwap | null>
  listLightningSwaps?(): Promise<ArkadeLightningSwap[]>
  /** Push the refund of a stalled send once its refund locktime matured. */
  refundLightningSend?(id: string): Promise<ArkadeLightningSwap>
  /** One claim/refund pass over pending swaps, for the host's scheduler. */
  reconcileLightningSwaps?(): Promise<ArkadeLightningReconcileReport | null>
}

/**
 * Bark-specific operations: funding the account from on-chain, and taking it
 * back out. Separate from `IArkadeOperations` because the two Arks agree on
 * almost nothing below the name — bark boards a named amount into a pending
 * board that confirms into a VTXO, and prices the round itself.
 */
export interface IBarkOperations {
  /**
   * On-chain address that funds this account, with the height its boarding
   * output stops being spendable and the key index behind it.
   */
  boardFundingAddress(): Promise<{
    address: string
    expiryHeight: number
    keypairIndex: number
  }>
  /** Board an exact amount already sitting at the funding address. */
  boardAmount(amountSats: number): Promise<Record<string, unknown>>
  /** Board everything the funding address holds. */
  boardAll(): Promise<Record<string, unknown>>
  /** Boards submitted but not yet confirmed into a VTXO. */
  pendingBoards(): Promise<Record<string, unknown>[]>
  /** Server terms a host has to show before boarding: minimum, confirmations. */
  boardingTerms(): Promise<{ minBoardAmountSats: number; requiredConfirmations: number }>
}

/** Native cross-asset swaps. Gated by `supportsSwaps()` on the core surface. */
export interface ISwapOperations {
  getSwapQuote(request: QuoteRequest): Promise<Quote>
  executeSwap(quote: Quote): Promise<SwapResult>
  getSwapStatus(swapId: string, accessToken?: string): Promise<SwapResult>
}

/** Additive recovery surface for adapters with durable swap records. */
export interface ISwapRecoveryOperations {
  listIncompleteSwaps(): Promise<KaleidoswapSwapRecord[]>
  /** Resume maker status inspection by RFQ id or payment hash. */
  resumeSwap(identifier: string, accessToken?: string): Promise<SwapResult>
}

/** Generic escape hatch used by some WDK adapters (allowlisted internally). */
export interface IExtensibleAdapter {
  executeProtocolOperation(operation: string, params: unknown): Promise<unknown>
}

/**
 * The canonical adapter contract: universal core plus every capability group as
 * OPTIONAL. Structurally identical to the historical flat interface.
 */
export type IProtocolAdapter = ICoreProtocolAdapter &
  Partial<IKeysendOperations> &
  Partial<ISigningOperations> &
  Partial<IOnchainOperations> &
  Partial<ISimplicityOperations> &
  Partial<IRgbOperations> &
  Partial<IRgbHtlcOperations> &
  Partial<IRgbInstantOfferOperations> &
  Partial<IRgbP2pSwapOperations> &
  Partial<IRgbMintOperations> &
  Partial<IRgbPreviewOperations> &
  Partial<IBackupOperations> &
  Partial<ISparkOperations> &
  Partial<IArkadeOperations> &
  Partial<IBarkOperations> &
  Partial<ISwapOperations> &
  Partial<ISwapRecoveryOperations> &
  Partial<IExtensibleAdapter>

// --- Capability narrowing helpers: reach a group's methods without
// optional-chaining. Each returns the group interface, or null. --------------

const isFn = (v: unknown): v is (...args: never[]) => unknown => typeof v === 'function'

export function asSwapOperations(a: IProtocolAdapter): ISwapOperations | null {
  return a.supportsSwaps() && isFn(a.executeSwap) && isFn(a.getSwapQuote) ? (a as ISwapOperations) : null
}
export function asSwapRecoveryOperations(a: IProtocolAdapter): ISwapRecoveryOperations | null {
  return isFn(a.listIncompleteSwaps) && isFn(a.resumeSwap) ? (a as ISwapRecoveryOperations) : null
}
export function asRgbOperations(a: IProtocolAdapter): IRgbOperations | null {
  // Preserve the historical null result for adapters that do not opt into the
  // group at all. Once the two original markers are present, verify the complete
  // non-optional interface before returning the promised type.
  if (!isFn(a.createRgbInvoice) || !isFn(a.sendAsset)) return null
  const methods: ReadonlyArray<keyof IRgbOperations> = [
    'createRgbInvoice',
    'decodeRgbInvoice',
    'createRgbUtxos',
    'listRgbUnspents',
    'estimateRgbFee',
    'getRgbDetailedBalance',
    'getInvoiceStatus',
    'sendAsset',
  ]
  for (const method of methods) {
    if (!isFn(a[method])) {
      throw new Error(`Adapter ${a.protocolName} is missing IRgbOperations method '${method}'`)
    }
  }
  return a as IRgbOperations
}
export function asSigningOperations(a: IProtocolAdapter): ISigningOperations | null {
  return isFn(a.signPsbt) && isFn(a.signMessage) ? (a as ISigningOperations) : null
}
export function asSimplicityOperations(a: IProtocolAdapter): ISimplicityOperations | null {
  return isFn(a.getSimplicityCapabilities) && isFn(a.inspectLiquidPset) &&
    isFn(a.blindLiquidPset) && isFn(a.signLiquidPset) &&
    isFn(a.finalizeLiquidPset) && isFn(a.broadcastLiquidPset) &&
    isFn(a.deriveSimplicityPublicKey) && isFn(a.compileSimplicityProgram)
    ? (a as ISimplicityOperations)
    : null
}
export function asRgbHtlcOperations(a: IProtocolAdapter): IRgbHtlcOperations | null {
  return isFn(a.acceptRgbHtlcLock) && isFn(a.prepareRgbHtlcSpend) ? (a as IRgbHtlcOperations) : null
}
export function asRgbInstantOfferOperations(a: IProtocolAdapter): IRgbInstantOfferOperations | null {
  return isFn(a.createInstantOffer) && isFn(a.beginInstantOfferPurchase) ? (a as IRgbInstantOfferOperations) : null
}
export function asRgbP2pSwapOperations(a: IProtocolAdapter): IRgbP2pSwapOperations | null {
  return isFn(a.beginP2pSale) && isFn(a.beginP2pBuy) ? (a as IRgbP2pSwapOperations) : null
}
export function asRgbMintOperations(a: IProtocolAdapter): IRgbMintOperations | null {
  return isFn(a.getReceivedMint) ? (a as IRgbMintOperations) : null
}
export function asBackupOperations(a: IProtocolAdapter): IBackupOperations | null {
  return isFn(a.backup) && isFn(a.restoreBackup) ? (a as IBackupOperations) : null
}
export function asSparkOperations(a: IProtocolAdapter): ISparkOperations | null {
  return isFn(a.claimSparkL1Deposit) ? (a as ISparkOperations) : null
}
export function asArkadeOperations(a: IProtocolAdapter): IArkadeOperations | null {
  return isFn(a.onboard) && isFn(a.getVtxos) ? (a as IArkadeOperations) : null
}
export function asBarkOperations(a: IProtocolAdapter): IBarkOperations | null {
  return isFn(a.boardFundingAddress) && isFn(a.boardAmount) ? (a as IBarkOperations) : null
}

export interface IProtocolAdapterFactory {
  createAdapter(protocol: ProtocolType): IProtocolAdapter
  getSupportedProtocols(): ProtocolType[]
}

export class ProtocolAdapterRegistry {
  private adapters: Map<ProtocolType, IProtocolAdapter> = new Map()

  register(adapter: IProtocolAdapter): void {
    this.adapters.set(adapter.protocolName, adapter)
  }

  unregister(protocol: ProtocolType): void {
    this.adapters.delete(protocol)
  }

  get(protocol: ProtocolType): IProtocolAdapter | undefined {
    return this.adapters.get(protocol)
  }

  getAll(): IProtocolAdapter[] {
    return Array.from(this.adapters.values())
  }

  has(protocol: ProtocolType): boolean {
    return this.adapters.has(protocol)
  }

  getSupportedProtocols(): ProtocolType[] {
    return Array.from(this.adapters.keys())
  }
}
