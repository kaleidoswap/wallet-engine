import { describe, expect, it } from 'vitest'
import type { IProtocolAdapter } from '../src/adapters/IProtocolAdapter'
import { ProtocolManager } from '../src/manager/ProtocolManager'
import type { Quote } from '../src/types/base'

describe('swap quote approval snapshot', () => {
  it('executes the exact approved terms across an asynchronous adapter boundary', async () => {
    let connected = false
    let continueExecution = () => {}
    const executionGate = new Promise<void>((resolve) => {
      continueExecution = () => resolve()
    })
    const executed: Quote[] = []
    const adapter = {
      protocolName: 'RGB_LN',
      capabilities: [],
      supportedLayers: [],
      version: 'test',
      connect: async () => { connected = true },
      disconnect: async () => { connected = false },
      isConnected: () => connected,
      supportsSwaps: () => true,
      executeSwap: async (approved: Quote) => {
        await executionGate
        executed.push(approved)
        return { swapId: 's1', status: 'pending', quote: approved, timestamp: 0 }
      },
    } as unknown as IProtocolAdapter
    const manager = new ProtocolManager({ policy: { maxAmountSat: 100_000 } })
    manager.registerAdapter(adapter)
    await manager.connect('RGB_LN', { protocol: 'RGB_LN' })
    const quote: Quote & { receiverAddress: string } = {
      id: 'q1',
      fromAsset: 'BTC',
      fromAmount: 100_000,
      toAsset: 'XAUT',
      toAmount: 10,
      price: 1,
      fee: { amount: 100, asset: 'BTC', breakdown: { baseFee: 50, variableFee: 30, networkFee: 20 } },
      expiresAt: 1_900_000_000_000,
      provider: 'maker',
      receiverAddress: 'receiver-1',
    }
    const approvedTerms = structuredClone(quote)

    const execution = manager.executeSwap(quote)
    quote.fee.amount = 500
    quote.fee.breakdown!.networkFee = 400
    quote.receiverAddress = 'receiver-2'
    quote.id = 'q2'
    quote.fromAsset = 'XAUT'
    quote.fromAmount = 900_000
    quote.toAsset = 'BTC'
    quote.toAmount = 1
    quote.expiresAt = 1
    continueExecution()

    await execution
    expect(executed).toHaveLength(1)
    expect(executed[0]).not.toBe(quote)
    expect(executed[0]).toEqual(approvedTerms)
    expect(Object.isFrozen(executed[0])).toBe(true)
    expect(Object.isFrozen(executed[0].fee)).toBe(true)
    expect(Object.isFrozen(executed[0].fee.breakdown)).toBe(true)

    for (const change of [{ rfqId: 'other' }, { fromAmount: 1.1 }, { toAmount: Number.MAX_SAFE_INTEGER + 1 }]) {
      await expect(manager.executeSwap({ ...approvedTerms, ...change })).rejects.toThrow()
    }
    expect(executed).toHaveLength(1)
  })
})
