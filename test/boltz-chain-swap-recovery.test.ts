import { beforeEach, describe, expect, it, vi } from 'vitest'
import { boltzSwapClientManager } from '../src/lib/boltz-swap-client-manager'
import { EsploraChainDataProvider } from '../src/lib/esplora-chain-data'
import type { ChainTransaction, IChainDataProvider, IStorageProvider } from '../src/ports'
import { BoltzChainSwap, nextPhase, type BoltzChainSwapConfig } from '../src/swap/BoltzChainSwap'
import { BoltzChainSwapStore, encode, type BoltzChainSwapRecord } from '../src/swap/boltz-swap-store'

/** Recovery records of chain swaps: what they keep, and until when. */

class MemoryStorage implements IStorageProvider {
  private map = new Map<string, string>()
  async get(key: string) {
    return this.map.get(key) ?? null
  }
  async set(key: string, value: string) {
    this.map.set(key, value)
  }
  async remove(key: string) {
    this.map.delete(key)
  }
  async keys() {
    return [...this.map.keys()]
  }
}

const REFUND_ADDRESS = 'bcrt1pzflae0sdljvlsacfdce8aum8dtgd2f5fvpjujze8wa6azh45z8wsg0ulw9'
const LIQUID_LOCKUP =
  'el1pqgft7r4ytdenml0gaj67393sd3qkt3nxex0ut5dt3plhzwf6jaww5wpq7p3x4f75f5gch3gktgxxwu2rxm394tsw8dchxedsc6r53w75cj24fq2u2ls5'
const LIQUID_SCRIPT = '51203820f0626aa7d44d118bc5165a0c67714336e25aae0e3b717365b0c68748bbd4'
const BTC_LOCKUP = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'
const BTC_SCRIPT = '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const USER_TXID = '44'.repeat(32)
const SPEND_TXID = '55'.repeat(32)
const SERVER_TXID = '11'.repeat(32)
const CLAIM_TXID = '22'.repeat(32)
const REFUND_TXID = '33'.repeat(32)

const BASE: BoltzChainSwapRecord = {
  swapId: 'swap-1',
  index: 0,
  from: 'BTC',
  to: 'L-BTC',
  userLockAmount: 100_000,
  serverLockAmount: 99_000,
  claimTimeoutBlockHeight: 5000,
  lockupAddress: BTC_LOCKUP,
  destinationAddress: 'el1qdestination',
  refundAddress: REFUND_ADDRESS,
  phase: 'server_locked',
  createdAt: 1,
  updatedAt: 1,
  response: encode({ swapAuth: 'auth', lockupDetails: {}, claimDetails: { lockupAddress: LIQUID_LOCKUP } }),
}

let txs: Map<string, ChainTransaction>
let tip: number
let status: string
let paymentStatus: string | undefined
let claims: Array<Record<string, unknown>>
let refunds: Array<Record<string, unknown>>
let lockupSpend: string | null
let broadcastFailure: Error | null
let refundFailure: ((params: Record<string, unknown>) => void) | null

const chainData: IChainDataProvider = {
  tipHeight: async () => tip,
  getTransaction: async (_chain, txid) => txs.get(txid) ?? null,
  getOutspend: async () => (lockupSpend ? { spent: true, txid: lockupSpend, vin: 0 } : { spent: false }),
}

const transaction = (txid: string, blockHeight?: number): ChainTransaction => ({
  txid,
  hex: '00',
  vin: [],
  vout: [{ scriptPubKey: LIQUID_SCRIPT, valueSat: 99_000 }],
  ...(blockHeight === undefined ? {} : { blockHeight }),
})

beforeEach(() => {
  txs = new Map([[SERVER_TXID, transaction(SERVER_TXID, 890)]])
  tip = 900
  status = 'transaction.server.confirmed'
  paymentStatus = undefined
  claims = []
  refunds = []
  refundFailure = null
  lockupSpend = null
  broadcastFailure = null
  const broadcast = (txid: string) => ({
    broadcast: async () => {
      if (broadcastFailure) throw broadcastFailure
      return txid
    },
    hex: () => '', txid: () => txid,
  })
  const manager = boltzSwapClientManager as any
  manager.config = { network: 'regtest' }
  manager.client = {
    swap: async () => ({ status, paymentStatus }),
    chainTxs: async () => ({ serverLock: { transaction: { id: SERVER_TXID } } }),
    createChainSwap: async (_network: string, request: any) => ({
      id: 'swap-1',
      lockupDetails: { lockupAddress: 'bcrt1qlockup', amount: request.userLockAmount, timeoutBlockHeight: 1000n },
      claimDetails: { lockupAddress: LIQUID_LOCKUP, amount: 99_000n, timeoutBlockHeight: 5000n },
    }),
  }
  manager.sdk = {
    SwapClient: {},
    SwapScript: {
      fromChain: () => ({
        constructClaim: async (_preimage: string, params: Record<string, unknown>) => {
          claims.push(params)
          return broadcast(CLAIM_TXID)
        },
        constructRefund: async (params: Record<string, unknown>) => {
          refunds.push(params)
          refundFailure?.(params)
          return broadcast(REFUND_TXID)
        },
      }),
    },
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        deriveSwapKey: () => ({ publicKey: '02', secretKey: 'ff' }),
        derivePreimage: () => ({ preimage: 'aa'.repeat(32), sha256: 'bb'.repeat(32) }),
      }),
    },
  }
})

async function swapWith(record: Partial<BoltzChainSwapRecord>, config: Partial<BoltzChainSwapConfig> = {}) {
  const store = new BoltzChainSwapStore(new MemoryStorage())
  await store.put({ ...BASE, ...record })
  const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData, ...config }, store)
  return { store, swap }
}

describe('refund paths', () => {
  const funded = { phase: 'refundable' as const, lockupTxid: 'funding' }

  it('authorizes the cooperative refund with the credential of the swap', async () => {
    const { swap } = await swapWith(funded)
    await swap.refund('swap-1')
    expect(refunds).toHaveLength(1)
    expect(refunds[0]).toMatchObject({ swapAuth: 'auth' })
  })

  it('falls back to the script path, and reports the first failure when both fail', async () => {
    const { swap, store } = await swapWith(funded)
    refundFailure = (params) => {
      throw new Error(params.cooperative === false ? 'timeout not reached' : 'maker unavailable')
    }
    await expect(swap.refund('swap-1')).rejects.toThrow(/maker unavailable/)
    expect((await store.get('swap-1'))?.phase).toBe('refundable')
    refundFailure = (params) => {
      if (params.cooperative !== false) throw new Error('maker unavailable')
    }
    await expect(swap.refund('swap-1')).resolves.toMatchObject({ phase: 'refunded', refundTxid: REFUND_TXID })
  })
})

describe('a lockup of the wrong amount', () => {
  it.each(['underpaid', 'overpaid'])('is refundable when the maker calls it %s', async (answer) => {
    const { swap } = await swapWith({ phase: 'lockup_funded', lockupTxid: 'funding' })
    status = 'swap.created'
    paymentStatus = answer
    await expect(swap.sync('swap-1')).resolves.toMatchObject({ phase: 'refundable' })
    expect(await swap.listPending()).toHaveLength(1)
    await expect(swap.refund('swap-1')).resolves.toMatchObject({ phase: 'refunded' })
  })

  it('stays refundable when the host records the funding afterwards', async () => {
    const { swap } = await swapWith({ phase: 'created' })
    status = 'swap.created'
    paymentStatus = 'underpaid'
    await expect(swap.sync('swap-1')).resolves.toMatchObject({ phase: 'refundable' })
    await expect(swap.markLockupFunded('swap-1', 'funding')).resolves.toMatchObject({
      phase: 'refundable',
      lockupTxid: 'funding',
    })
  })

  it('gives way once the maker locks its side, and never reopens a settled swap', () => {
    expect(nextPhase('refundable', 'transaction.server.mempool', 'confirmed')).toBe('server_locking')
    expect(nextPhase('lockup_funded', 'transaction.server.confirmed', 'overpaid')).toBe('server_locked')
    expect(nextPhase('refunded', 'swap.created', 'underpaid')).toBe('refunded')
    expect(nextPhase('lockup_funded', 'swap.created', 'detected')).toBe('lockup_funded')
  })
})

describe('settlement', () => {
  it('keeps a broadcast claim on the work list until it confirms', async () => {
    const { swap } = await swapWith({})
    await swap.claim('swap-1')
    expect(await swap.listPending()).toMatchObject([{ phase: 'claimed', settlementPending: true }])

    // Unknown to the chain: built again, also past the timeout since the secret is out.
    tip = 6000
    await swap.claim('swap-1')
    expect(claims).toHaveLength(2)
    expect(claims[1]).toMatchObject({ allowZeroConf: true, claimSafetyMarginBlocks: 0 })

    txs.set(CLAIM_TXID, transaction(CLAIM_TXID))
    await swap.claim('swap-1')
    expect(claims).toHaveLength(2)
    expect(await swap.listPending()).toHaveLength(1)

    txs.set(CLAIM_TXID, transaction(CLAIM_TXID, 6001))
    await expect(swap.sync('swap-1')).resolves.toMatchObject({ phase: 'claimed' })
    expect(await swap.listPending()).toEqual([])
  })

  it('does the same for a refund', async () => {
    const { swap } = await swapWith({ phase: 'refundable', lockupTxid: 'funding' })
    await swap.refund('swap-1')
    await swap.refund('swap-1')
    expect(refunds).toHaveLength(2)
    txs.set(REFUND_TXID, transaction(REFUND_TXID, 901))
    await swap.refund('swap-1')
    expect(refunds).toHaveLength(2)
    expect(await swap.listPending()).toEqual([])
  })

  it('leaves records settled by older releases alone', async () => {
    const { swap } = await swapWith({ phase: 'claimed', claimTxid: CLAIM_TXID })
    await swap.claim('swap-1')
    expect(claims).toEqual([])
    expect(await swap.listPending()).toEqual([])
  })
})

describe('a refund the maker can still outrun', () => {
  const withLockup = () =>
    txs.set(USER_TXID, { ...transaction(USER_TXID, 850), vout: [{ scriptPubKey: BTC_SCRIPT, valueSat: 100_000 }] })
  const spendWith = (txid: string, witness: string[]) => {
    lockupSpend = txid
    txs.set(txid, { ...transaction(txid), vin: [{ txid: USER_TXID, vout: 0, witness }] })
  }

  it('opens the claim when the maker takes our lockup before the refund confirms', async () => {
    withLockup()
    const { swap } = await swapWith({ phase: 'refundable', lockupTxid: USER_TXID })
    await swap.refund('swap-1')
    await expect(swap.claim('swap-1')).rejects.toMatchObject({ code: 'NOT_CLAIMABLE' })
    spendWith(SPEND_TXID, ['aa'.repeat(32)])
    await expect(swap.sync('swap-1')).resolves.toMatchObject({ phase: 'refunded', userLockupSpent: true })
    tip = 6000
    await expect(swap.claim('swap-1')).resolves.toMatchObject({ phase: 'claimed', claimTxid: CLAIM_TXID })
  })

  it('never takes our own refund for the spend of the maker', async () => {
    withLockup()
    const { swap } = await swapWith({ phase: 'refundable', lockupTxid: USER_TXID })
    await swap.refund('swap-1')
    spendWith(REFUND_TXID, ['aa'.repeat(32)])
    const pending = await swap.sync('swap-1')
    expect(pending).toMatchObject({ phase: 'refunded', settlementPending: true })
    expect(pending.userLockupSpent).toBeUndefined()

    txs.set(REFUND_TXID, transaction(REFUND_TXID, 901))
    const settled = await swap.sync('swap-1')
    expect(settled.phase).toBe('refunded')
    expect(settled.settlementPending).toBeUndefined()
    expect(settled.userLockupSpent).toBeUndefined()
    expect(await swap.listPending()).toEqual([])
  })
})

describe('an interrupted broadcast', () => {
  it('is found again when the claim did go out', async () => {
    const { swap, store } = await swapWith({})
    broadcastFailure = new Error('interrupted')
    await expect(swap.claim('swap-1')).rejects.toThrow(/interrupted/)
    expect(await store.get('swap-1')).toMatchObject({ phase: 'server_locked', claimAttempts: [CLAIM_TXID] })
    txs.set(CLAIM_TXID, transaction(CLAIM_TXID))
    await expect(swap.sync('swap-1')).resolves.toMatchObject({
      phase: 'claimed',
      claimTxid: CLAIM_TXID,
      settlementPending: true,
    })
    await swap.claim('swap-1')
    expect(claims).toHaveLength(1)
  })

  it('keeps the claim guards when the claim is not known to have gone out', async () => {
    const { swap } = await swapWith({})
    broadcastFailure = new Error('interrupted')
    await expect(swap.claim('swap-1')).rejects.toThrow(/interrupted/)
    broadcastFailure = null
    txs.set(SERVER_TXID, transaction(SERVER_TXID))
    await expect(swap.claim('swap-1')).rejects.toMatchObject({ code: 'LOCKUP_UNCONFIRMED' })
    txs.set(SERVER_TXID, transaction(SERVER_TXID, 890))
    await expect(swap.claim('swap-1')).resolves.toMatchObject({ phase: 'claimed' })
    expect(claims[1]).not.toHaveProperty('allowZeroConf')
  })

  it('learns from the chain that the maker used the preimage of such a claim', async () => {
    txs.set(USER_TXID, { ...transaction(USER_TXID, 850), vout: [{ scriptPubKey: BTC_SCRIPT, valueSat: 100_000 }] })
    const { swap } = await swapWith({ lockupTxid: USER_TXID, claimAttempts: [CLAIM_TXID] })
    lockupSpend = SPEND_TXID
    txs.set(SPEND_TXID, { ...transaction(SPEND_TXID), vin: [{ txid: USER_TXID, vout: 0, witness: ['aa'.repeat(32)] }] })
    await expect(swap.sync('swap-1')).resolves.toMatchObject({ userLockupSpent: true })
  })

  it('is found again for a refund', async () => {
    const { swap } = await swapWith({ phase: 'refundable', lockupTxid: 'funding' })
    broadcastFailure = new Error('interrupted')
    await expect(swap.refund('swap-1')).rejects.toThrow(/interrupted/)
    const built = refunds.length
    txs.set(REFUND_TXID, transaction(REFUND_TXID, 901))
    await expect(swap.refund('swap-1')).resolves.toMatchObject({ phase: 'refunded', refundTxid: REFUND_TXID })
    expect(refunds).toHaveLength(built)
  })
})

describe('claim policy', () => {
  it('passes the configured guards on to the SDK and leaves its defaults otherwise', async () => {
    const plain = await swapWith({})
    await plain.swap.claim('swap-1')
    for (const key of ['allowZeroConf', 'minConfirmations', 'claimSafetyMarginBlocks']) {
      expect(claims[0]).not.toHaveProperty(key)
    }
    const configured = await swapWith(
      {},
      { allowZeroConf: true, minLockupConfirmations: 2, claimTimeoutMarginBlocks: { liquid: 20 } },
    )
    await configured.swap.claim('swap-1')
    expect(claims[1]).toMatchObject({ allowZeroConf: true, minConfirmations: 2, claimSafetyMarginBlocks: 20 })
  })
})

describe('records', () => {
  it('keeps the record it has when a new swap comes back under the same id', async () => {
    const { swap, store } = await swapWith({ phase: 'lockup_funded', lockupTxid: 'funding', index: 41 })
    await expect(
      swap.createSwap({
        fromLayer: 'BTC_L1',
        toLayer: 'BTC_LIQUID',
        amountSat: 100_000,
        minReceiveAmountSat: 99_000,
        destinationAddress: 'el1qdestination',
        refundAddress: REFUND_ADDRESS,
      }),
    ).rejects.toMatchObject({ code: 'SWAP_ID_CONFLICT' })
    expect(await store.get('swap-1')).toMatchObject({ index: 41, lockupTxid: 'funding' })
  })

  it('lists a swap funded after it failed as refundable', async () => {
    const { swap, store } = await swapWith({ phase: 'failed' })
    expect(nextPhase('failed', 'swap.expired')).toBe('failed')
    await expect(swap.markLockupFunded('swap-1', 'funding')).resolves.toMatchObject({ phase: 'refundable' })

    await store.put({ ...BASE, phase: 'failed', lockupTxid: 'funding' })
    expect(await swap.listPending()).toHaveLength(1)
    status = 'swap.expired'
    await expect(swap.sync('swap-1')).resolves.toMatchObject({ phase: 'refundable' })
  })

  it('does not undo a claim that lands while a status is being read', async () => {
    const { swap, store } = await swapWith({})
    const manager = boltzSwapClientManager as any
    manager.client.swap = async () => {
      await swap.claim('swap-1')
      return { status: 'transaction.server.confirmed' }
    }
    await expect(swap.sync('swap-1')).resolves.toMatchObject({ phase: 'claimed', claimTxid: CLAIM_TXID })
    expect(await store.get('swap-1')).toMatchObject({ phase: 'claimed', claimTxid: CLAIM_TXID })
  })

  it('hands out one index each to stores sharing a storage', async () => {
    const storage = new MemoryStorage()
    const indices = await Promise.all(
      Array.from({ length: 10 }, () => new BoltzChainSwapStore(storage).nextIndex()),
    )
    expect(new Set(indices).size).toBe(10)
  })
})

describe('chain data responses', () => {
  it('stops reading a response past the size limit', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new Uint8Array(4 * 1024 * 1024).fill(48)),
      cancel,
    })
    const provider = new EsploraChainDataProvider({
      bitcoinUrl: 'https://esplora.test/api',
      fetch: (async () => new Response(body)) as typeof fetch,
    })
    await expect(provider.tipHeight('bitcoin')).rejects.toThrow(/too large/)
    expect(cancel).toHaveBeenCalled()

    const small = new EsploraChainDataProvider({
      bitcoinUrl: 'https://esplora.test/api',
      fetch: (async () => new Response('123')) as typeof fetch,
    })
    await expect(small.tipHeight('bitcoin')).resolves.toBe(123)
  })
})
