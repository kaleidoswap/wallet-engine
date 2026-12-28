/**
 * Protocol Manager — central manager for all protocol operations.
 * Ported from rate-extension/src/protocols/manager/ProtocolManager.ts
 */

import { PROTOCOL_CAPABILITIES } from '../capabilities/index'
import {
  ProtocolType,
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
  ProtocolError,
} from '../types/base'

import {
  IProtocolAdapter,
  ProtocolConfig,
  ProtocolAdapterRegistry,
  asSimplicityOperations,
  asSwapRecoveryOperations,
  type ISimplicityOperations,
} from '../adapters/IProtocolAdapter'
import type { KaleidoswapSwapRecord } from '../swap/kaleidoswap-swap-store'
import type { ProtocolCapability } from '../capabilities/operations'
import { type Logger, getLogger } from '../ports'
import {
  enforcePolicy,
  normalizeAssetTerms,
  PolicyError,
  type AssetTermsInput,
  type SigningPolicy,
  type PolicyOperation,
} from '../policy'
import { decodeBolt11Invoice, isBolt11 } from '../lib/bolt11'
import { stripLightningScheme } from '../lib/lightning-uri'
import { isBtcAssetId } from '../lib/asset-id'
import type {
  LiquidPsetReview,
  LiquidPsetSignRequest,
  LiquidPsetSignResult,
  SimplicityCapabilities,
  SimplicityCompileRequest,
  SimplicityCompileResult,
} from '../types/simplicity'

/** Per-protocol timeout for cross-protocol fan-out reads (assets/transactions). */
const PER_PROTOCOL_TIMEOUT_MS = 8_000
const DISCONNECT_TIMEOUT_MS = 2_000

export interface ProtocolManagerConfig {
  defaultProtocol?: ProtocolType
  autoConnect?: boolean
  enabledProtocols?: ProtocolType[]
  /** Logger override; defaults to the injected platform logger (or console). */
  logger?: Logger
  /**
   * Fallback used by `verifyMessage` when the adapter has no native support.
   * Hosts inject a recoverable-ECDSA verifier; absent one, `verifyMessage`
   * throws NOT_SUPPORTED.
   */
  verifyMessageFallback?: (message: string, signature: string) => Promise<string>
  /**
   * Optional signing/spend policy. When set, fund-moving and signing operations
   * are gated through `evaluatePolicy` and throw `PolicyError` on denial. Omit
   * for no enforcement.
   */
  policy?: SigningPolicy
  /**
   * Capability grant bound to this caller-scoped manager. A trusted host sets
   * this at construction and exposes a separate manager to each caller.
   */
  grantId?: string
  /**
   * Permit callers to obtain raw adapters while a policy is configured. Raw
   * adapters bypass every policy check, so this defaults to false whenever
   * `policy` is present.
   */
  allowUnsafeAdapterAccess?: boolean
}

export interface BalanceRefreshResult {
  protocol: ProtocolType
  ok: boolean
  error?: unknown
}

type ExecutionQuote = Quote & { receiverAddress?: string; rfqId?: string }

/** Pin the RFQ and its base-unit amounts before policy evaluation or any async work. */
function snapshotQuote(quote: ExecutionQuote, protocol: ProtocolType): Readonly<ExecutionQuote> {
  const snapshot = { ...quote }
  const { id, rfqId, fromAsset, toAsset, fromAmount, toAmount, expiresAt, receiverAddress } = snapshot
  if (typeof id !== 'string' || !id || (rfqId !== undefined && rfqId !== id) ||
      typeof fromAsset !== 'string' || !fromAsset || typeof toAsset !== 'string' || !toAsset ||
      !Number.isFinite(expiresAt) || (receiverAddress !== undefined && typeof receiverAddress !== 'string')) {
    throw new ProtocolError('Invalid swap quote terms', protocol, 'BAD_QUOTE')
  }
  if (!Number.isSafeInteger(fromAmount) || fromAmount <= 0 ||
      !Number.isSafeInteger(toAmount) || toAmount <= 0) {
    throw new ProtocolError('Swap amounts must be positive safe integers', protocol, 'BAD_AMOUNT')
  }
  const fee = { ...snapshot.fee }
  if (fee.breakdown) fee.breakdown = Object.freeze({ ...fee.breakdown })
  return Object.freeze({ ...snapshot, fee: Object.freeze(fee) })
}

export class ProtocolManager {
  private registry: ProtocolAdapterRegistry
  private activeProtocol: ProtocolType | null = null
  private log: Logger
  private verifyMessageFallback?: (message: string, signature: string) => Promise<string>
  private policy?: SigningPolicy
  readonly #grantId?: string
  private allowUnsafeAdapterAccess: boolean
  private connectionGeneration = new Map<ProtocolType, number>()
  private connectionJobs = new Map<ProtocolType, Promise<void>>()

  constructor(_config: ProtocolManagerConfig = {}) {
    this.registry = new ProtocolAdapterRegistry()
    this.activeProtocol = _config.defaultProtocol || null
    this.log = _config.logger ?? getLogger()
    this.verifyMessageFallback = _config.verifyMessageFallback
    this.policy = _config.policy
    this.#grantId = _config.grantId
    this.allowUnsafeAdapterAccess =
      _config.allowUnsafeAdapterAccess ?? _config.policy === undefined
  }

  /**
   * Gate a fund-moving/signing op through the policy; no-op without one.
   * `opts.protocol` overrides the protocol evaluated against, for ops routed to
   * a fixed adapter (Liquid PSET ops always act on LIQUID).
   */
  private enforce(
    operation: PolicyOperation,
    opts: {
      amountSat?: number
      assetId?: string
      assetAmount?: string
      destination?: string
      protocol?: ProtocolType
    } = {},
  ): void {
    enforcePolicy(
      {
        operation,
        protocol: opts.protocol ?? this.activeProtocol ?? undefined,
        grantId: this.#grantId,
        amountSat: opts.amountSat,
        assetId: opts.assetId,
        assetAmount: opts.assetAmount,
        destination: opts.destination,
      },
      this.policy,
    )
  }

  // ========================================================================
  // Registry Management
  // ========================================================================

  registerAdapter(adapter: IProtocolAdapter): void {
    this.registry.register(adapter)
    this.log.info(`[ProtocolManager] Registered ${adapter.protocolName} adapter`)
  }

  getSupportedProtocols(): ProtocolType[] {
    return this.registry.getSupportedProtocols()
  }

  isProtocolSupported(protocol: ProtocolType): boolean {
    return this.registry.has(protocol)
  }

  // ========================================================================
  // Capability Manifest
  // ========================================================================

  /**
   * Static capability manifest for a registered protocol (empty if unregistered).
   */
  getCapabilities(protocol: ProtocolType): readonly ProtocolCapability[] {
    return this.registry.get(protocol)?.capabilities ?? []
  }

  /** Capability manifest for every registered protocol. */
  getAllCapabilities(): Partial<Record<ProtocolType, readonly ProtocolCapability[]>> {
    const result: Partial<Record<ProtocolType, readonly ProtocolCapability[]>> = {}
    for (const adapter of this.registry.getAll()) {
      result[adapter.protocolName] = adapter.capabilities
    }
    return result
  }

  /** Whether a protocol declares support for a given operation. */
  protocolSupports(protocol: ProtocolType, capability: ProtocolCapability): boolean {
    return this.getCapabilities(protocol).includes(capability)
  }

  // ========================================================================
  // Protocol Selection
  // ========================================================================

  async setActiveProtocol(protocol: ProtocolType): Promise<void> {
    if (!this.isProtocolSupported(protocol)) {
      throw new ProtocolError(`Protocol not supported: ${protocol}`, protocol)
    }

    const adapter = this.registry.get(protocol)!
    if (!adapter.isConnected()) {
      throw new ProtocolError(`Protocol not connected: ${protocol}`, protocol, 'NOT_CONNECTED')
    }

    this.activeProtocol = protocol
    this.log.info(`[ProtocolManager] Active protocol set to ${protocol}`)
  }

  getActiveProtocol(): ProtocolType | null {
    return this.activeProtocol
  }

  private getActiveAdapterUnchecked(): IProtocolAdapter {
    if (!this.activeProtocol) {
      throw new Error('No active protocol set')
    }

    const adapter = this.registry.get(this.activeProtocol)
    if (!adapter) {
      throw new Error(`Adapter not found for protocol: ${this.activeProtocol}`)
    }

    return adapter
  }

  /**
   * Raw adapter access bypasses every manager policy gate, so it is disabled by
   * default when a policy is configured.
   */
  public getActiveAdapter(): IProtocolAdapter {
    this.assertUnsafeAdapterAccessAllowed()
    return this.getActiveAdapterUnchecked()
  }

  getAdapter(protocol: ProtocolType): IProtocolAdapter {
    this.assertUnsafeAdapterAccessAllowed()
    const adapter = this.registry.get(protocol)
    if (!adapter) {
      throw new Error(`Adapter not found for protocol: ${protocol}`)
    }
    return adapter
  }

  /**
   * Try to get an adapter, returning undefined if not registered.
   */
  getAdapterIfAvailable(protocol: ProtocolType): IProtocolAdapter | undefined {
    this.assertUnsafeAdapterAccessAllowed()
    return this.registry.get(protocol)
  }

  private assertUnsafeAdapterAccessAllowed(): void {
    if (this.policy && !this.allowUnsafeAdapterAccess) {
      throw new ProtocolError(
        'Raw adapter access is disabled while a signing/spend policy is active',
        this.activeProtocol ?? 'BTC',
        'UNSAFE_ADAPTER_ACCESS',
      )
    }
  }

  private bumpConnectionGeneration(protocol: ProtocolType): number {
    const next = (this.connectionGeneration.get(protocol) ?? 0) + 1
    this.connectionGeneration.set(protocol, next)
    return next
  }

  private isConnectionCurrent(protocol: ProtocolType, generation: number): boolean {
    return this.connectionGeneration.get(protocol) === generation
  }

  // ========================================================================
  // Connection Management
  // ========================================================================

  connect(protocol: ProtocolType, config: ProtocolConfig): Promise<void> {
    const adapter = this.registry.get(protocol)
    if (!adapter) {
      return Promise.reject(new ProtocolError(`Protocol not found: ${protocol}`, protocol, 'NOT_FOUND'))
    }

    // Serialize connects per adapter. A later connect request invalidates an
    // earlier one, waits for its cleanup, and only then starts with its config.
    const generation = this.bumpConnectionGeneration(protocol)
    const previous = this.connectionJobs.get(protocol)
    const run = (async () => {
      await previous?.catch(() => {})
      if (!this.isConnectionCurrent(protocol, generation)) {
        throw new ProtocolError(`Connection invalidated: ${protocol}`, protocol, 'CONNECTION_INVALIDATED')
      }

      // Local teardown revokes signing synchronously; log bounded SDK cleanup
      // failure so a wedged old client cannot prevent a wallet switch.
      if (adapter.isConnected()) {
        try {
          await this.disconnectAdapterBounded(adapter)
        } catch (error: unknown) {
          this.log.warn(
            `[ProtocolManager] Error tearing down the previous ${protocol} session:`,
            error,
          )
        }
        if (!this.isConnectionCurrent(protocol, generation)) {
          throw new ProtocolError(
            `Connection invalidated: ${protocol}`,
            protocol,
            'CONNECTION_INVALIDATED',
          )
        }
      }

      await adapter.connect(config)
      if (!this.isConnectionCurrent(protocol, generation)) {
        await this.disconnectAdapterBounded(adapter)
        throw new ProtocolError(`Connection invalidated: ${protocol}`, protocol, 'CONNECTION_INVALIDATED')
      }

      this.log.info(`[ProtocolManager] Connected to ${protocol}`)
      if (!this.activeProtocol) this.activeProtocol = protocol
    })()

    this.connectionJobs.set(protocol, run)
    const clearIfCurrent = () => {
      if (this.connectionJobs.get(protocol) === run) this.connectionJobs.delete(protocol)
    }
    void run.then(clearIfCurrent, clearIfCurrent)
    return run
  }

  async disconnect(protocol: ProtocolType): Promise<void> {
    this.bumpConnectionGeneration(protocol)
    if (this.activeProtocol === protocol) this.activeProtocol = null
    const adapter = this.registry.get(protocol)
    if (adapter) {
      await this.disconnectAdapterBounded(adapter)
      this.log.info(`[ProtocolManager] Disconnected from ${protocol}`)
    }
  }

  /** Tear down every adapter; reject if any remain live so lock cannot lie. */
  async disconnectAll(): Promise<void> {
    const adapters = this.registry.getAll()
    for (const adapter of adapters) this.bumpConnectionGeneration(adapter.protocolName)
    // Invalidate routing synchronously, before any third-party cleanup await.
    this.activeProtocol = null
    const results = await Promise.allSettled(
      adapters.map((adapter) => this.disconnectAdapterBounded(adapter)),
    )
    const failures: { protocol: ProtocolType; reason: unknown }[] = []
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        this.log.error(
          `[ProtocolManager] Error disconnecting ${adapters[index].protocolName}:`,
          result.reason,
        )
        failures.push({ protocol: adapters[index].protocolName, reason: result.reason })
      }
    })
    if (failures.length > 0) {
      throw new ProtocolError(
        `Failed to disconnect ${failures.map((f) => f.protocol).join(', ')} — ` +
          `the wallet is NOT fully locked`,
        failures[0].protocol,
        'DISCONNECT_INCOMPLETE',
        failures,
      )
    }
  }

  private disconnectAdapterBounded(adapter: IProtocolAdapter): Promise<void> {
    return this.withTimeoutMs(
      Promise.resolve().then(() => adapter.disconnect()),
      DISCONNECT_TIMEOUT_MS,
      `disconnect(${adapter.protocolName})`,
    )
  }

  async getAllConnectionInfo(): Promise<Map<ProtocolType, ConnectionInfo>> {
    const info = new Map<ProtocolType, ConnectionInfo>()

    // Query connected adapters in parallel with the same per-protocol timeout as
    // the other cross-protocol reads — awaiting each serially let one degraded
    // backend hang the whole connection-info panel indefinitely.
    const adapters = this.registry.getAll().filter((a) => a.isConnected())
    const results = await Promise.allSettled(
      adapters.map((a) => this.withTimeout(a.getConnectionInfo(), a.protocolName, 'getConnectionInfo'))
    )
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') info.set(adapters[index].protocolName, result.value)
      else this.log.error(`[ProtocolManager] Error getting connection info for ${adapters[index].protocolName}:`, result.reason)
    })

    return info
  }

  // ========================================================================
  // Unified Operations (Route to Active Protocol)
  // ========================================================================

  async listAssets(): Promise<UnifiedAsset[]> {
    return this.getActiveAdapterUnchecked().listAssets()
  }

  async getAsset(assetId: string): Promise<UnifiedAsset> {
    return this.getActiveAdapterUnchecked().getAsset(assetId)
  }

  async getAssetBalance(assetId: string) {
    return this.getActiveAdapterUnchecked().getAssetBalance(assetId)
  }

  /**
   * Invalidate every connected adapter's balance cache. Tolerates per-adapter
   * failures so one slow protocol can't block the others.
   */
  async refreshBalances(): Promise<void> {
    const results = await this.refreshBalancesWithResults()
    for (const result of results) {
      if (!result.ok) {
        this.log.error(`[ProtocolManager] Error refreshing balances for ${result.protocol}:`, result.error)
      }
    }
  }

  /** Refresh every connected adapter and return each outcome without rejecting the batch. */
  async refreshBalancesWithResults(): Promise<BalanceRefreshResult[]> {
    const adapters = this.registry.getAll().filter((adapter) => adapter.isConnected())
    const settled = await Promise.allSettled(adapters.map((adapter) => adapter.refreshBalances()))
    return settled.map((result, index) => result.status === 'fulfilled'
      ? { protocol: adapters[index].protocolName, ok: true }
      : { protocol: adapters[index].protocolName, ok: false, error: result.reason })
  }

  async listTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]> {
    return this.getActiveAdapterUnchecked().listTransactions(filter)
  }

  async getTransaction(txId: string, assetId?: string): Promise<UnifiedTransaction> {
    return this.getActiveAdapterUnchecked().getTransaction(txId, assetId)
  }

  async createInvoice(request: InvoiceRequest): Promise<Invoice> {
    return this.getActiveAdapterUnchecked().createInvoice(request)
  }

  async decodeInvoice(invoice: string): Promise<DecodedInvoice> {
    return this.getActiveAdapterUnchecked().decodeInvoice(invoice)
  }

  async sendPayment(request: PaymentRequest): Promise<PaymentResult> {
    if (!this.activeProtocol) throw new Error('No active protocol set')
    return this.sendPaymentVia(this.activeProtocol, request)
  }

  /** Pay via a selected protocol without changing the manager's active selection. */
  async sendPaymentVia(protocol: ProtocolType, request: PaymentRequest): Promise<PaymentResult> {
    const adapter = this.registry.get(protocol)
    if (!adapter) throw new Error(`Adapter not found for protocol: ${protocol}`)
    if (!adapter.isConnected()) {
      throw new ProtocolError(`Protocol not connected: ${protocol}`, protocol, 'NOT_CONNECTED')
    }
    // The manager owns the caller's grant. Pin the protocol and request before decoding.
    request = { ...request }
    if (this.policy && PROTOCOL_CAPABILITIES[protocol].decodesNativePaymentTerms &&
        !isBolt11(stripLightningScheme(request.invoice))) {
      try {
        const decoded = await adapter.decodeInvoice(request.invoice)
        if (decoded.amount != null) {
          if (request.amount != null && request.amount !== decoded.amount) {
            throw new Error('Invoice amount differs from the requested amount')
          }
          request.amount = decoded.amount
        }
      } catch (error) {
        throw new PolicyError('AMOUNT_UNKNOWN', "Policy denied 'send': native payment terms could not be resolved", error)
      }
    }
    const asset = await this.resolveSendAssetTerms(adapter, request)
    const authorization = this.resolveSendAuthorization(protocol, adapter, request)
    this.enforce('send', {
      protocol,
      amountSat: authorization.amountSat,
      destination: request.invoice,
      ...asset,
    })
    // Pin the adapter to the fee ceiling included in policy evaluation. This
    // also keeps per-connection defaults from exceeding the authorised amount.
    if (this.policy && authorization.maxFeeSats != null) {
      request.maxFeeSats = authorization.maxFeeSats
    }
    return adapter.sendPayment(request)
  }

  /**
   * Resolve the amount and fee ceiling the policy must authorise for a send.
   * Exact integer addition makes an overflowing total fail closed.
   */
  private resolveSendAuthorization(
    protocol: ProtocolType,
    adapter: IProtocolAdapter,
    request: PaymentRequest,
  ): { amountSat?: number; maxFeeSats?: number } {
    const principal = this.resolveSendAmountSat(request)
    if (principal == null || !Number.isSafeInteger(principal) || principal < 0) return {}
    let maxFeeSats: number | undefined
    try {
      maxFeeSats = this.lightningFeeBudgetSat(protocol, adapter, request, principal)
    } catch {
      return {}
    }
    const total = BigInt(principal) + BigInt(maxFeeSats ?? 0)
    if (total > BigInt(Number.MAX_SAFE_INTEGER)) return {}
    return {
      amountSat: Number(total),
      ...(maxFeeSats == null ? {} : { maxFeeSats }),
    }
  }

  /**
   * Fee an adapter may debit on top of a Lightning principal, as declared by
   * its capability data. Caller ceilings take precedence over defaults.
   */
  private lightningFeeBudgetSat(
    protocol: ProtocolType,
    adapter: IProtocolAdapter,
    request: PaymentRequest,
    principal: number,
  ): number | undefined {
    const budget = PROTOCOL_CAPABILITIES[protocol].lightningFeeBudget
    if (!budget || !isBolt11(stripLightningScheme(request.invoice))) return undefined

    const legacyMaxFee = (request as PaymentRequest & { maxFee?: unknown }).maxFee
    const raw = request.maxFeeSats ??
      (budget.kind === 'fixed' && budget.legacyMaxFeeAlias ? legacyMaxFee : undefined)
    if (raw != null) {
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
        throw new Error('Invalid Lightning fee budget')
      }
      return raw
    }
    if (budget.kind === 'fixed') return budget.defaultMaxFeeSats

    const numerator = BigInt(principal) * BigInt(budget.defaultMaxFeeBps)
    const fee = (numerator + 9_999n) / 10_000n
    if (fee > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Lightning fee budget overflow')
    const configured = adapter.defaultLightningFeeSats?.(principal)
    if (configured == null) return Number(fee)
    if (!Number.isSafeInteger(configured) || configured < 0) throw new Error('Invalid Lightning fee budget')
    return Math.min(Number(fee), configured)
  }

  /**
   * Invoice amount wins because amount-bearing invoices ignore caller overrides.
   * A BOLT11-shaped destination that fails checksum/signature decoding yields no
   * amount (so any cap denies it) rather than an amount read off its prefix.
   */
  private resolveSendAmountSat(request: PaymentRequest): number | undefined {
    // Adapters strip a `lightning:` URI scheme before paying, so the cap must
    // too — through the same helper, so the two cannot drift (finding 13).
    const invoice = stripLightningScheme(request.invoice)
    if (isBolt11(invoice)) {
      let amountMsat: string | undefined
      try {
        amountMsat = decodeBolt11Invoice(invoice).amountMsat
      } catch {
        return undefined
      }
      if (amountMsat != null) return Number((BigInt(amountMsat) + 999n) / 1000n)
    }
    return request.amount ?? undefined
  }

  /**
   * Non-BTC asset terms a send carries, for the per-asset policy (finding 15).
   * Runtime callers can attach `asset_id`/`asset_amount` (RLN node fields) or
   * `assetId`/`assetAmount`; an RGB Lightning invoice can encode the asset
   * itself, which the node honours over anything the caller passes. Under a
   * policy the invoice is decoded through the RGB adapter and its terms win;
   * caller terms that contradict it, or an invoice that cannot be decoded,
   * fail closed. No-op without a policy.
   */
  private async resolveSendAssetTerms(
    adapter: IProtocolAdapter,
    request: PaymentRequest,
  ): Promise<{ assetId?: string; assetAmount?: string }> {
    if (!this.policy) return {}
    const caller = normalizeAssetTerms(request as PaymentRequest & AssetTermsInput)
    // Only the RGB Lightning node encodes asset terms in a BOLT11; decoding
    // through another adapter would not reveal any.
    const invoice = stripLightningScheme(request.invoice)
    if (adapter.protocolName !== 'RGB_LN' || !isBolt11(invoice)) return caller
    let decoded: DecodedInvoice
    try {
      decoded = await adapter.decodeInvoice(invoice)
    } catch (error) {
      throw new PolicyError(
        'AMOUNT_UNKNOWN',
        "Policy denied 'send': the RGB invoice could not be decoded to authorise its asset terms",
        error,
      )
    }
    const encoded = normalizeAssetTerms({ assetId: decoded.asset_id, assetAmount: decoded.asset_amount })
    if (encoded.assetId == null) return caller
    if (
      caller.assetId != null &&
      (caller.assetId !== encoded.assetId || (caller.assetAmount != null && caller.assetAmount !== encoded.assetAmount))
    ) {
      throw new PolicyError(
        'ASSET_MISMATCH',
        "Policy denied 'send': caller asset terms contradict the terms encoded in the invoice",
        { caller, invoice: encoded },
      )
    }
    return encoded
  }

  async payKeysend(request: KeysendRequest): Promise<PaymentResult> {
    // Pin the request and adapter that policy evaluates to the ones that pay.
    request = { ...request }
    const adapter = this.getActiveAdapterUnchecked()
    // keysend amount is in msat; policy limits are in sats. An attached RGB
    // asset is authorised on its own, in base units (finding 15).
    this.enforce('keysend', {
      protocol: adapter.protocolName,
      amountSat: Math.ceil(request.amount / 1000),
      destination: request.pubkey,
      ...(this.policy ? normalizeAssetTerms(request) : {}),
    })
    if (!adapter.payKeysend) {
      throw new ProtocolError(
        'Keysend not supported by active protocol',
        adapter.protocolName,
        'NOT_SUPPORTED'
      )
    }
    return adapter.payKeysend(request)
  }

  async getPaymentStatus(paymentHash: string): Promise<PaymentStatus> {
    return this.getActiveAdapterUnchecked().getPaymentStatus(paymentHash)
  }

  /**
   * Sign a message with the active adapter's identity key (LND-style zbase32).
   * Throws if unimplemented — callers fall back to their own signer.
   */
  async signMessage(message: string): Promise<string> {
    this.enforce('signMessage')
    const adapter = this.getActiveAdapterUnchecked()
    if (typeof adapter.signMessage !== 'function') {
      throw new ProtocolError(
        'signMessage not supported by active protocol',
        adapter.protocolName,
        'NOT_SUPPORTED'
      )
    }
    return adapter.signMessage(message)
  }

  /** Sign a PSBT through the same policy boundary as every other signing op. */
  async signPsbt(psbtHex: string): Promise<{ psbt: string; unchanged: boolean }> {
    const adapter = this.getActiveAdapterUnchecked()
    let amountSat: number | undefined
    if (this.policy) {
      // The input total bounds what a signature can spend, change included, but
      // only when the PSBT proves it; otherwise the amount is unknown.
      const { decodePsbtMeta } = await import('../lib/psbt-signer')
      const meta = decodePsbtMeta(psbtHex)
      if (meta.inputAmountsVerified) amountSat = meta.totalInputSat
    }
    this.enforce('signPsbt', { protocol: adapter.protocolName, amountSat })
    if (typeof adapter.signPsbt !== 'function') {
      throw new ProtocolError(
        'PSBT signing not supported by active protocol',
        adapter.protocolName,
        'NOT_SUPPORTED',
      )
    }
    return adapter.signPsbt(psbtHex)
  }

  /**
   * Verify an LND-style zbase32 signature. Active adapter, else the injected
   * fallback, else NOT_SUPPORTED.
   */
  async verifyMessage(message: string, signature: string): Promise<string> {
    const adapter = this.getActiveAdapterUnchecked()
    if (typeof adapter.verifyMessage === 'function') {
      return adapter.verifyMessage(message, signature)
    }
    if (this.verifyMessageFallback) {
      return this.verifyMessageFallback(message, signature)
    }
    throw new ProtocolError(
      'verifyMessage not supported by active protocol',
      adapter.protocolName,
      'NOT_SUPPORTED'
    )
  }

  /**
   * Resolve the Liquid PSET group from the *registered LIQUID adapter*, never
   * from whichever protocol is merely active: a non-Liquid adapter that happens
   * to implement these must not receive a Liquid PSET. Fails closed.
   */
  private liquidSimplicityOperations(): ISimplicityOperations {
    const adapter = this.registry.get('LIQUID')
    if (!adapter) {
      throw new ProtocolError(
        'Liquid Simplicity/PSET operations require a registered LIQUID adapter',
        'LIQUID',
        'NOT_SUPPORTED',
      )
    }
    const operations = asSimplicityOperations(adapter)
    if (!operations) {
      throw new ProtocolError(
        'The registered LIQUID adapter does not implement the Simplicity/PSET operation group',
        'LIQUID',
        'NOT_SUPPORTED',
      )
    }
    return operations
  }

  /**
   * Finalize/broadcast of a Liquid PSET stays disabled until an exact-byte
   * `LiquidSpendAuthorization` exists: a PSET can carry multiple assets and
   * blinded values, so `amountSat` cannot authorize it safely. Fail closed.
   */
  private liquidSpendUnsupported(operation: string): never {
    throw new ProtocolError(
      `${operation} is disabled until an exact-byte Liquid spend authorization contract exists`,
      'LIQUID',
      'NOT_SUPPORTED',
    )
  }

  async getSimplicityCapabilities(): Promise<SimplicityCapabilities> {
    return this.liquidSimplicityOperations().getSimplicityCapabilities()
  }

  async inspectLiquidPset(psetBase64: string): Promise<LiquidPsetReview> {
    return this.liquidSimplicityOperations().inspectLiquidPset(psetBase64)
  }

  async blindLiquidPset(psetBase64: string): Promise<string> {
    this.enforce('blindLiquidPset', { protocol: 'LIQUID' })
    return this.liquidSimplicityOperations().blindLiquidPset(psetBase64)
  }

  async signLiquidPset(request: LiquidPsetSignRequest): Promise<LiquidPsetSignResult> {
    this.enforce('signLiquidPset', { protocol: 'LIQUID' })
    return this.liquidSimplicityOperations().signLiquidPset(request)
  }

  async finalizeLiquidPset(_psetBase64: string): Promise<{ pset: string; transactionHex: string; txid: string }> {
    this.liquidSpendUnsupported('finalizeLiquidPset')
  }

  async broadcastLiquidPset(_psetBase64: string): Promise<{ txid: string }> {
    this.liquidSpendUnsupported('broadcastLiquidPset')
  }

  async deriveSimplicityPublicKey(derivationPath?: string): Promise<{ publicKey: string; derivationPath: string }> {
    return this.liquidSimplicityOperations().deriveSimplicityPublicKey(derivationPath)
  }

  async compileSimplicityProgram(request: SimplicityCompileRequest): Promise<SimplicityCompileResult> {
    return this.liquidSimplicityOperations().compileSimplicityProgram(request)
  }

  async getReceiveAddress(assetId?: string): Promise<Address> {
    return this.getActiveAdapterUnchecked().getReceiveAddress(assetId)
  }

  async getSwapQuote(request: QuoteRequest): Promise<Quote> {
    const adapter = this.getActiveAdapterUnchecked()
    if (!adapter.supportsSwaps() || !adapter.getSwapQuote) {
      throw new ProtocolError(
        'Swaps not supported by active protocol',
        adapter.protocolName,
        'NOT_SUPPORTED'
      )
    }
    return adapter.getSwapQuote(request)
  }

  async executeSwap(quote: Quote): Promise<SwapResult> {
    const adapter = this.getActiveAdapterUnchecked()
    const protocol = adapter.protocolName
    const approvedQuote = snapshotQuote(quote, protocol)
    // A satoshi cap cannot bound another asset without a price oracle; send its
    // raw base units to the per-asset policy instead.
    const fromIsSats = isBtcAssetId(approvedQuote.fromAsset)
    this.enforce('swap', {
      protocol,
      amountSat: fromIsSats ? approvedQuote.fromAmount : undefined,
      assetId: fromIsSats ? undefined : approvedQuote.fromAsset,
      assetAmount: fromIsSats ? undefined : String(approvedQuote.fromAmount),
      destination: approvedQuote.receiverAddress,
    })
    if (!adapter.supportsSwaps() || !adapter.executeSwap) {
      throw new ProtocolError(
        'Swaps not supported by active protocol',
        adapter.protocolName,
        'NOT_SUPPORTED'
      )
    }
    return adapter.executeSwap(approvedQuote)
  }

  /** Enumerate non-terminal swaps retained by the active adapter. */
  async listIncompleteSwaps(): Promise<KaleidoswapSwapRecord[]> {
    const adapter = this.getActiveAdapterUnchecked()
    const recovery = asSwapRecoveryOperations(adapter)
    if (!recovery) {
      throw new ProtocolError(
        'Swap recovery not supported by active protocol',
        adapter.protocolName,
        'NOT_SUPPORTED',
      )
    }
    return recovery.listIncompleteSwaps()
  }

  /** Resume maker status inspection by an RFQ id or payment hash. */
  async resumeSwap(identifier: string, accessToken?: string): Promise<SwapResult> {
    const adapter = this.getActiveAdapterUnchecked()
    const recovery = asSwapRecoveryOperations(adapter)
    if (!recovery) {
      throw new ProtocolError(
        'Swap recovery not supported by active protocol',
        adapter.protocolName,
        'NOT_SUPPORTED',
      )
    }
    return recovery.resumeSwap(identifier, accessToken)
  }

  // ========================================================================
  // Cross-Protocol Operations
  // ========================================================================

  /**
   * Assets across all connected protocols, in parallel with an 8s per-adapter
   * timeout so one degraded backend can't freeze the list.
   */
  async listAllAssets(): Promise<UnifiedAsset[]> {
    const adapters = this.registry.getAll().filter((a) => a.isConnected())
    const results = await Promise.allSettled(
      adapters.map((adapter) => this.withTimeout(adapter.listAssets(), adapter.protocolName, 'listAssets'))
    )

    const allAssets: UnifiedAsset[] = []
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') allAssets.push(...result.value)
      else this.log.error(`[ProtocolManager] Error listing assets for ${adapters[index].protocolName}:`, result.reason)
    })
    return allAssets
  }

  /**
   * Transactions across all connected protocols. Parallel + per-protocol timeout,
   * as `listAllAssets`.
   */
  async listAllTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]> {
    const adapters = this.registry.getAll().filter((a) => a.isConnected())
    const results = await Promise.allSettled(
      adapters.map((adapter) =>
        this.withTimeout(adapter.listTransactions(filter), adapter.protocolName, 'listTransactions')
      )
    )

    const allTransactions: UnifiedTransaction[] = []
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') allTransactions.push(...result.value)
      else this.log.error(`[ProtocolManager] Error listing transactions for ${adapters[index].protocolName}:`, result.reason)
    })
    return allTransactions.sort((a, b) => b.timestamp - a.timestamp)
  }

  /** Race a per-protocol call against an 8s timeout, clearing the timer on settle. */
  private withTimeout<T>(p: Promise<T>, protocol: ProtocolType, op: string): Promise<T> {
    return this.withTimeoutMs(p, PER_PROTOCOL_TIMEOUT_MS, `${op}(${protocol})`)
  }

  private withTimeoutMs<T>(p: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
        timeoutMs,
      )
    })
    // Clear the timer whether p resolves or rejects, so a fast call never leaves
    // an 8s timer pinning the event loop alive.
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
  }

  async findAsset(assetId: string): Promise<UnifiedAsset | null> {
    // Query every connected protocol in parallel (with the same per-protocol
    // timeout as the other fan-out reads) rather than serially awaiting each —
    // a single slow backend must not stall the lookup.
    const adapters = this.registry.getAll().filter((a) => a.isConnected())
    const results = await Promise.allSettled(
      adapters.map((a) => this.withTimeout(a.getAsset(assetId), a.protocolName, 'getAsset'))
    )
    for (const result of results) {
      if (result.status === 'fulfilled' && result.value) return result.value
    }
    return null
  }

  /**
   * Asset counts across all connected protocols, total and per protocol.
   *
   * Fiat/BTC value is deliberately absent: the engine carries no price oracle, so
   * a `value` field could only be a hardcoded 0 that callers would trust.
   */
  async getPortfolioSummary(): Promise<{
    totalAssets: number
    protocolBreakdown: Map<ProtocolType, { assets: number }>
  }> {
    const allAssets = await this.listAllAssets()
    const breakdown = new Map<ProtocolType, { assets: number }>()

    for (const asset of allAssets) {
      const entry = breakdown.get(asset.protocol) ?? { assets: 0 }
      entry.assets++
      breakdown.set(asset.protocol, entry)
    }

    return {
      totalAssets: allAssets.length,
      protocolBreakdown: breakdown,
    }
  }
}
