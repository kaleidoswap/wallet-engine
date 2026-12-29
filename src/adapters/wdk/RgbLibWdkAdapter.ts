/**
 * RgbLibWdkAdapter
 * ----------------
 * Wraps the local rgb-lib WDK module (@utexo/wdk-wallet-rgb) onto the
 * `IProtocolAdapter` contract as the RGB-L1 path: BTC and RGB assets on-chain,
 * with NO Lightning, channels, or swaps. It is the on-chain subset of the
 * node-backed `RlnWdkAdapter`, sharing asset/balance/status translation through
 * `RgbCore` so the two cannot drift.
 *
 * Unlike the RLN adapter, this runs rgb-lib locally and holds keys in-process —
 * hence its place in the wallet engine rather than the remote kaleido-sdk.
 *
 * No WDK/rgb-lib types cross the contract; the module account is read as `any`.
 * Per-asset balance rides on listAssets(); BTC balance on registerWallet().
 * Response field names are read defensively.
 */

import { IProtocolAdapter, BaseProtocolConfig } from '../IProtocolAdapter'
import {
  ProtocolType,
  Layer,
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
  TransactionStatus,
  NodeInfo,
  ProtocolError,
} from '../../types/base'
import { getCapabilities } from '../../capabilities'
import { PROTOCOL_OPERATIONS } from '../../capabilities/operations'
import { loadWdkModule } from './moduleLoader'
import { rgbBtcAsset, rgbNiaAsset, rgbAssetBalance, RGB_L1_PROFILE } from './RgbCore'
import { BaseWdkAdapter, type ConnectionAttempt } from './BaseWdkAdapter'
import { applyTransactionFilter } from '../../lib/transaction-filter'

export interface RgbLibAdapterConfig extends BaseProtocolConfig {
  protocol: 'RGB_L1'
  /** BIP-39 mnemonic for this wallet. */
  mnemonic: string
  /** Persistent directory for the rgb-lib SQLite wallet + data. */
  dataDir: string
  /** RGB indexer (electrum/esplora) URL. */
  indexerUrl?: string
  /** RGB proxy / transport endpoint. */
  transportEndpoint?: string
}

export class RgbLibWdkAdapter extends BaseWdkAdapter implements IProtocolAdapter {
  readonly protocolName: ProtocolType = 'RGB_L1'
  readonly capabilities = PROTOCOL_OPERATIONS.RGB_L1
  readonly supportedLayers: Layer[] = getCapabilities('RGB_L1').layers

  // --- Connection ---------------------------------------------------------
  async connect(config: BaseProtocolConfig): Promise<void> {
    const cfg = config as RgbLibAdapterConfig
    if (!cfg.mnemonic) throw new ProtocolError('RgbLibWdkAdapter requires a mnemonic', 'RGB_L1', 'CONFIG')
    if (!cfg.dataDir) throw new ProtocolError('RgbLibWdkAdapter requires a dataDir', 'RGB_L1', 'CONFIG')
    await this.openConnection((attempt) => this.openWallet(cfg, attempt))
  }

  private async openWallet(cfg: RgbLibAdapterConfig, attempt: ConnectionAttempt): Promise<void> {
    const network = cfg.network ?? 'mainnet'
    // @ts-ignore — declared as an optional dep; resolved at runtime.
    const mod = await loadWdkModule('@utexo/wdk-wallet-rgb', () => import('@utexo/wdk-wallet-rgb'))
    const WalletManagerRgb = mod.WalletManagerRgb ?? mod.default ?? mod
    const manager = new WalletManagerRgb(cfg.mnemonic, {
      network,
      dataDir: cfg.dataDir,
      indexerUrl: cfg.indexerUrl,
      transportEndpoint: cfg.transportEndpoint,
    })
    attempt.onAbandon(() => manager.dispose?.())
    const account = await manager.getAccount()
    attempt.onAbandon(() => account?.dispose?.())
    attempt.assertCurrent()
    // Registration is part of readiness; an unregistered wallet cannot serve reads.
    await account.registerWallet?.()
    attempt.assertCurrent()
    this.manager = manager
    this.account = account
    this.network = network
    this.connected = true
  }

  async getConnectionInfo(): Promise<ConnectionInfo> {
    this.assertConnected()
    return { protocol: 'RGB_L1', connected: this.connected, network: this.network }
  }

  // --- Address / receive --------------------------------------------------
  async getReceiveAddress(assetId?: string): Promise<Address> {
    this.assertConnected()
    if (assetId) {
      // receiveAsset requires an amount + a witness flag; 0 = "any amount".
      const inv: any = await this.account.receiveAsset({ assetId, amount: 0, witness: true })
      return { address: inv?.invoice ?? '', format: 'RGB_INVOICE', asset: assetId }
    }
    // The base account exposes getAddress(); registerWallet() also returns it.
    const address: string =
      (await this.account.getAddress?.()) ?? (await this.account.registerWallet()).address
    return { address, format: 'BTC_ADDRESS' }
  }

  // --- Balance ------------------------------------------------------------
  async getBtcBalance(): Promise<{ confirmed: number; unconfirmed: number; total: number }> {
    this.assertConnected()
    // The WDK account has no standalone BTC-balance call; registerWallet()
    // returns { address, btcBalance }. btcBalance is the rgb-lib vanilla/colored
    // split; read the vanilla (uncolored) sats.
    const reg: any = await this.account.registerWallet()
    const v = reg?.btcBalance?.vanilla ?? reg?.btcBalance ?? {}
    const settled = Number(v.settled ?? 0)
    const spendable = Number(v.spendable ?? settled)
    return { confirmed: settled, unconfirmed: Math.max(0, Number(v.future ?? spendable) - settled), total: spendable }
  }

  async refreshBalances(): Promise<void> {
    this.assertConnected()
    // refreshWallet()/syncWallet() are synchronous void on the WDK account.
    this.account.refreshWallet?.()
    this.account.syncWallet?.()
  }

  async listAssets(): Promise<UnifiedAsset[]> {
    this.assertConnected()
    const { total } = await this.getBtcBalance()
    const out: UnifiedAsset[] = [rgbBtcAsset(total, RGB_L1_PROFILE)]

    // listAssets() is synchronous and returns the asset array directly (it may
    // also come wrapped as { nia, cfa, uda } depending on rgb-sdk version).
    const res: any = await this.account.listAssets()
    const assets: any[] = Array.isArray(res) ? res : res?.nia ?? res?.assets?.nia ?? []
    for (const a of assets) out.push(rgbNiaAsset(normalizeAsset(a), RGB_L1_PROFILE))
    return out
  }

  async getAssetBalance(assetId: string): Promise<UnifiedAsset['balance']> {
    this.assertConnected()
    // No standalone balance call; the per-asset balance rides on listAssets().
    const a = (await this.listAssets()).find((x) => x.id === assetId)
    return a?.balance ?? rgbAssetBalance({})
  }

  async getAsset(assetId: string): Promise<UnifiedAsset> {
    const assets = await this.listAssets()
    const found = assets.find((a) => a.id === assetId)
    if (!found) throw new ProtocolError(`Unknown asset ${assetId}`, 'RGB_L1', 'NO_ASSET')
    return found
  }

  // --- Invoices -----------------------------------------------------------
  async createInvoice(request: InvoiceRequest): Promise<Invoice> {
    this.assertConnected()
    // RGB-L1 has no Lightning: only RGB asset invoices are supported.
    if (!request.asset || request.asset === 'BTC') {
      throw new ProtocolError('RGB-L1 has no Lightning invoices; use getReceiveAddress for BTC', 'RGB_L1', 'NOT_SUPPORTED')
    }
    const inv: any = await this.account.receiveAsset({
      assetId: request.asset,
      amount: request.assetAmount ?? 0, // amount is required; 0 = any amount
      witness: true,
    })
    return {
      invoice: inv?.invoice ?? '',
      paymentHash: inv?.recipientId ?? inv?.recipient_id ?? '',
      amount: request.assetAmount,
      expiresAt: inv?.expirationTimestamp ? inv.expirationTimestamp * 1000 : Date.now() + (request.expirySeconds ?? 3600) * 1000,
      description: request.description,
    }
  }

  async decodeInvoice(_invoice: string): Promise<DecodedInvoice> {
    // The WDK account does not expose an invoice decoder; decoding would require
    // dropping to getRgbWallet() (the underlying rgb-sdk). Not supported here.
    throw new ProtocolError('RGB-L1 adapter does not decode invoices', 'RGB_L1', 'NOT_SUPPORTED')
  }

  // --- Send ---------------------------------------------------------------
  async sendPayment(_request: PaymentRequest): Promise<PaymentResult> {
    // No Lightning on RGB-L1; on-chain sends go through sendAsset / sendBtcOnchain.
    throw new ProtocolError('RGB-L1 has no Lightning send; use sendAsset or sendBtcOnchain', 'RGB_L1', 'NOT_SUPPORTED')
  }

  async getPaymentStatus(_paymentHash: string): Promise<PaymentStatus> {
    throw new ProtocolError('RGB-L1 has no Lightning payment status', 'RGB_L1', 'NOT_SUPPORTED')
  }

  // --- Transactions -------------------------------------------------------
  /**
   * BTC-L1 (vanilla) history from rgb-lib. `listTransactions()` is synchronous;
   * RGB asset detail is per-asset via `listTransfers({ asset_id })`.
   */
  async listTransactions(filter?: TransactionFilter): Promise<UnifiedTransaction[]> {
    this.assertConnected()
    const raw: any = await this.account.listTransactions()
    const txs: any[] = Array.isArray(raw) ? raw : raw?.transactions ?? []
    const mapped = txs.map((t) => {
      const received = Number(t.received ?? 0)
      const sent = Number(t.sent ?? 0)
      const confTime = t.confirmation_time ?? t.confirmationTime
      return {
        id: t.txid ?? t.transaction_id ?? '',
        type: (received >= sent ? 'receive' : 'send') as UnifiedTransaction['type'],
        status: (confTime ? 'confirmed' : 'pending') as TransactionStatus,
        timestamp: Number(confTime?.timestamp ?? 0) * 1000,
        amount: Math.abs(received - sent) || received || sent,
        amountDisplay: '',
        asset: rgbBtcAsset(0, RGB_L1_PROFILE),
        protocolData: t,
      }
    })
    // Apply the TransactionFilter the signature accepts: predicates, then a
    // newest-first order, then offset/limit (audit finding G-F8).
    return applyTransactionFilter(mapped, filter)
  }

  async getTransaction(txId: string): Promise<UnifiedTransaction> {
    const found = (await this.listTransactions()).find((t) => t.id === txId)
    if (!found) throw new ProtocolError(`Unknown tx ${txId}`, 'RGB_L1', 'NO_TX')
    return found
  }

  async getNodeInfo(): Promise<NodeInfo> {
    // No node: RGB-L1 is a local rgb-lib wallet.
    return {}
  }

  async listChannels(): Promise<unknown[]> {
    // Distinguish an unsupported channel model from an unavailable wallet.
    this.assertConnected()
    return []
  }

  async listPayments(): Promise<unknown> {
    this.assertConnected()
    return []
  }

  async listTransfers(options?: { asset_id?: string }): Promise<unknown> {
    this.assertConnected()
    if (!options?.asset_id) return { transfers: [] }
    return this.account.listTransfers(options.asset_id)
  }

  // --- Optional RGB-specific hooks ----------------------------------------
  async createRgbInvoice(params: any): Promise<any> {
    this.assertConnected()
    return this.account.receiveAsset(params)
  }

  /**
   * Sign a PSBT with the wallet's keys (rgb-lib signs wallet-owned inputs),
   * returning the contract's `{ psbt, unchanged }` shape.
   */
  async signPsbt(psbtHex: string): Promise<{ psbt: string; unchanged: boolean }> {
    this.assertConnected()
    const signed: string = await this.account.signPsbt(psbtHex)
    return { psbt: signed ?? psbtHex, unchanged: !signed || signed === psbtHex }
  }

  /**
   * Unspent outputs with their RGB allocations.
   *
   * The only way to answer "can this wallet receive or spend an RGB allocation
   * right now", which `createRgbUtxos` cannot: creating a colorable UTXO
   * broadcasts a transaction, and the output is unusable until it confirms. A
   * caller that treats creation as instantaneous gets
   * `InsufficientAllocationSlots` from the send instead.
   */
  async listUnspents(): Promise<Array<{ utxo: { outpoint: { txid: string; vout: number }; btcAmount: number; colorable: boolean }; rgbAllocations: unknown[] }>> {
    this.assertConnected()
    return (await this.account.listUnspents()) ?? []
  }

  /** Colorable UTXOs carrying no allocation — the slots a receive or a change output can use. */
  async countFreeColorableSlots(): Promise<number> {
    const unspents = await this.listUnspents()
    return unspents.filter((u) => u?.utxo?.colorable && (u.rgbAllocations?.length ?? 0) === 0).length
  }

  async createRgbUtxos(params: { num?: number; size?: number; feeRate?: number; upTo?: boolean }): Promise<{ success: boolean }> {
    this.assertConnected()
    await this.account.createUtxos(params)
    return { success: true }
  }

  /**
   * Issue a NIA (Non-Inflatable Asset).
   *
   * Parity with `RgbLibWasmAdapter.issueAssetNia`, which shipped first (#76) —
   * same parameters, same guarantees — so a host can feature-detect one API and
   * get the same contract from either backing. The call shapes underneath do
   * not match (this one takes an options object, the wasm binding takes
   * positional arguments), which is exactly why the difference belongs here
   * rather than at every call site.
   *
   * Not part of `IProtocolAdapter`: only the RGB-L1 adapters can issue, so
   * callers feature-detect with `typeof adapter.issueAssetNia === 'function'`.
   */
  async issueAssetNia(params: {
    ticker: string
    name: string
    precision?: number
    amounts: number[]
  }): Promise<UnifiedAsset> {
    this.assertConnected()
    if (!Array.isArray(params.amounts) || params.amounts.length === 0) {
      throw new ProtocolError('At least one issuance amount is required', 'RGB_L1', 'BAD_REQUEST')
    }
    const amounts = params.amounts.map(Number)
    // Amounts cross into rgb-lib as u64; a non-integer or negative would be
    // truncated or rejected with an opaque binding error further down.
    if (!amounts.every((n) => Number.isSafeInteger(n) && n > 0)) {
      throw new ProtocolError('Issuance amounts must be positive safe integers', 'RGB_L1', 'BAD_REQUEST', {
        amounts: params.amounts,
      })
    }

    let issued: any
    try {
      issued = await this.account.issueAssetNia({
        ticker: params.ticker,
        name: params.name,
        precision: Number(params.precision ?? 0),
        amounts,
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      throw new ProtocolError(`NIA issuance failed: ${msg}`, 'RGB_L1', 'ISSUANCE_FAILED', { message: msg })
    }

    const normalized = normalizeAsset(issued)
    // Issuance needs a colorable UTXO. Without one rgb-lib can answer without
    // an asset id, and a hollow success here would be reported as an issued
    // asset that does not exist.
    if (!normalized.asset_id) {
      throw new ProtocolError(
        'NIA issuance returned no asset id — the wallet may have no colorable UTXO',
        'RGB_L1',
        'ISSUANCE_FAILED',
      )
    }
    return rgbNiaAsset(normalized, RGB_L1_PROFILE)
  }

  /**
   * Send an RGB asset to an invoice.
   *
   * `witnessData` is required when the invoice is a **witness** receive: there
   * the sender creates the output the asset lands on, so it has to say how many
   * sats to put in it — rgb-lib refuses with `InvalidRecipientData { "missing
   * witness data for a witness recipient" }` otherwise. A blinded invoice
   * carries its own outpoint and needs none.
   *
   * `amountSat` is a real on-chain output and must clear dust; rgb-lib's own
   * colorable UTXOs are 1000 sat, which is the sane default for a caller that
   * has no reason to prefer another.
   */
  async sendAsset(params: {
    token: string
    recipient: string
    amount: number
    feeRate?: number
    minConfirmations?: number
    witnessData?: { amountSat: number; blinding?: number }
  }): Promise<any> {
    this.assertConnected()
    return this.account.transfer(params)
  }

  async sendBtcOnchain(params: { address: string; amount: number; feeRate?: number }): Promise<any> {
    this.assertConnected()
    const r: any = await this.account.sendTransaction({ to: params.address, value: params.amount, feeRate: params.feeRate })
    const txid: string = typeof r === 'string' ? r : (r?.txid ?? r?.hash ?? '')
    // A successful send must be traceable and reconcilable.
    if (!txid) {
      throw new ProtocolError('BTC send did not return a transaction ID', 'RGB_L1', 'SEND_ERROR')
    }
    return { ok: true, txid }
  }

}

/**
 * Normalize an rgb-sdk asset record (camelCase `assetId` or snake_case `asset_id`)
 * into the shape `RgbCore.rgbNiaAsset` expects.
 */
function normalizeAsset(a: any): {
  asset_id: string
  name?: string
  ticker?: string
  precision?: number | string
  balance?: { spendable?: number; settled?: number; future?: number }
} {
  return {
    asset_id: a?.assetId ?? a?.asset_id ?? a?.id ?? '',
    name: a?.name,
    ticker: a?.ticker,
    precision: a?.precision,
    balance: a?.balance,
  }
}
