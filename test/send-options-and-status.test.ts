import { afterEach, describe, expect, it, vi } from 'vitest'

const sparkState = vi.hoisted(() => ({ wallet: null as any }))
vi.mock('../src/lib/spark-client-manager', () => ({
  sparkClientManager: {
    isInitialized: () => sparkState.wallet !== null,
    ownsSession: () => sparkState.wallet !== null,
    getWallet: () => sparkState.wallet,
    getConfig: () => ({ protocol: 'SPARK', network: 'regtest', mnemonic: '' }),
  },
}))

import { ArkadeAdapter } from '../src/adapters/ArkadeAdapter'
import { SparkAdapter } from '../src/adapters/SparkAdapter'
import { ArkadeWdkAdapter } from '../src/adapters/wdk/ArkadeWdkAdapter'
import { RgbLibWasmAdapter } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { SparkWdkAdapter } from '../src/adapters/wdk/SparkWdkAdapter'
import { formatAmount } from '../src/lib/amount'
import { arkadeClientManager } from '../src/lib/arkade-client-manager'

const BTC_ADDRESS = 'bcrt1pzflae0sdljvlsacfdce8aum8dtgd2f5fvpjujze8wa6azh45z8wsg0ulw9'
const live = <T extends object>(adapter: T, state: object = {}): T =>
  Object.assign(adapter as any, { connected: true, ...state })

afterEach(() => {
  sparkState.wallet = null
  vi.restoreAllMocks()
})

describe('Spark on-chain withdrawal limit', () => {
  const wallet = () => ({
    getWithdrawalFeeQuote: async () => ({
      id: 'quote',
      l1BroadcastFeeMedium: { originalValue: 1_000 },
      userFeeMedium: { originalValue: 500 },
    }),
    withdraw: vi.fn(async () => ({ id: 'exit' })),
  })

  it.each([
    ['native', () => live(new SparkAdapter())],
    ['wdk', () => live(new SparkWdkAdapter(), { account: { _wallet: sparkState.wallet } })],
  ])('%s: refuses a fee above maxFeeSats', async (_name, make) => {
    sparkState.wallet = wallet()
    const adapter = make()
    const pay = (maxFeeSats: number) => adapter.sendPayment({ invoice: BTC_ADDRESS, amount: 10_000, maxFeeSats })
    await expect(pay(1_499)).rejects.toThrow(/exceeds the limit of 1499/)
    expect(sparkState.wallet.withdraw).not.toHaveBeenCalled()
    await expect(pay(1_500)).resolves.toMatchObject({ paymentHash: 'exit' })
  })
})

describe('Spark invoice expiry', () => {
  it('is encoded as reported, by default too', async () => {
    const encode = vi.fn(async (_options: { expiryTime?: Date }) => 'spark1invoice')
    const wdk = live(new SparkWdkAdapter(), {
      account: { createSparkSatsInvoice: encode, createSparkTokensInvoice: encode },
    })
    sparkState.wallet = { createSatsInvoice: encode }
    const native = live(new SparkAdapter())
    const made = [
      await wdk.createInvoice({ amount: 1 }),
      await wdk.createInvoice({ asset: 'token', assetAmount: 1, expirySeconds: 60 }),
      await wdk.createSparkInvoice({ amount: 1 }),
      await native.createSparkInvoice({ amount: 1 }),
    ]
    expect(encode).toHaveBeenCalledTimes(4)
    made.forEach(({ expiresAt }, i) => expect(encode.mock.calls[i][0].expiryTime?.getTime()).toBe(expiresAt))
  })
})

describe('Spark history', () => {
  it('reports expired and returned direct transfers as failed', async () => {
    const transfers = ['TRANSFER_STATUS_EXPIRED', 'TRANSFER_STATUS_RETURNED', 'TRANSFER_STATUS_SENDER_INITIATED'].map(
      (status, i) => ({ id: `t${i}`, type: 'TRANSFER', status, totalValue: 1, createdTime: new Date(3 - i) }),
    )
    const adapter = live(new SparkWdkAdapter(), { account: { getTransfers: async () => transfers } })
    const seen = await adapter.listTransactions()
    expect(Object.fromEntries(seen.map((t) => [t.id, t.status]))).toEqual({
      t0: 'failed',
      t1: 'failed',
      t2: 'confirmed',
    })
  })
})

describe('Arkade sends', () => {
  function native(wallet: object) {
    vi.spyOn(arkadeClientManager, 'isInitialized').mockReturnValue(true)
    vi.spyOn(arkadeClientManager, 'ownsSession').mockReturnValue(true)
    vi.spyOn(arkadeClientManager, 'getWallet').mockReturnValue(wallet as never)
    return new ArkadeAdapter()
  }

  it('refuse a fee rate they cannot apply', async () => {
    const send = vi.fn(async () => 'txid')
    const params = { address: BTC_ADDRESS, amount: 1_000, feeRate: 2 }
    await expect(native({ send }).sendBtcOnchain(params)).rejects.toThrow(/fee rate/)
    const wdk = live(new ArkadeWdkAdapter(), { account: { _wallet: { send } }, wallet: { send } })
    await expect(wdk.sendBtcOnchain(params)).rejects.toThrow(/fee rate/)
    expect(send).not.toHaveBeenCalled()
  })

  it('select only what the SDK lets a wallet spend', async () => {
    const vtxo = (txid: string) => ({
      txid,
      vout: 0,
      value: 5_000,
      status: { confirmed: true },
      virtualStatus: { state: 'settled', batchExpiry: Date.now() + 86_400_000 },
      createdAt: new Date(),
    })
    const [free, reserved] = [vtxo('a'), vtxo('b')]
    const send = vi.fn(async (_params: { selectedVtxos?: unknown[] }) => 'txid')
    const getSpendableVtxos = vi.fn(async () => [free])
    await native({ send, getSpendableVtxos, getVtxos: async () => [reserved, free] }).sendBtcOnchain({
      address: BTC_ADDRESS,
      amount: 4_000,
    })
    expect(getSpendableVtxos).toHaveBeenCalledWith({ withRecoverable: false, genericallySpendableOnly: true })
    expect(send.mock.calls[0][0].selectedVtxos).toEqual([free])
  })
})

describe('RGB wallet state', () => {
  it('says when it is not saved and can be saved again', async () => {
    let fail = true
    const adapter = live(new RgbLibWasmAdapter(), {
      online: {},
      account: {
        flush: async () => {
          if (fail) throw new Error('quota')
        },
      },
    })
    expect(adapter.hasUnsavedState()).toBe(false)
    await expect(adapter.persistState()).rejects.toMatchObject({ code: 'STATE_NOT_SAVED' })
    expect(adapter.hasUnsavedState()).toBe(true)
    fail = false
    await adapter.persistState()
    expect(adapter.hasUnsavedState()).toBe(false)
  })
})

describe('formatAmount', () => {
  it('bounds the precision it renders', () => {
    expect(formatAmount(1, 1e308)).toHaveLength(257)
    expect(formatAmount(1, 255)).toHaveLength(257)
  })
})
