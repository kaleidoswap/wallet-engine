import { classifyDestination } from '../router/destination.js'
/**
 * Shared Bark protocol behavior over a domain-only wallet port.
 *
 * BTC only: no assets, no channels, no native swaps. Lightning send and
 * receive run through the Ark server's gateway, so this adapter needs no
 * Boltz/maker corridor to reach Lightning.
 */

import { IProtocolAdapter, type ProtocolConfig } from './IProtocolAdapter'
import type { BarkClient, BarkWalletPort } from '../lib/bark-client.js'
import { SharedClientConnection, sessionSupersededError, type WalletSessionToken } from '../lib/wallet-session.js'
import { decodeBolt11Invoice, validateBolt11Invoice, type Bolt11ValidationPolicy } from '../lib/bolt11'
import { preimageMatchesPaymentHash } from '../lightning/preimages'
import { applyTransactionFilter } from '../lib/transaction-filter'
import { PROTOCOL_OPERATIONS } from '../capabilities/operations'
import { log } from '../lib/log'
import type { BarkConfig } from '../types/bark'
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
  TransactionStatus,
  ProtocolError,
  ConnectionError,
  CapabilityError,
  ValidationError,
} from '../types/base'

type BarkWallet = BarkWalletPort
type Movement = Awaited<ReturnType<BarkWallet['history']>>[number]

const SATS_PRECISION = 8

function isLightningInvoice(value: string): boolean {
  const body = value.trim().toLowerCase().replace(/^lightning:/, '')
  return /^ln(bc|tb|bcrt|sb)/.test(body)
}

function formatSats(sats: number): string {
  return (sats / 1e8).toFixed(SATS_PRECISION)
}

/** Movement timestamps are RFC3339 strings, not unix seconds. */
function movementTimestamp(movement: Movement): number {
  const parsed = Date.parse(movement.completedAt ?? movement.createdAt)
  return Number.isNaN(parsed) ? Date.now() : parsed
}

function movementStatus(movement: Movement): TransactionStatus {
  switch (movement.status?.toLowerCase()) {
    case 'completed':
    case 'settled':
      return 'confirmed'
    case 'failed':
      return 'failed'
    case 'cancelled':
    case 'canceled':
      return 'cancelled'
    default:
      return movement.completedAt ? 'confirmed' : 'pending'
  }
}

const MAX_SATS = 2_100_000_000_000_000

function requireSats(amount: number | undefined, what: string): number {
  if (!Number.isSafeInteger(amount) || amount! <= 0 || amount! > MAX_SATS) {
    throw new ValidationError(`${what} requires a positive whole amount in sats`, 'BARK')
  }
  return amount!
}

/** The BOLT11 network of each Bark network. */
const INVOICE_NETWORKS: Partial<Record<string, Bolt11ValidationPolicy['expectedNetworkId']>> = {
  bitcoin: 'bitcoin',
  mainnet: 'bitcoin',
  testnet: 'testnet',
  signet: 'signet',
  mutinynet: 'signet',
  regtest: 'regtest',
}

export class BaseBarkAdapter implements IProtocolAdapter {
  readonly protocolName: ProtocolType = 'BARK'
  readonly supportedLayers: Layer[] = ['BTC_BARK', 'BTC_L1', 'BTC_LN']
  readonly version = '1.0.0'
  readonly capabilities = PROTOCOL_OPERATIONS.BARK

  /**
   * Ownership token of the wallet THIS instance's connect() installed. The
   * browser client is a process-wide singleton, so a later connect() on another
   * instance replaces the wallet; every operation checks the token so this
   * instance then fails closed instead of spending from the replacement.
   */
  private session: WalletSessionToken | null = null

  private readonly connection: SharedClientConnection
  private connectAttempt = 0

  constructor(private readonly client: BarkClient) {
    this.connection = new SharedClientConnection({
      ownsSession: (token) => client.ownsSession(token),
      release: () => client.dispose(),
      cancelInitialize: async (pending) => client.cancelInitialize?.(pending),
    })
  }

  // ==========================================================================
  // Connection
  // ==========================================================================

  async connect(config: ProtocolConfig): Promise<void> {
    const barkConfig = config as unknown as BarkConfig
    if (!barkConfig.mnemonic) {
      throw new ConnectionError('Wallet recovery secret is required for a bark wallet', 'BARK')
    }
    if (!barkConfig.arkServerUrl) {
      throw new ConnectionError('arkServerUrl is required for a bark wallet', 'BARK')
    }
    // Drop the previous binding before the client replaces the wallet.
    const attempt = ++this.connectAttempt
    this.session = null
    try {
      await this.connection.open(
        () => this.client.initialize(barkConfig),
        (session) => {
          this.session = session
        },
      )
      log.info('[BarkAdapter] Connected')
    } catch (error) {
      if (attempt === this.connectAttempt) this.session = null
      const message = error instanceof Error ? error.message : String(error)
      throw new ConnectionError(`Failed to connect Bark wallet: ${message}`, 'BARK')
    }
  }

  /**
   * Close the wallet this instance installed. An instance whose wallet was
   * already replaced by a later connect() only forgets its binding: it must
   * not tear down the wallet another instance now owns.
   */
  async disconnect(): Promise<void> {
    const cancelled = this.connection.cancel()
    const session = this.session
    if (!this.client.ownsSession(session)) {
      this.session = null
      await cancelled
      return
    }
    // A failed close keeps the wallet (and so this binding) so a retry can
    // finish the job; the browser client revokes its token before it frees.
    await this.client.dispose()
    if (this.session === session) this.session = null
  }

  isConnected(): boolean {
    return this.client.isInitialized() && this.client.ownsSession(this.session)
  }

  async getConnectionInfo(): Promise<ConnectionInfo> {
    if (!this.isConnected()) {
      return { protocol: 'BARK', connected: false }
    }
    const wallet = this.wallet()
    const [info, properties] = await Promise.all([wallet.arkInfo(), wallet.properties()])
    const degraded: string[] = []
    // An unreachable server still opens the wallet from IndexedDB; every
    // off-chain operation then fails one call at a time.
    if (!info) degraded.push('ark-server-unreachable')
    return {
      protocol: 'BARK',
      connected: true,
      nodeId: info?.serverPubkey,
      network: properties.network,
      syncStatus: { synced: true },
      degraded: degraded.length > 0 ? degraded : undefined,
    }
  }

  // ==========================================================================
  // Assets and balances
  // ==========================================================================

  async listAssets(): Promise<UnifiedAsset[]> {
    const balance = await this.wallet().balance()
    const available = balance.spendableSats
    const total =
      balance.spendableSats +
      balance.pendingInRoundSats +
      balance.pendingBoardSats +
      balance.claimableLightningReceiveSats

    return [
      {
        id: 'BTC',
        name: 'Bitcoin',
        ticker: 'BTC',
        precision: SATS_PRECISION,
        protocol: 'BARK',
        layer: 'BTC_BARK',
        balance: {
          total,
          available,
          // A VTXO in a round is unspendable until the round settles, which is
          // up to one round interval (5 minutes on Second's servers) away.
          pending: total - available,
          locked: balance.pendingExitSats + balance.pendingLightningSendSats,
          totalDisplay: formatSats(total),
          availableDisplay: formatSats(available),
        },
        capabilities: {
          canSend: true,
          canReceive: true,
          canSwap: false,
          supportsLightning: true,
          supportsOnchain: true,
        },
        metadata: { barkBalance: balance },
      },
    ]
  }

  async getAsset(assetId: string): Promise<UnifiedAsset> {
    const assets = await this.listAssets()
    const asset = assets.find((candidate) => candidate.id === assetId)
    if (!asset) throw new ProtocolError(`Unknown bark asset: ${assetId}`, 'BARK')
    return asset
  }

  async getAssetBalance(assetId: string): Promise<UnifiedAsset['balance']> {
    return (await this.getAsset(assetId)).balance
  }

  async refreshBalances(): Promise<void> {
    await this.wallet().sync()
  }

  async getBtcBalance(): Promise<{ confirmed: number; unconfirmed: number; total: number }> {
    const balance = await this.wallet().balance()
    const unconfirmed = balance.pendingInRoundSats + balance.pendingBoardSats
    return {
      confirmed: balance.spendableSats,
      unconfirmed,
      total: balance.spendableSats + unconfirmed,
    }
  }

  // ==========================================================================
  // History
  // ==========================================================================

  async listTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]> {
    const [movements, asset] = await Promise.all([this.wallet().history(), this.getAsset('BTC')])
    const txs = movements.map((movement) => this.toUnifiedTransaction(movement, asset))
    return applyTransactionFilter(txs, filter)
  }

  async getTransaction(txId: string): Promise<UnifiedTransaction> {
    const txs = await this.listTransactions()
    const tx = txs.find((candidate) => candidate.id === txId)
    if (!tx) throw new ProtocolError(`Bark movement not found: ${txId}`, 'BARK')
    return tx
  }

  private toUnifiedTransaction(movement: Movement, asset: UnifiedAsset): UnifiedTransaction {
    const delta = movement.effectiveBalanceSats === 0
      ? movement.intendedBalanceSats
      : movement.effectiveBalanceSats
    // Bark records net wallet deltas, including fees; transaction amounts do not.
    const amount = delta < 0 ? Math.max(0, -delta - movement.offchainFeeSats) : delta
    return {
      id: String(movement.id),
      type: delta >= 0 ? 'receive' : 'send',
      status: movementStatus(movement),
      timestamp: movementTimestamp(movement),
      amount: Math.abs(amount),
      amountDisplay: formatSats(Math.abs(amount)),
      fee: movement.offchainFeeSats,
      feeDisplay: formatSats(movement.offchainFeeSats),
      asset,
      from: movement.receivedOnAddresses[0],
      to: movement.sentToAddresses[0],
      protocolData: {
        balanceDeltaSats: movement.effectiveBalanceSats,
        intendedBalanceDeltaSats: movement.intendedBalanceSats,
        subsystem: movement.subsystemName,
        subsystemKind: movement.subsystemKind,
        paymentHash: movement.paymentHash,
        lightningInvoice: movement.lightningInvoice,
        inputVtxoIds: movement.inputVtxoIds,
        outputVtxoIds: movement.outputVtxoIds,
      },
    }
  }

  async listPayments(): Promise<unknown> {
    return this.wallet().history()
  }

  async listTransfers(): Promise<unknown> {
    return this.wallet().history()
  }

  async listChannels(): Promise<unknown[]> {
    return []
  }

  // ==========================================================================
  // Receive
  // ==========================================================================

  async getReceiveAddress(): Promise<Address> {
    const address = await this.wallet().newAddress()
    return {
      address,
      // Bark and Arkade both mint `tark1…`; the format says how to render it,
      // never which Ark it belongs to.
      format: 'ARKADE_ADDRESS',
      asset: 'BTC',
    }
  }

  async createInvoice(request: InvoiceRequest): Promise<Invoice> {
    const amount = requireSats(request.amount, 'A Bark Lightning invoice')
    const invoice = await this.wallet().bolt11Invoice({ amountSats: amount })
    const decoded = decodeBolt11Invoice(invoice.invoice)
    if (decoded.paymentHash !== invoice.paymentHash || Number(decoded.amountSat) !== amount) {
      throw new ValidationError('Bark invoice does not match the requested amount', 'BARK')
    }
    return {
      invoice: invoice.invoice,
      paymentHash: invoice.paymentHash,
      amount: invoice.amountSats,
      expiresAt: decoded.expiresAtUnixSeconds * 1000,
      description: request.description,
    }
  }

  async decodeInvoice(invoice: string): Promise<DecodedInvoice> {
    const decoded = decodeBolt11Invoice(invoice)
    const amountSat = decoded.amountSat ? Number(decoded.amountSat) : undefined
    return {
      paymentHash: decoded.paymentHash,
      amount: amountSat,
      amountMsat: decoded.amountMsat ? Number(decoded.amountMsat) : undefined,
      expiresAt: decoded.expiresAtUnixSeconds * 1000,
      destination: '',
      payment_hash: decoded.paymentHash,
      expires_at: decoded.expiresAtUnixSeconds * 1000,
    }
  }

  // ==========================================================================
  // Send
  // ==========================================================================

  async sendPayment(request: PaymentRequest): Promise<PaymentResult> {
    const target = request.invoice?.trim()
    if (!target) throw new ValidationError('A destination is required', 'BARK')

    if (request.maxFeeSats !== undefined) throw new CapabilityError('Bark cannot enforce a payment fee cap', 'BARK')
    if (classifyDestination(target).kind === 'BTC_ONCHAIN') {
      const amount = requireSats(request.amount, 'An on-chain send')
      const { txid } = await this.wallet().sendOnchain(target, amount)
      return { paymentHash: txid, txid, amount, fee: 0, feeKnown: false, status: 'pending', timestamp: Date.now() }
    }
    if (isLightningInvoice(target)) return this.payLightning(target, request.amount)
    if (this.client.isBarkAddress(target)) return this.payArkoor(target, request.amount)
    throw new ValidationError(
      'Unsupported bark destination: expected a bolt11 invoice or a bark ark address',
      'BARK',
    )
  }

  private async payLightning(invoice: string, amount?: number): Promise<PaymentResult> {
    const stripped = invoice.replace(/^lightning:/i, '')
    const properties = await this.wallet().properties()
    // The wasm bindings name networks with capitalized literals.
    const barkNetwork = String(properties.network).toLowerCase()
    const expectedNetworkId = INVOICE_NETWORKS[barkNetwork]
    if (!expectedNetworkId) {
      throw new ValidationError(`Unknown Bark network: ${barkNetwork}`, 'BARK')
    }
    const decoded = validateBolt11Invoice(stripped, {
      expectedNetworkId,
      nowUnixSeconds: Math.floor(Date.now() / 1000),
    })
    if (decoded.amountMsat !== undefined && decoded.amountSat === undefined) {
      throw new ValidationError('Bark requires whole-satoshi Lightning amounts', 'BARK')
    }
    const fixedAmount = decoded.amountSat === undefined ? undefined : Number(decoded.amountSat)
    if (fixedAmount !== undefined && amount !== undefined && amount !== fixedAmount) {
      throw new ValidationError('Amount override does not match the invoice', 'BARK')
    }
    const payAmount = requireSats(fixedAmount ?? amount, 'A Lightning payment')
    const status = await this.wallet().payLightningInvoice({
      invoice: stripped,
      // An amount-bearing invoice is paid on its own terms; only an
      // amountless one carries the caller's amount.
      amountSats: fixedAmount === undefined ? payAmount : undefined,
      wait: true,
    })
    // wasm-bindgen leaks the Rust field name on this variant: `payment_hash`,
    // not `paymentHash`.
    const paid =
      status.type === 'paid' &&
      status.payment_hash === decoded.paymentHash &&
      preimageMatchesPaymentHash(status.preimage, decoded.paymentHash)
    return {
      paymentHash: decoded.paymentHash,
      preimage: paid ? status.preimage : undefined,
      amount: payAmount,
      fee: 0,
      feeKnown: false,
      status: paid ? 'confirmed' : status.type === 'inProgress' ? 'pending' : 'unknown',
      timestamp: Date.now(),
    }
  }

  private async payArkoor(address: string, requested?: number): Promise<PaymentResult> {
    const amount = requireSats(requested, 'An ark payment')
    // Resolves on submission; the movement settles later.
    await this.wallet().sendArkoorPayment(address, amount)
    return {
      paymentHash: '',
      amount,
      fee: 0,
      feeKnown: false,
      status: 'pending',
      timestamp: Date.now(),
    }
  }

  async getPaymentStatus(paymentHash: string): Promise<PaymentStatus> {
    const wallet = this.wallet()
    try {
      const send = await wallet.lightningSendState(paymentHash)
      if (send.type === 'paid') {
        const proven =
          send.payment_hash === paymentHash.toLowerCase() && preimageMatchesPaymentHash(send.preimage, paymentHash)
        return { paymentHash, status: proven ? 'confirmed' : 'unknown', timestamp: Date.now() }
      }
      if (send.type === 'inProgress') {
        return { paymentHash, status: 'pending', timestamp: Date.now() }
      }
    } catch {
      // Not a send this wallet knows about — fall through to the receive side.
    }
    try {
      const receive = await wallet.lightningReceiveState(paymentHash)
      return {
        paymentHash,
        status: receive.state === 'settled' ? 'confirmed' : 'pending',
        amount: receive.amountSats,
        timestamp: receive.settledAt ? receive.settledAt * 1000 : Date.now(),
      }
    } catch (error) {
      return {
        paymentHash,
        status: 'unknown',
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  // ==========================================================================
  // On-chain (IOnchainOperations)
  // ==========================================================================

  async sendBtcOnchain(params: { address: string; amount: number; feeRate?: number }): Promise<unknown> {
    if (params.feeRate !== undefined) {
      throw new CapabilityError('Bark on-chain sends do not take a fee rate', 'BARK')
    }
    const { txid } = await this.wallet().sendOnchain(params.address, requireSats(params.amount, 'An on-chain send'))
    return { txid }
  }

  async broadcastTransaction(txHex: string): Promise<{ txid: string }> {
    return { txid: await this.wallet().broadcastTx(txHex) }
  }

  // ==========================================================================
  // Boarding (IBarkOperations)
  // ==========================================================================

  async boardFundingAddress(): Promise<{
    address: string
    expiryHeight: number
    keypairIndex: number
  }> {
    const info = await this.wallet().boardFundingAddress()
    return {
      address: info.address,
      // The boarding output stops being spendable by the server at this
      // height; a host that shows the address should say so.
      expiryHeight: info.expiryHeight,
      keypairIndex: info.keypairIndex,
    }
  }

  async boardAmount(amountSats: number): Promise<Record<string, unknown>> {
    requireSats(amountSats, 'Boarding')
    const terms = await this.boardingTerms()
    if (amountSats < terms.minBoardAmountSats) {
      throw new ValidationError(
        `The Bark server takes boards of at least ${terms.minBoardAmountSats} sats`,
        'BARK',
      )
    }
    return (await this.wallet().boardAmount(amountSats)) as unknown as Record<string, unknown>
  }

  async boardAll(): Promise<Record<string, unknown>> {
    return (await this.wallet().boardAll()) as unknown as Record<string, unknown>
  }

  async pendingBoards(): Promise<Record<string, unknown>[]> {
    return (await this.wallet().pendingBoards()) as unknown as Record<string, unknown>[]
  }

  async boardingTerms(): Promise<{ minBoardAmountSats: number; requiredConfirmations: number }> {
    const info = await this.wallet().arkInfo()
    if (!info) {
      throw new ProtocolError('Bark server unreachable — boarding terms unknown', 'BARK')
    }
    return {
      minBoardAmountSats: info.minBoardAmountSats,
      requiredConfirmations: info.requiredBoardConfirmations,
    }
  }

  // ==========================================================================
  // Node info / swaps
  // ==========================================================================

  async getNodeInfo(): Promise<NodeInfo> {
    const wallet = this.wallet()
    const [info, balance] = await Promise.all([wallet.arkInfo(), wallet.balance()])
    return {
      pubkey: info?.serverPubkey,
      local_balance_sat: balance.spendableSats,
      num_channels: 0,
      roundIntervalSecs: info?.roundIntervalSecs,
      vtxoLifetimeBlocks: info?.vtxoLifetime,
      minBoardAmountSats: info?.minBoardAmountSats,
    }
  }

  supportsSwaps(): boolean {
    return false
  }

  async getQuote(_request: QuoteRequest): Promise<Quote> {
    throw new CapabilityError('Bark has no native swaps', 'BARK')
  }

  async executeSwap(_quote: Quote): Promise<SwapResult> {
    throw new CapabilityError('Bark has no native swaps', 'BARK')
  }

  private wallet(): BarkWallet {
    if (!this.session || !this.client.isInitialized()) {
      throw new ConnectionError('Bark wallet is not connected', 'BARK')
    }
    if (!this.client.ownsSession(this.session)) throw sessionSupersededError('BARK')
    return this.client.getWallet()
  }
}
