import { describe, it, expect, vi } from 'vitest'
import { SparkWdkAdapter } from '../src/adapters/wdk/SparkWdkAdapter'
import { bolt11Fixture, TEST_PREIMAGE } from './fixtures/bolt11'

/** Connected adapter capturing the options passed to payLightningInvoice(). */
function adapterPayingLn() {
  const calls: any[] = []
  const adapter = new SparkWdkAdapter()
  Object.assign(adapter as any, {
    connected: true,
    account: {
      payLightningInvoice: async (opts: any) => {
        calls.push(opts)
        return {
          id: 'SparkLightningSendRequest:req-1',
          createdAt: '2026-08-30T12:00:00.000Z',
          updatedAt: '2026-08-30T12:00:01.000Z',
          network: 'BITCOIN_MAINNET',
          encodedInvoice: opts.invoice,
          fee: { originalValue: 2, originalUnit: 'SATOSHI' },
          idempotencyKey: 'idem-1',
          status: 'LIGHTNING_PAYMENT_SUCCEEDED',
          typename: 'LightningSendRequest',
          paymentPreimage: TEST_PREIMAGE,
        }
      },
    },
  })
  return { adapter, calls }
}

// Amountless invoice; settlement is proven by TEST_PREIMAGE for its payment hash.
const LN_INVOICE = bolt11Fixture({ hrp: 'lnbc' })

describe('SparkWdkAdapter.sendPayment Lightning (amountless invoice parity)', () => {
  it('passes amountSatsToSend for an amountless invoice (explicit amount given)', async () => {
    const { adapter, calls } = adapterPayingLn()
    await adapter.sendPayment({ invoice: LN_INVOICE, amount: 7_500 } as any)
    expect(calls[0].invoice).toBe(LN_INVOICE)
    expect(calls[0].amountSatsToSend).toBe(7_500)
  })

  it('omits amountSatsToSend for an amount-carrying invoice (no explicit amount)', async () => {
    const { adapter, calls } = adapterPayingLn()
    await adapter.sendPayment({ invoice: LN_INVOICE } as any)
    expect('amountSatsToSend' in calls[0]).toBe(false)
  })

  it('omits amountSatsToSend when the explicit amount is zero', async () => {
    const { adapter, calls } = adapterPayingLn()
    await adapter.sendPayment({ invoice: LN_INVOICE, amount: 0 } as any)
    expect('amountSatsToSend' in calls[0]).toBe(false)
  })

  it('maps the declared LightningSendRequest fields and invoice amount', async () => {
    const { adapter } = adapterPayingLn()
    const result = await adapter.sendPayment({ invoice: bolt11Fixture({ hrp: 'lnbc1m' }) } as any)
    expect(result).toEqual({
      paymentHash: 'SparkLightningSendRequest:req-1',
      preimage: TEST_PREIMAGE,
      amount: 100_000,
      fee: 2,
      status: 'confirmed',
      timestamp: Date.parse('2026-08-30T12:00:00.000Z'),
    })
  })
})

describe('SparkWdkAdapter.sendPayment on-chain destination', () => {
  it('withdraws to a Bitcoin address instead of failing the Spark-address check', async () => {
    const withdrawCalls: any[] = []
    const adapter = new SparkWdkAdapter()
    Object.assign(adapter as any, {
      connected: true,
      // spark-sdk's validator throws on non-Spark input rather than returning false.
      sdk: {
        isValidSparkAddress: () => {
          throw new Error('Invalid Spark address prefix')
        },
      },
      account: {
        _wallet: {
          getWithdrawalFeeQuote: async () => ({
            id: 'quote-1',
            l1BroadcastFeeMedium: { originalValue: 1440 },
            userFeeMedium: { originalValue: 750 },
          }),
          withdraw: async (opts: any) => {
            withdrawCalls.push(opts)
            return { id: 'exit-1' }
          },
        },
      },
    })
    const result = await adapter.sendPayment({
      invoice: 'bcrt1pzflae0sdljvlsacfdce8aum8dtgd2f5fvpjujze8wa6azh45z8wsg0ulw9',
      amount: 10_000,
    } as any)
    expect(withdrawCalls).toHaveLength(1)
    expect(result.paymentHash).toBe('exit-1')
  })
})

describe.each(['sendPayment', 'sendBtcOnchain'] as const)('SparkWdkAdapter.%s withdrawal fee', (method) => {
  const address = 'bcrt1pzflae0sdljvlsacfdce8aum8dtgd2f5fvpjujze8wa6azh45z8wsg0ulw9'

  function setup(broadcast: unknown, user: unknown) {
    const withdraw = vi.fn(async () => ({ id: 'exit' }))
    const getWithdrawalFeeQuote = async () => ({
      id: 'quote',
      l1BroadcastFeeMedium: { originalValue: broadcast },
      userFeeMedium: { originalValue: user },
    })
    const adapter = new SparkWdkAdapter()
    Object.assign(adapter, {
      connected: true,
      sdk: { isValidSparkAddress: () => false },
      account: { _wallet: { withdraw, getWithdrawalFeeQuote } },
    })
    const send = (amount: number) => method === 'sendPayment'
      ? adapter.sendPayment({ invoice: address, amount })
      : adapter.sendBtcOnchain({ address, amount })
    return { send, withdraw }
  }

  it.each([[0, 0], [5500, 500]])('accepts fees of %s + %s within the cap', async (broadcast, user) => {
    const { send, withdraw } = setup(broadcast, user)
    await send(10_000)
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      amountSats: 10_000, feeAmountSats: broadcast + user, feeQuoteId: 'quote', onchainAddress: address,
    }))
  })

  it.each([
    [5500, 501], [1, -1], [-1, 1], [1.5, 0], [0, NaN], [Infinity, 0],
    [undefined, 1], [1, undefined], [0, '5'], [Number.MAX_SAFE_INTEGER, 1],
    [0, Number.MAX_SAFE_INTEGER + 1],
  ])('refuses fees of %s + %s outside the allowed range', async (broadcast, user) => {
    const { send, withdraw } = setup(broadcast, user)
    await expect(send(10_000)).rejects.toThrow(/withdrawal/)
    expect(withdraw).not.toHaveBeenCalled()
  })

  it('requires a valid amount to calculate the cap', async () => {
    const { send, withdraw } = setup(1, 0)
    await expect(send(NaN)).rejects.toThrow()
    expect(withdraw).not.toHaveBeenCalled()
  })
})
