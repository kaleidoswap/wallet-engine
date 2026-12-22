import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ArkTransaction } from '@arkade-os/sdk'
import { ArkadeAdapter } from '../src/adapters/ArkadeAdapter'
import { arkadeClientManager } from '../src/lib/arkade-client-manager'
import { convertArkTxToUnifiedAll } from '../src/lib/arkade-converters'
import { boardingUnsettled, commitmentIdRow, sentSettled, sentUnsettled } from './fixtures/arkade'

function adapterWith(history: unknown[]) {
  vi.spyOn(arkadeClientManager, 'ownsSession').mockReturnValue(true)
  vi.spyOn(arkadeClientManager, 'getWallet').mockReturnValue({ getTransactionHistory: async () => history } as never)
  return Object.assign(new ArkadeAdapter(), { session: {} })
}

afterEach(() => vi.restoreAllMocks())

describe('ArkadeAdapter.getPaymentStatus', () => {
  it('finds a settled send by its Ark transaction ID', async () => {
    const id = sentSettled.key.arkTxid
    expect(await adapterWith([sentUnsettled, sentSettled]).getPaymentStatus(id)).toMatchObject({
      paymentHash: id,
      status: 'confirmed',
      amount: 12_000,
      timestamp: sentSettled.createdAt,
    })
  })

  it('finds rows by commitment and boarding transaction ID', async () => {
    const adapter = adapterWith([commitmentIdRow, boardingUnsettled])
    expect((await adapter.getPaymentStatus(commitmentIdRow.key.commitmentTxid)).amount).toBe(Math.abs(commitmentIdRow.amount))
    expect((await adapter.getPaymentStatus(boardingUnsettled.key.boardingTxid)).amount).toBe(20_000)
  })

  it('keeps an unsettled send and an unknown ID pending', async () => {
    const adapter = adapterWith([sentUnsettled])
    expect((await adapter.getPaymentStatus(sentUnsettled.key.arkTxid)).status).toBe('pending')
    expect(await adapter.getPaymentStatus('f'.repeat(64))).toEqual({ paymentHash: 'f'.repeat(64), status: 'pending' })
  })
})

it('native history keeps an unsettled send pending', async () => {
  const status = async (tx: unknown) => (await convertArkTxToUnifiedAll(tx as ArkTransaction, async () => null))[0].status
  expect(await status(sentUnsettled)).toBe('pending')
  expect(await status(sentSettled)).toBe('confirmed')
})
