import { describe, it, expect, beforeEach } from 'vitest'
import { BoltzChainSwap, nextPhase } from '../src/swap/BoltzChainSwap'
import { BoltzChainSwapStore, encode, decode } from '../src/swap/boltz-swap-store'
import { boltzSwapClientManager } from '../src/lib/boltz-swap-client-manager'
import type { IStorageProvider, IChainDataProvider } from '../src/ports'

/**
 * BTC <-> L-BTC chain swaps. The invariants under test decide whether a funded swap
 * stays recoverable: exact bigint round-tripping of the create response (re-parsed
 * into a swap script), monotonic index allocation (a reused index is rejected as a
 * duplicate), and a phase machine that never walks a settled swap backwards.
 */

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

const KEY = { publicKey: '02'.padEnd(66, 'a'), secretKey: 'ff'.padEnd(64, '0') }
const PREIMAGE = { preimage: 'aa'.repeat(32), sha256: 'bb'.repeat(32), hash160: 'cc'.repeat(20) }
const BTC_REGTEST_ADDRESS = 'bcrt1pzflae0sdljvlsacfdce8aum8dtgd2f5fvpjujze8wa6azh45z8wsg0ulw9'
const BTC_MAINNET_ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
const LIQUID_REGTEST_ADDRESS = 'ert1q25jaaa5xx0m596uz3gltyaqea2vptae4zgjav0'

/** Pair card in the maker's shape: camelCase, 64-bit fields as bigint. */
const PAIR = {
  BTC: {
    'L-BTC': {
      hash: 'pair-hash',
      rate: 1,
      limits: { minimal: 10_000n, maximal: 10_000_000n, maximalZeroConf: 0n },
      fees: { percentage: 0.5, minerFees: { server: 200n, user: { claim: 100n, lockup: 150n } } },
    },
  },
}

function installFakeSdk(overrides: Record<string, any> = {}) {
  const client = {
    chainPairs: async () => PAIR,
    createChainSwap: async (_network: string, req: any) => ({
      id: 'swap-1',
      lockupDetails: { lockupAddress: 'bcrt1qlockup', amount: BigInt(req.userLockAmount), timeoutBlockHeight: 1000n },
      claimDetails: { lockupAddress: 'el1qclaim', amount: 99_000n, timeoutBlockHeight: 5000n },
    }),
    swap: async () => ({ status: 'swap.created' }),
    chainTxs: async () => ({}),
    height: async () => ({ BTC: 800n, 'L-BTC': 900n }),
    ...overrides,
  }
  const manager = boltzSwapClientManager as any
  manager.client = client
  manager.config = { network: 'regtest' }
  manager.sdk = {
    init: async () => undefined,
    BoltzClient: {},
    SwapScript: { fromChain: () => ({}) },
    SwapMasterKey: {
      fromWalletMnemonic: () => ({
        masterXpub: () => 'xpub-master',
        deriveSwapKey: () => KEY,
        derivePreimage: () => PREIMAGE,
      }),
    },
  }
  return client
}

const creationChainData: IChainDataProvider = {
  tipHeight: async () => 900,
  getTransaction: async () => null,
  getOutspend: async () => ({ spent: false }),
}

function makeSwap() {
  const store = new BoltzChainSwapStore(new MemoryStorage())
  return new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
}

beforeEach(() => {
  installFakeSdk()
})

describe('bigint round-trip', () => {
  it('restores bigints exactly, not as numbers or strings', () => {
    const value = { amount: 9_007_199_254_740_993n, nested: { fee: 1n }, name: 'x' }
    const back = decode(encode(value)) as typeof value
    expect(back.amount).toBe(9_007_199_254_740_993n)
    expect(typeof back.nested.fee).toBe('bigint')
    expect(back.name).toBe('x')
  })

  it('leaves digit-only strings as strings', () => {
    const back = decode(encode({ txid: '12345' })) as { txid: string }
    expect(back.txid).toBe('12345')
  })
})

describe('index allocation', () => {
  it('never hands out the same index twice under concurrency', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const indices = await Promise.all(Array.from({ length: 20 }, () => store.nextIndex()))
    expect(new Set(indices).size).toBe(20)
    expect([...indices].sort((a, b) => a - b)).toEqual([...Array(20).keys()])
  })

  it('persists across store instances', async () => {
    const storage = new MemoryStorage()
    expect(await new BoltzChainSwapStore(storage).nextIndex()).toBe(0)
    expect(await new BoltzChainSwapStore(storage).nextIndex()).toBe(1)
  })

  it('refuses a corrupt persisted index rather than reusing 0', async () => {
    const storage = new MemoryStorage()
    await storage.set('boltz:chain:index', 'not-a-number')
    await expect(new BoltzChainSwapStore(storage).nextIndex()).rejects.toThrow(/Corrupt/)
  })
})

describe('getQuote', () => {
  const REQ = {
    fromAsset: 'BTC',
    toAsset: 'L-BTC',
    fromLayer: 'BTC_L1' as const,
    toLayer: 'BTC_LIQUID' as const,
    fromAmount: 100_000,
  }

  it('prices a pair using the maker fee card', async () => {
    const q = await makeSwap().getQuote(REQ)
    // 0.5% of 100_000 = 500, plus 100 + 150 + 200 miner fees.
    expect(q.fee.amount).toBe(950)
    expect(q.toAmount).toBe(99_050)
    expect(q.provider).toBe('kaleidoswap-boltz')
  })

  it('marks the quote as non-binding with expiresAt 0', async () => {
    expect((await makeSwap().getQuote(REQ)).expiresAt).toBe(0)
  })

  it('rejects layers this venue does not serve', async () => {
    await expect(
      makeSwap().getQuote({ ...REQ, fromLayer: 'RGB_LN' as any })
    ).rejects.toThrow(/BTC_L1 and BTC_LIQUID/)
  })

  it('rejects a same-chain swap', async () => {
    await expect(
      makeSwap().getQuote({ ...REQ, toLayer: 'BTC_L1' as any })
    ).rejects.toThrow(/two different chains/)
  })

  it('rejects an amount outside the pair limits', async () => {
    await expect(makeSwap().getQuote({ ...REQ, fromAmount: 500 })).rejects.toThrow(/pair limits/)
  })

  it('rejects non-integral and unsafe quote amounts before calling the maker', async () => {
    for (const fromAmount of [Number.NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(makeSwap().getQuote({ ...REQ, fromAmount })).rejects.toThrow(
        /positive safe integer/
      )
    }
  })

  it('rejects an amount the fees would consume entirely', async () => {
    installFakeSdk({
      chainPairs: async () => ({
        BTC: {
          'L-BTC': {
            ...PAIR.BTC['L-BTC'],
            fees: {
              percentage: 0.5,
              minerFees: { server: 200_000n, user: { claim: 100n, lockup: 150n } },
            },
          },
        },
      }),
    })
    await expect(makeSwap().getQuote(REQ)).rejects.toThrow(/exceed the swap amount/)
  })

  it('fails closed on a renamed money field instead of returning NaN', async () => {
    installFakeSdk({
      chainPairs: async () => ({
        BTC: {
          'L-BTC': {
            ...PAIR.BTC['L-BTC'],
            fees: { percentage: 0.5, minerFees: { server: 200n, user: { claimFee: 100n } } },
          },
        },
      }),
    })
    await expect(makeSwap().getQuote(REQ)).rejects.toThrow(/not a finite number/)
  })
})

describe('createSwap', () => {
  const PARAMS = {
    fromLayer: 'BTC_L1' as const,
    toLayer: 'BTC_LIQUID' as const,
    amountSat: 100_000,
    minReceiveAmountSat: 99_000,
    destinationAddress: 'el1qdestination',
    refundAddress: BTC_REGTEST_ADDRESS,
  }

  it.each([undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid minimum receive amount %s', async (minReceiveAmountSat) => {
      await expect(makeSwap().createSwap({ ...PARAMS, minReceiveAmountSat } as any))
        .rejects.toThrow(/minimum receive amount/)
    },
  )

  it('rejects an amount below the approved minimum without storing a funding record', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
    await expect(swap.createSwap({ ...PARAMS, minReceiveAmountSat: 99_001 }))
      .rejects.toThrow(/below the minimum/)
    expect(await store.get('swap-1')).toBeNull()
    await expect(swap.createSwap({ ...PARAMS, minReceiveAmountSat: 98_999 }))
      .resolves.toMatchObject({ serverLockAmount: 99_000 })
  })

  it('requires trusted chain data even when unverified claims are enabled', async () => {
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', allowUnverifiedClaims: true },
      new BoltzChainSwapStore(new MemoryStorage()))
    await expect(swap.createSwap(PARAMS)).rejects.toThrow(/trusted destination chain data/)
  })

  it.each([4990, 5000, 5001, NaN, -1, Infinity, 1.5])(
    'does not return a funding record for an unusable destination tip %s', async (tip) => {
      const store = new BoltzChainSwapStore(new MemoryStorage())
      const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic',
        chainData: { ...creationChainData, tipHeight: async () => tip } }, store)
      await expect(swap.createSwap(PARAMS)).rejects.toThrow(/tip|headroom/)
      expect(await store.get('swap-1')).toBeNull()
    },
  )

  const withRefundTimeout = (timeoutBlockHeight: unknown) => ({
    createChainSwap: async (_network: string, req: any) => ({
      id: 'swap-1',
      lockupDetails: { lockupAddress: 'bcrt1qlockup', amount: BigInt(req.userLockAmount), timeoutBlockHeight },
      claimDetails: { lockupAddress: 'el1qclaim', amount: 99_000n, timeoutBlockHeight: 5000n },
    }),
  })

  it.each([undefined, 900n, 899n])(
    'does not return a funding record for a refund timeout of %s at tip 900', async (timeout) => {
      installFakeSdk(withRefundTimeout(timeout))
      const store = new BoltzChainSwapStore(new MemoryStorage())
      const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
      await expect(swap.createSwap(PARAMS)).rejects.toThrow(/refund timeout|timeoutBlockHeight/i)
      expect(await store.get('swap-1')).toBeNull()
    },
  )

  it('bounds the refund timeout to fourteen days on mainnet only', async () => {
    const far = 900n + 2017n
    installFakeSdk(withRefundTimeout(far))
    await expect(makeSwap().createSwap(PARAMS)).resolves.toBeDefined()

    const mainnet = { ...PARAMS, refundAddress: BTC_MAINNET_ADDRESS }
    installFakeSdk(withRefundTimeout(far))
    ;(boltzSwapClientManager as any).config = { network: 'mainnet' }
    await expect(makeSwap().createSwap(mainnet)).rejects.toThrow(/refund timeout/i)

    installFakeSdk(withRefundTimeout(900n + 2016n))
    ;(boltzSwapClientManager as any).config = { network: 'mainnet' }
    await expect(makeSwap().createSwap(mainnet)).resolves.toBeDefined()
  })

  it('persists the record before returning it', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
    const record = await swap.createSwap(PARAMS)
    expect(record.phase).toBe('created')
    expect(await store.get('swap-1')).toMatchObject({
      swapId: 'swap-1',
      index: 0,
      destinationAddress: PARAMS.destinationAddress,
      refundAddress: BTC_REGTEST_ADDRESS,
    })
  })

  it.each([
    ['destination-chain address', LIQUID_REGTEST_ADDRESS],
    ['different-network address', BTC_MAINNET_ADDRESS],
    ['invalid address', 'bcrt1qnot-valid'],
  ])('rejects a %s as the source-chain refund address', async (_label, refundAddress) => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
    await expect(swap.createSwap({ ...PARAMS, refundAddress }))
      .rejects.toMatchObject({ code: 'INVALID_ADDRESS' })
    expect(await store.get('swap-1')).toBeNull()
  })

  it('requires a source-chain refund address', async () => {
    const { refundAddress: _omitted, ...withoutRefund } = PARAMS
    await expect(makeSwap().createSwap(withoutRefund as any))
      .rejects.toMatchObject({ code: 'NO_ADDRESS' })
  })

  it('accepts a validated Liquid refund address for the reverse swap direction', async () => {
    const record = await makeSwap().createSwap({
      ...PARAMS,
      fromLayer: 'BTC_LIQUID',
      toLayer: 'BTC_L1',
      refundAddress: LIQUID_REGTEST_ADDRESS,
    })
    expect(record).toMatchObject({
      from: 'L-BTC',
      to: 'BTC',
      refundAddress: LIQUID_REGTEST_ADDRESS,
    })
  })

  it('rejects a maker response that changes the requested funding amount', async () => {
    installFakeSdk({
      createChainSwap: async () => ({
        id: 'swap-1',
        lockupDetails: { lockupAddress: 'bcrt1qlockup', amount: 100_500n, timeoutBlockHeight: 1000n },
        claimDetails: { lockupAddress: 'el1qclaim', amount: 99_000n, timeoutBlockHeight: 5000n },
      }),
    })
    await expect(makeSwap().createSwap(PARAMS)).rejects.toThrow(/funding amount .* requested/i)
  })

  it('rejects fractional money fields returned by the maker', async () => {
    installFakeSdk({
      createChainSwap: async () => ({
        id: 'swap-1',
        lockupDetails: { lockupAddress: 'bcrt1qlockup', amount: 100_000, timeoutBlockHeight: 1000 },
        claimDetails: { lockupAddress: 'el1qclaim', amount: 98_999.5, timeoutBlockHeight: 5000 },
      }),
    })
    await expect(makeSwap().createSwap(PARAMS)).rejects.toThrow(/whole satoshis/i)
  })

  it('sends the sha256 preimage hash and one key for both sides', async () => {
    let sent: any = null
    installFakeSdk({
      createChainSwap: async (_n: string, req: any) => {
        sent = req
        return {
          id: 'swap-1',
          lockupDetails: { lockupAddress: 'a', amount: BigInt(PARAMS.amountSat), timeoutBlockHeight: 1000n },
          claimDetails: { lockupAddress: 'b', amount: 99_000n, timeoutBlockHeight: 5000n },
        }
      },
    })
    await makeSwap().createSwap(PARAMS)
    expect(sent.preimageHash).toBe(PREIMAGE.sha256)
    expect(sent.claimPublicKey).toBe(KEY.publicKey)
    expect(sent.refundPublicKey).toBe(KEY.publicKey)
    expect(sent.from).toBe('BTC')
    expect(sent.to).toBe('L-BTC')
  })

  it('rejects a response missing the swap id rather than storing a headless record', async () => {
    installFakeSdk({
      createChainSwap: async () => ({
        lockupDetails: { lockupAddress: 'a', amount: 1n, timeoutBlockHeight: 1000n },
        claimDetails: { lockupAddress: 'b', amount: 1n },
      }),
    })
    await expect(makeSwap().createSwap(PARAMS)).rejects.toThrow(/missing 'id'/)
  })

  it('rejects a non-integer amount', async () => {
    await expect(makeSwap().createSwap({ ...PARAMS, amountSat: 1.5 })).rejects.toThrow(
      /positive integer/
    )
  })
})

describe('phase machine', () => {
  it('advances an unfunded swap only once the lockup is seen', () => {
    expect(nextPhase('created', 'transaction.mempool')).toBe('lockup_funded')
    expect(nextPhase('created', 'swap.created')).toBe('created')
  })

  it('holds an unconfirmed server lockup short of claimable', () => {
    expect(nextPhase('lockup_funded', 'transaction.server.mempool')).toBe('server_locking')
  })

  it('opens the claim only once the server lockup confirms', () => {
    expect(nextPhase('server_locking', 'transaction.server.confirmed')).toBe('server_locked')
    expect(nextPhase('lockup_funded', 'transaction.server.confirmed')).toBe('server_locked')
  })

  it('does not walk a confirmed server lockup back to unconfirmed', () => {
    expect(nextPhase('server_locked', 'transaction.server.mempool')).toBe('server_locked')
  })

  it('owes a refund when a funded swap fails, but not an unfunded one', () => {
    expect(nextPhase('lockup_funded', 'swap.expired')).toBe('refundable')
    expect(nextPhase('server_locked', 'transaction.failed')).toBe('refundable')
    expect(nextPhase('created', 'swap.expired')).toBe('failed')
  })

  it('never walks a settled swap backwards', () => {
    expect(nextPhase('claimed', 'swap.expired')).toBe('claimed')
    expect(nextPhase('claimed', 'transaction.server.mempool')).toBe('claimed')
    expect(nextPhase('refunded', 'transaction.failed')).toBe('refunded')
  })

  it('does not read the server claiming our lockup as our claim completing', () => {
    expect(nextPhase('server_locked', 'transaction.claimed')).toBe('server_locked')
  })

  it('holds the phase on a status it does not model', () => {
    expect(nextPhase('server_locked', 'transaction.zeroconf.rejected')).toBe('server_locked')
    expect(nextPhase('lockup_funded', undefined)).toBe('lockup_funded')
  })
})

describe('refund guard', () => {
  it('refuses to refund a swap with no recorded lockup', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
    await swap.createSwap({
      fromLayer: 'BTC_L1',
      toLayer: 'BTC_LIQUID',
      amountSat: 100_000,
      minReceiveAmountSat: 99_000,
      destinationAddress: 'el1qdestination',
      refundAddress: BTC_REGTEST_ADDRESS,
    })
    await expect(swap.refund('swap-1')).rejects.toThrow(/nothing to refund/)
  })

  it('rejects an unknown swap id', async () => {
    await expect(makeSwap().claim('nope')).rejects.toThrow(/Unknown chain swap/)
  })
})

describe('broadcast result integrity', () => {
  const BASE = {
    swapId: 'swap-1',
    index: 0,
    from: 'BTC' as const,
    to: 'L-BTC' as const,
    userLockAmount: 100_000,
    serverLockAmount: 99_000,
    claimTimeoutBlockHeight: 5000,
    lockupAddress: 'bcrt1qlockup',
    destinationAddress: 'el1qdestination',
    refundAddress: BTC_REGTEST_ADDRESS,
    lockupTxid: 'funding-txid',
    createdAt: 1,
    updatedAt: 1,
    response: encode({ lockupDetails: {}, claimDetails: {} }),
  }

  function installContentlessBroadcast() {
    const manager = boltzSwapClientManager as any
    manager.sdk.SwapScript.fromChain = () => ({
      constructClaim: async () => ({ broadcast: async () => '', hex: () => '', txid: () => '' }),
      constructRefund: async () => ({ broadcast: async () => '', hex: () => '', txid: () => '' }),
    })
  }

  it('does not report a claim when broadcast returns no transaction id', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    await store.put({ ...BASE, phase: 'server_locked' })
    // Under test is the broadcast result, not the chain guards: take the maker's word.
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', allowUnverifiedClaims: true }, store)
    installContentlessBroadcast()

    await expect(swap.claim('swap-1')).rejects.toThrow(/claim transaction id/)
    const record = await store.get('swap-1')
    expect(record).toMatchObject({ phase: 'server_locked' })
    expect(record).not.toHaveProperty('claimTxid')
  })

  it('does not report a refund when broadcast returns no transaction id', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    await store.put({ ...BASE, phase: 'refundable' })
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic' }, store)
    installContentlessBroadcast()

    await expect(swap.refund('swap-1')).rejects.toThrow(/refund transaction id/)
    const record = await store.get('swap-1')
    expect(record).toMatchObject({ phase: 'refundable' })
    expect(record).not.toHaveProperty('refundTxid')
  })

  it('refuses a legacy record without a refund address before constructing a transaction', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const { refundAddress: _omitted, ...legacy } = BASE
    await store.put({ ...legacy, phase: 'refundable' })
    let constructed = false
    const manager = boltzSwapClientManager as any
    manager.sdk.SwapScript.fromChain = () => {
      constructed = true
      return {}
    }

    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic' }, store)
    await expect(swap.refund('swap-1')).rejects.toMatchObject({ code: 'NO_ADDRESS' })
    expect(constructed).toBe(false)
    installContentlessBroadcast()
    await expect(swap.refund('swap-1', BTC_REGTEST_ADDRESS)).rejects.toThrow(/refund transaction id/)
    expect(await store.get('swap-1')).toMatchObject({ refundAddress: BTC_REGTEST_ADDRESS })
  })
})

describe('claim guards', () => {
  // Security review 2026-10-28, finding 12: the maker's status and `height()` are
  // hints; the guards read the trusted chain-data provider. The finding-specific
  // regressions live in boltz-chain-swap-confirmation.test.ts.
  const LIQUID_LOCKUP =
    'el1pqgft7r4ytdenml0gaj67393sd3qkt3nxex0ut5dt3plhzwf6jaww5wpq7p3x4f75f5gch3gktgxxwu2rxm394tsw8dchxedsc6r53w75cj24fq2u2ls5'
  const LIQUID_SCRIPT = '51203820f0626aa7d44d118bc5165a0c67714336e25aae0e3b717365b0c68748bbd4'
  const BTC_LOCKUP = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'
  const BTC_SCRIPT = '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
  const SERVER_TXID = '11'.repeat(32)

  const BASE = {
    index: 0,
    from: 'BTC' as const,
    to: 'L-BTC' as const,
    userLockAmount: 100_000,
    serverLockAmount: 99_000,
    claimTimeoutBlockHeight: 5000,
    lockupAddress: BTC_LOCKUP,
    destinationAddress: 'el1qdestination',
    createdAt: 1,
    updatedAt: 1,
    response: encode({
      lockupDetails: { lockupAddress: BTC_LOCKUP, amount: 100_000n, timeoutBlockHeight: 1000n },
      claimDetails: { lockupAddress: LIQUID_LOCKUP, amount: 99_000n, timeoutBlockHeight: 5000n },
    }),
  }

  /** Trusted chain: the maker lockup sits at `blockHeight` on `chain`, tips as given. */
  function chainWith(opts: { chain: 'bitcoin' | 'liquid'; blockHeight?: number; tips: Record<string, number> }) {
    const script = opts.chain === 'liquid' ? LIQUID_SCRIPT : BTC_SCRIPT
    const tx = {
      txid: SERVER_TXID,
      hex: '00',
      vin: [],
      vout: [{ scriptPubKey: script, valueSat: 99_000 }],
      ...(opts.blockHeight === undefined ? {} : { blockHeight: opts.blockHeight }),
    }
    return {
      tipHeight: async (chain: string) => opts.tips[chain],
      getTransaction: async (chain: string, txid: string) =>
        chain === opts.chain && txid === SERVER_TXID ? tx : null,
      getOutspend: async () => ({ spent: false }),
    }
  }

  async function swapWith(
    record: Partial<typeof BASE> & { phase: any; userLockupSpent?: boolean },
    chainData?: ReturnType<typeof chainWith>
  ) {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    await store.put({ ...BASE, swapId: 'swap-1', ...record } as any)
    return new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData }, store)
  }

  beforeEach(() => {
    installFakeSdk({ chainTxs: async () => ({ serverLock: { transaction: { id: SERVER_TXID } } }) })
  })

  it('refuses to claim against an unconfirmed maker lockup', async () => {
    const swap = await swapWith(
      { phase: 'server_locked' },
      chainWith({ chain: 'liquid', tips: { bitcoin: 800, liquid: 900 } })
    )
    await expect(swap.claim('swap-1')).rejects.toThrow(/0 confirmation\(s\) on liquid, needs 1/)
  })

  it('refuses to claim before the maker has locked at all', async () => {
    const swap = await swapWith({ phase: 'lockup_funded' })
    await expect(swap.claim('swap-1')).rejects.toThrow(/not claimable in phase/)
  })

  it('refuses to claim inside the timeout margin', async () => {
    const swap = await swapWith(
      { phase: 'server_locked' },
      chainWith({ chain: 'liquid', blockHeight: 4000, tips: { bitcoin: 800, liquid: 4995 } })
    )
    await expect(swap.claim('swap-1')).rejects.toThrow(/Claim window .* has closed/)
  })

  it('uses the destination chain tip, not the source chain tip', async () => {
    // Liquid tip is inside the margin; a Bitcoin-tip comparison would pass.
    const swap = await swapWith(
      { phase: 'server_locked' },
      chainWith({ chain: 'liquid', blockHeight: 4000, tips: { bitcoin: 100, liquid: 4999 } })
    )
    await expect(swap.claim('swap-1')).rejects.toThrow(/Claim window/)
  })

  it('applies the Bitcoin margin when claiming on Bitcoin', async () => {
    // tip 4997 vs timeout 5000: inside Liquid's 10-block margin, outside Bitcoin's 2.
    const swap = await swapWith(
      {
        phase: 'server_locked',
        from: 'L-BTC',
        to: 'BTC',
        lockupAddress: LIQUID_LOCKUP,
        response: encode({
          lockupDetails: { lockupAddress: LIQUID_LOCKUP, amount: 100_000n, timeoutBlockHeight: 6000n },
          claimDetails: { lockupAddress: BTC_LOCKUP, amount: 99_000n, timeoutBlockHeight: 5000n },
        }),
      } as any,
      chainWith({ chain: 'bitcoin', blockHeight: 4000, tips: { bitcoin: 4997, liquid: 100 } })
    )
    const manager = boltzSwapClientManager as any
    manager.sdk.SwapScript.fromChain = () => ({
      constructClaim: async () => ({ broadcast: async () => 'claim-txid', hex: () => '', txid: () => '' }),
    })
    await expect(swap.claim('swap-1')).resolves.toMatchObject({ phase: 'claimed' })
  })

  it('bypasses both guards once the maker has spent our lockup', async () => {
    const swap = await swapWith(
      { phase: 'server_locking', userLockupSpent: true },
      chainWith({ chain: 'liquid', tips: { bitcoin: 800, liquid: 4999 } })
    )
    const manager = boltzSwapClientManager as any
    manager.sdk.SwapScript.fromChain = () => ({
      constructClaim: async () => ({ broadcast: async () => 'claim-txid', hex: () => '', txid: () => '' }),
    })
    await expect(swap.claim('swap-1')).resolves.toMatchObject({ phase: 'claimed' })
  })
})

describe('sync', () => {
  it('does not take transaction.claimed as proof that the maker spent our lockup', async () => {
    installFakeSdk({ swap: async () => ({ status: 'transaction.claimed' }) })
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
    await swap.createSwap({
      fromLayer: 'BTC_L1',
      toLayer: 'BTC_LIQUID',
      amountSat: 100_000,
      minReceiveAmountSat: 99_000,
      destinationAddress: 'el1qdestination',
      refundAddress: BTC_REGTEST_ADDRESS,
    })
    const updated = await swap.sync('swap-1')
    expect(updated.status).toBe('transaction.claimed')
    expect(updated.userLockupSpent).toBeFalsy()
  })

  it('keeps the flag set once the preimage is out', async () => {
    installFakeSdk({ swap: async () => ({ status: 'swap.created' }) })
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
    const created = await swap.createSwap({
      fromLayer: 'BTC_L1',
      toLayer: 'BTC_LIQUID',
      amountSat: 100_000,
      minReceiveAmountSat: 99_000,
      destinationAddress: 'el1qdestination',
      refundAddress: BTC_REGTEST_ADDRESS,
    })
    await store.put({ ...created, userLockupSpent: true })
    expect((await swap.sync('swap-1')).userLockupSpent).toBe(true)
  })

  it('captures the claim timeout height from the create response', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic', chainData: creationChainData }, store)
    const record = await swap.createSwap({
      fromLayer: 'BTC_L1',
      toLayer: 'BTC_LIQUID',
      amountSat: 100_000,
      minReceiveAmountSat: 99_000,
      destinationAddress: 'el1qdestination',
      refundAddress: BTC_REGTEST_ADDRESS,
    })
    expect(record.claimTimeoutBlockHeight).toBe(5000)
  })
})

describe('listPending', () => {
  it('lists only swaps that still owe an action', async () => {
    const store = new BoltzChainSwapStore(new MemoryStorage())
    const swap = new BoltzChainSwap({ mnemonic: 'test mnemonic' }, store)
    const base = {
      index: 0,
      from: 'BTC' as const,
      to: 'L-BTC' as const,
      userLockAmount: 1,
      serverLockAmount: 1,
      lockupAddress: 'a',
      destinationAddress: 'b',
      createdAt: 1,
      updatedAt: 1,
      response: '{}',
    }
    await store.put({ ...base, swapId: 'a', phase: 'lockup_funded' })
    await store.put({ ...base, swapId: 'b', phase: 'refundable' })
    await store.put({ ...base, swapId: 'c', phase: 'claimed' })
    await store.put({ ...base, swapId: 'd', phase: 'failed' })
    const pending = await swap.listPending()
    expect(pending.map((r) => r.swapId).sort()).toEqual(['a', 'b'])
  })
})
