import { afterEach, describe, expect, it, vi } from 'vitest'

import { RgbAdapter } from '../src/adapters/RgbAdapter'
import { kaleidoClientManager } from '../src/lib/kaleido-client-manager'
import { validateSwapQuoteTerms } from '../src/lib/swap-money'
import { KaleidoswapSwapStore, type KaleidoswapSwapRecord } from '../src/swap/kaleidoswap-swap-store'

afterEach(() => vi.restoreAllMocks())

function connected(client: { rln?: object; maker?: object }, config: object = {}) {
  vi.spyOn(kaleidoClientManager, 'isInitialized').mockReturnValue(true)
  vi.spyOn(kaleidoClientManager, 'ownsSession').mockReturnValue(true)
  vi.spyOn(kaleidoClientManager, 'hasNode').mockReturnValue(true)
  vi.spyOn(kaleidoClientManager, 'getClient').mockReturnValue(client as never)
  const adapter = new RgbAdapter()
  Object.assign(adapter as never, { connected: true, config })
  return adapter
}

describe('RgbAdapter.sendPayment terms', () => {
  const node = (encoded: object = {}) => ({
    sendPayment: vi.fn(async (_body: Record<string, unknown>) => ({ payment_hash: 'ph', status: 'Succeeded' })),
    decodeLNInvoice: async () => ({ payment_hash: 'ph', ...encoded }),
  })

  it.each([
    ['camelCase', { assetId: 'rgb:usdt', assetAmount: 7 }],
    ['snake_case', { asset_id: 'rgb:usdt', asset_amount: 7 }],
  ])('forwards %s asset terms and refuses ones the invoice contradicts', async (_name, terms) => {
    const open = node()
    await connected({ rln: open }).sendPayment({ invoice: 'lnbc1ptest', ...terms } as never)
    expect(open.sendPayment.mock.calls[0][0]).toMatchObject({ asset_id: 'rgb:usdt', asset_amount: 7 })

    const other = node({ asset_id: 'rgb:other', asset_amount: 7 })
    await expect(
      connected({ rln: other }).sendPayment({ invoice: 'lnbc1ptest', ...terms } as never),
    ).rejects.toMatchObject({ code: 'ASSET_MISMATCH' })
    expect(other.sendPayment).not.toHaveBeenCalled()
  })

  it.each([{ assetId: 'BTC' }, { asset_id: 'btc' }])('refuses an asset invoice when asked to pay %o', async (terms) => {
    const other = node({ asset_id: 'rgb:other', asset_amount: 7 })
    await expect(
      connected({ rln: other }).sendPayment({ invoice: 'lnbc1ptest', ...terms } as never),
    ).rejects.toMatchObject({ code: 'ASSET_MISMATCH' })
    expect(other.sendPayment).not.toHaveBeenCalled()

    const plain = node()
    await connected({ rln: plain }).sendPayment({ invoice: 'lnbc1ptest', ...terms } as never)
    expect(plain.sendPayment.mock.calls[0][0]).not.toHaveProperty('asset_id')
  })

  it('refuses a fee limit it cannot apply', async () => {
    const rln = node()
    await expect(connected({ rln }).sendPayment({ invoice: 'lnbc1ptest', maxFeeSats: 5 })).rejects.toThrow(
      /routing-fee limit/,
    )
    expect(rln.sendPayment).not.toHaveBeenCalled()
  })
})

describe('RgbAdapter.getConnectionInfo', () => {
  const rln = {
    getNodeInfo: async () => ({ pubkey: '02' }),
    getNetworkInfo: async () => ({ network: 'Mainnet', height: 1 }),
  }

  it('reports the network of the node when the host configured none', async () => {
    await expect(connected({ rln }).getConnectionInfo()).resolves.toMatchObject({ network: 'mainnet' })
  })

  it('names no network when neither the host nor the node does', async () => {
    const info = await connected({
      rln: {
        ...rln,
        getNetworkInfo: async () => {
          throw new Error('down')
        },
      },
    }).getConnectionInfo()
    expect(info.network).toBeUndefined()
  })
})

describe('swap quote terms', () => {
  const returned = { fromAsset: 'btc', toAsset: 'rgb:usdt', fromAmount: 1_000, toAmount: 50 }

  it('bind a requested output amount, with or without an input amount', () => {
    const pair = { fromAsset: 'btc', toAsset: 'rgb:usdt' }
    expect(validateSwapQuoteTerms({ ...pair, toAmount: 50, maxFromAmount: 1_000 }, returned)).toMatchObject({ toAmount: 50 })
    for (const requested of [{ toAmount: 51, maxFromAmount: 1_000 }, { fromAmount: 1_000, toAmount: 51 }]) {
      expect(() => validateSwapQuoteTerms({ ...pair, ...requested }, returned)).toThrow(/to-leg/)
    }
    expect(() => validateSwapQuoteTerms(pair, returned)).toThrow(/from or a to amount/)
  })
})

describe('swap quote ceiling', () => {
  it('refuses a quote above maxFromAmount', () => {
    const returned = { fromAsset: 'btc', toAsset: 'rgb:usdt', fromAmount: 1_000, toAmount: 50 }
    const request = { fromAsset: 'btc', toAsset: 'rgb:usdt', toAmount: 50 }
    expect(validateSwapQuoteTerms({ ...request, maxFromAmount: 1_000 }, returned)).toMatchObject({ fromAmount: 1_000 })
    expect(() => validateSwapQuoteTerms({ ...request, maxFromAmount: 999 }, returned)).toThrow(/requested maximum/)
    expect(() => validateSwapQuoteTerms({ ...request, maxFromAmount: NaN }, returned)).toThrow(/finite/)
  })

  it('is required without an input amount, before the maker is asked', async () => {
    const getQuote = vi.fn()
    const adapter = connected({ maker: { getQuote } }, { makerUrl: 'https://maker-a.example' })
    const request = { fromAsset: 'btc', toAsset: 'rgb:usdt', toAmount: 50 }
    await expect(adapter.getSwapQuote(request)).rejects.toMatchObject({ code: 'MAX_FROM_AMOUNT_REQUIRED' })
    await expect(adapter.getSwapQuote({ ...request, maxFromAmount: 0 })).rejects.toMatchObject({ code: 'BAD_AMOUNT' })
    expect(getQuote).not.toHaveBeenCalled()
  })
})

describe('swap recovery records', () => {
  const HASH = 'ab'.repeat(32)
  const record = (patch: Partial<KaleidoswapSwapRecord> = {}): KaleidoswapSwapRecord => ({
    quoteId: 'rfq',
    paymentHash: HASH,
    maker: 'https://maker-a.example/api',
    accessToken: 'token-a',
    fromAsset: 'btc',
    fromAmount: 1,
    toAsset: 'rgb:usdt',
    toAmount: 1,
    expiresAt: 1,
    createdAt: 1,
    updatedAt: 1,
    state: 'pending',
    ...patch,
  })
  const adapterWith = async (maker: string, saved: KaleidoswapSwapRecord, status = 'Pending') => {
    const getAtomicSwapStatus = vi.fn(async (_request: { access_token: string }) => ({ swap: { status } }))
    const adapter = connected({ maker: { getAtomicSwapStatus } }, { makerUrl: maker })
    const store = new KaleidoswapSwapStore()
    await store.save(saved)
    Object.assign(adapter as never, { swapStore: store })
    return { adapter, store, getAtomicSwapStatus }
  }

  it('are only looked up at the maker that issued them', async () => {
    const other = await adapterWith('https://maker-b.example/api', record())
    await expect(other.adapter.getSwapStatus(HASH)).rejects.toMatchObject({ code: 'SWAP_MAKER_MISMATCH' })
    expect(other.getAtomicSwapStatus).not.toHaveBeenCalled()

    const same = await adapterWith('https://maker-a.example/api/', record())
    await expect(same.adapter.getSwapStatus(HASH)).resolves.toMatchObject({ status: 'pending', accessToken: 'token-a' })
    expect(same.getAtomicSwapStatus.mock.calls[0][0].access_token).toBe('token-a')
  })

  it('that name no maker keep their token and stay incomplete', async () => {
    const { adapter, store, getAtomicSwapStatus } = await adapterWith(
      'https://maker-b.example/api',
      record({ maker: undefined }),
      'Succeeded',
    )
    const looked = await adapter.getSwapStatus(HASH)
    expect(looked.accessToken).toBeUndefined()
    expect(getAtomicSwapStatus.mock.calls[0][0].access_token).toBe('')
    await adapter.getSwapStatus(HASH, 'token-a')
    expect(getAtomicSwapStatus.mock.calls[1][0].access_token).toBe('token-a')
    expect(await store.listIncomplete()).toMatchObject([{ quoteId: 'rfq', state: 'pending', accessToken: 'token-a' }])
  })

  it('keep a final state when a later status is not final', async () => {
    const { adapter, store } = await adapterWith('https://maker-a.example/api', record({ state: 'confirmed' }))
    await expect(adapter.getSwapStatus(HASH)).resolves.toMatchObject({ status: 'confirmed' })
    expect((await store.find('rfq'))?.state).toBe('confirmed')
  })

  it('let one context at a time execute a quote', async () => {
    const held = new Set<string>()
    const request = async (name: string, _options: object, run: (lock: unknown) => unknown) => {
      if (held.has(name)) return run(null)
      held.add(name)
      try {
        return await run({})
      } finally {
        held.delete(name)
      }
    }
    vi.stubGlobal('navigator', { locks: { request } })
    try {
      const store = new KaleidoswapSwapStore('wallet')
      const release = await store.claim('rfq')
      expect(release).toBeTypeOf('function')
      // Stands for another context: it shares no in-process claims.
      const elsewhere = new KaleidoswapSwapStore('wallet')
      vi.spyOn(elsewhere, 'tryClaim').mockReturnValue(true)
      expect(await elsewhere.claim('rfq')).toBeNull()
      release!()
      await vi.waitFor(() => expect(held.size).toBe(0))
      const again = await store.claim('rfq')
      expect(again).toBeTypeOf('function')
      again!()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
