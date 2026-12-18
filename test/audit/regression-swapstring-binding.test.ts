import { afterEach, describe, expect, it, vi } from 'vitest'

import { RgbAdapter } from '../../src/adapters/RgbAdapter'
import { kaleidoClientManager } from '../../src/lib/kaleido-client-manager'
import { verifySwapstring } from '../../src/lib/swap-money'
import type { Quote } from '../../src/types/base'

/**
 * The swapstring the maker returns on init is what the taker's node whitelists,
 * and the node knows nothing about the approved quote. A hostile or buggy maker
 * that returns different terms must be refused before whitelisting.
 */
const HASH = 'e'.repeat(64)
const OTHER_HASH = 'f'.repeat(64)

function approved(id: string): Quote {
  return {
    id,
    fromAsset: 'BTC',
    fromAmount: 100_000,
    toAsset: 'rgb:USDT',
    toAmount: 1_000,
    price: 100,
    fee: { amount: 0, asset: 'BTC' },
    expiresAt: Date.now() + 60_000,
    provider: 'kaleidoswap',
  }
}

const GOOD = `100000/btc/1000/rgb:USDT/1790000000/${HASH}`
const HOSTILE: Array<[string, string]> = [
  ['inflated from amount', `1000000/btc/1000/rgb:USDT/1790000000/${HASH}`],
  ['shrunk to amount', `100000/btc/1/rgb:USDT/1790000000/${HASH}`],
  ['substituted to asset', `100000/btc/1000/rgb:WORTHLESS/1790000000/${HASH}`],
  ['substituted from asset', `100000/rgb:USDT/1000/rgb:USDT/1790000000/${HASH}`],
  ['different payment hash', `100000/btc/1000/rgb:USDT/1790000000/${OTHER_HASH}`],
  ['non-numeric amount', `100000abc/btc/1000/rgb:USDT/1790000000/${HASH}`],
  ['wrong field count', `100000/btc/1000/rgb:USDT/${HASH}`],
]

afterEach(() => kaleidoClientManager.reset())

describe('verifySwapstring', () => {
  it('accepts the approved terms, with BTC in any case', () => {
    expect(() => verifySwapstring(GOOD, approved('q'), HASH)).not.toThrow()
    expect(() =>
      verifySwapstring(GOOD.replace('/btc/', '/BTC/'), approved('q'), HASH),
    ).not.toThrow()
  })

  it.each(HOSTILE)('refuses a %s', (_, swapstring) => {
    expect(() => verifySwapstring(swapstring, approved('q'), HASH)).toThrow(
      expect.objectContaining({ code: 'SWAPSTRING_MISMATCH' }),
    )
  })
})

describe('RgbAdapter.executeSwap binds the swapstring to the approval', () => {
  function adapterWith(swapstring: string) {
    const calls = { whitelisted: [] as string[], executed: 0 }
    vi.spyOn(kaleidoClientManager, 'ownsSession').mockReturnValue(true)
    ;(kaleidoClientManager as any).client = {
      maker: {
        initSwap: async () => ({ swapstring, payment_hash: HASH, access_token: 'tok' }),
        executeSwap: async () => { calls.executed += 1 },
      },
      rln: {
        getTakerPubkey: async () => 'pub',
        whitelistSwap: async ({ swapstring: s }: { swapstring: string }) => { calls.whitelisted.push(s) },
      },
    }
    const adapter = new RgbAdapter()
    Object.assign(adapter as never, {
      connected: true,
      config: { makerUrl: 'https://maker', network: 'regtest' },
    })
    return { adapter, calls }
  }

  it('whitelists and executes a matching swapstring', async () => {
    const { adapter, calls } = adapterWith(GOOD)
    await adapter.executeSwap(approved('native-good'))
    expect(calls.whitelisted).toEqual([GOOD])
    expect(calls.executed).toBe(1)
  })

  it.each(HOSTILE)('never whitelists a %s', async (_, swapstring) => {
    const { adapter, calls } = adapterWith(swapstring)
    await expect(adapter.executeSwap(approved(`native-${swapstring}`))).rejects.toMatchObject({
      code: 'SWAPSTRING_MISMATCH',
    })
    expect(calls.whitelisted).toEqual([])
    expect(calls.executed).toBe(0)
  })
})
