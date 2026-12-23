import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ wallet: null as unknown }))
vi.mock('../src/lib/spark-client-manager', () => ({
  sparkClientManager: {
    isInitialized: () => state.wallet !== null,
    ownsSession: () => state.wallet !== null,
    getWallet: () => state.wallet,
    getConfig: () => ({ protocol: 'SPARK', network: 'regtest', mnemonic: '' }),
  },
}))

import * as sdk from '@buildonspark/spark-sdk'
import { SparkAdapter } from '../src/adapters/SparkAdapter'
import { SparkWdkAdapter } from '../src/adapters/wdk/SparkWdkAdapter'
import { sparkAddress, testPubkey } from './fixtures/spark-address'

const TOKEN = new Uint8Array(32).fill(1)
const tokenId = (bytes: Uint8Array) => sdk.encodeBech32mTokenIdentifier({ tokenIdentifier: bytes, network: 'REGTEST' })

function invoice(paymentType: unknown) {
  return sdk.encodeSparkAddress({
    identityPublicKey: Buffer.from(testPubkey()).toString('hex'),
    network: 'REGTEST',
    sparkInvoiceFields: {
      version: 1,
      id: Uint8Array.from([0, 0, 0, 0, 0, 0, 0x40, 0, 0x80, 0, 0, 0, 0, 0, 0, 1]),
      paymentType,
    } as never,
  })
}
const tokens = (amount?: number, tokenIdentifier: Uint8Array | undefined = TOKEN) =>
  invoice({
    $case: 'tokensPayment',
    tokensPayment: { tokenIdentifier, amount: amount === undefined ? undefined : new Uint8Array([amount]) },
  })

function setup(native: boolean) {
  const fulfill = vi.fn(async () => ({
    satsTransactionSuccess: [],
    satsTransactionErrors: [],
    tokenTransactionSuccess: [{ txid: 'token-tx' }],
    tokenTransactionErrors: [],
    invalidInvoices: [],
  }))
  const transferTokens = vi.fn(async () => 'plain-tx')
  const wallet = {
    fulfillSparkInvoice: fulfill,
    transferTokens,
    getSparkAddress: async () => sparkAddress('sparkrt'),
    getBalance: async () => ({ balance: 0n, tokenBalances: new Map() }),
  }
  state.wallet = wallet
  const adapter = native
    ? Object.assign(new SparkAdapter(), { connected: true })
    : Object.assign(new SparkWdkAdapter(), { connected: true, sdk, account: { _wallet: wallet } })
  const send = (recipientId: string, amount = 100, assetId: string = tokenId(TOKEN)) =>
    (adapter as SparkAdapter).sendAsset({ assetId, amount, recipientId } as never)
  return { send, fulfill, transferTokens }
}

afterEach(() => { state.wallet = null })

describe.each([true, false])('Spark token invoice terms (native=%s)', (native) => {
  it('pays an invoice whose token and amount match the request', async () => {
    const { send, fulfill } = setup(native)
    await expect(send(tokens(100))).resolves.toMatchObject({ txId: 'token-tx' })
    expect(fulfill).toHaveBeenCalledWith([{ invoice: tokens(100), amount: 100n }])
  })

  it('uses the requested amount for an amountless invoice', async () => {
    const { send, fulfill } = setup(native)
    await send(tokens(), 7)
    expect(fulfill).toHaveBeenCalledWith([{ invoice: tokens(), amount: 7n }])
  })

  it.each([
    ['another token', tokens(100, new Uint8Array(32).fill(2)), 100, /token differs/],
    ['a larger amount', tokens(200), 100, /amount differs/],
    ['a smaller amount', tokens(50), 100, /amount differs/],
    ['sats', invoice({ $case: 'satsPayment', satsPayment: { amount: 100 } }), 100, /requires a tokens invoice/],
  ])('refuses an invoice for %s before paying', async (_name, target, amount, message) => {
    const { send, fulfill } = setup(native)
    await expect(send(target, amount)).rejects.toThrow(message)
    expect(fulfill).not.toHaveBeenCalled()
  })

  it('refuses when the requested asset is not a Spark token identifier', async () => {
    const { send, fulfill } = setup(native)
    await expect(send(tokens(100), 100, 'token')).rejects.toThrow(/token differs/)
    expect(fulfill).not.toHaveBeenCalled()
  })

  it('still transfers to a plain Spark address', async () => {
    const { send, transferTokens } = setup(native)
    await expect(send(sparkAddress('sparkrt'))).resolves.toMatchObject({ txId: 'plain-tx' })
    expect(transferTokens).toHaveBeenCalledOnce()
  })
})
