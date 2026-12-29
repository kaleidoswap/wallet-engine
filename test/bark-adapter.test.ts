import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { BarkAdapter } from '../src/adapters/BarkAdapter'
import { barkClientManager, setBarkModuleLoader } from '../src/lib/bark-client-manager'
import { bolt11Fixture, TEST_PAYMENT_HASH, TEST_PREIMAGE } from './fixtures/bolt11'
import type { BarkConfig } from '../src/types/bark'

/**
 * The bark bindings are a 7.4 MB wasm blob with an IndexedDB + `instanceof
 * Window` runtime; these tests drive the adapter against a fake module so the
 * mapping (and the traps the real bindings impose) stay pinned without it.
 */

const BALANCE = {
  spendableSats: 100_000,
  pendingInRoundSats: 25_000,
  pendingExitSats: 0,
  pendingLightningSendSats: 0,
  claimableLightningReceiveSats: 0,
  pendingBoardSats: 5_000,
}

// A fresh signet invoice at the current timestamp, so expiry validation
// does not reject it during the test run.
const INVOICE = bolt11Fixture({ hrp: 'lntbs10u', timestamp: Math.floor(Date.now() / 1000) })
const PAYMENT_HASH = TEST_PAYMENT_HASH

// Real addresses: the first from a bark wallet on ark.signet.2nd.dev, the
// second minted by @arkade-os/sdk. Same `tark1` HRP, different payloads.
const BARK_ADDRESS =
  'tark1pem36wcfzqqpc0zgce9q3jqgnt3t7w54dz6gtzddt9awugjx25uduq7fnzvvvzvezqyp82sv47phqky46zwd44dfzy3m9uvqztvza9ljmnd583e7wztchvwqpjpewg'
const ARKADE_ADDRESS =
  'tark1qqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0jqscqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0jq5f04nj'

function fakeWallet(overrides: Record<string, unknown> = {}) {
  return {
    free: vi.fn(),
    sync: vi.fn().mockResolvedValue(0),
    maintenance: vi.fn().mockResolvedValue(undefined),
    progressPendingRounds: vi.fn().mockResolvedValue(undefined),
    balance: vi.fn().mockResolvedValue(BALANCE),
    properties: vi.fn().mockResolvedValue({ network: 'Signet', fingerprint: '6cdd67f0' }),
    arkInfo: vi.fn().mockResolvedValue({
      serverPubkey: '03244a5a',
      roundIntervalSecs: 300,
      vtxoLifetime: 144,
      minBoardAmountSats: 10_000,
      requiredBoardConfirmations: 1,
    }),
    newAddress: vi.fn().mockResolvedValue('tark1pem36wcfzqqp'),
    boardFundingAddress: vi
      .fn()
      .mockResolvedValue({ address: 'tb1pboard', expiryHeight: 323_206, keypairIndex: 5 }),
    boardAmount: vi.fn().mockResolvedValue({ id: 1 }),
    boardAll: vi.fn().mockResolvedValue({ id: 2 }),
    pendingBoards: vi.fn().mockResolvedValue([]),
    history: vi.fn().mockResolvedValue([]),
    bolt11Invoice: vi
      .fn()
      .mockResolvedValue({ invoice: INVOICE, paymentHash: PAYMENT_HASH, amountSats: 1000 }),
    payLightningInvoice: vi
      .fn()
      .mockResolvedValue({ type: 'paid', payment_hash: PAYMENT_HASH, preimage: TEST_PREIMAGE }),
    sendArkoorPayment: vi.fn().mockResolvedValue(undefined),
    sendOnchain: vi.fn().mockResolvedValue('txid-1'),
    broadcastTx: vi.fn().mockResolvedValue('txid-2'),
    getVtxosToRefresh: vi.fn().mockResolvedValue([]),
    pendingRoundStates: vi.fn().mockResolvedValue([]),
    listClaimableExits: vi.fn().mockResolvedValue([]),
    getNextRequiredRefreshBlockheight: vi.fn().mockResolvedValue(323_141),
    refreshVtxosDelegated: vi.fn().mockResolvedValue({ id: 2, state: 'delegated-pending' }),
    lightningSendState: vi.fn(),
    lightningReceiveState: vi.fn(),
    ...overrides,
  }
}

let wallet: ReturnType<typeof fakeWallet>
let open: ReturnType<typeof vi.fn>

const CONFIG: BarkConfig = {
  protocol: 'BARK',
  mnemonic: 'web east vintage debate frequent rapid sweet embrace mask curve pistol ivory',
  arkServerUrl: 'https://ark.signet.2nd.dev',
  esploraUrl: 'https://esplora.signet.2nd.dev',
  network: 'signet',
  dbName: 'bark-test',
}

beforeEach(() => {
  wallet = fakeWallet()
  open = vi.fn().mockResolvedValue(wallet)
  // bark's own validator, standing in for the wasm: it takes this Ark's
  // 75-byte payload and rejects Arkade's 65-byte one.
  setBarkModuleLoader(
    async () =>
      ({
        Wallet: { open },
        validateArkAddress: (address: string) => address === BARK_ADDRESS,
      }) as never,
  )
  // The real bindings need all three; assertBarkRuntime fails loudly without them.
  ;(globalThis as Record<string, unknown>).indexedDB ??= {}
  ;(globalThis as Record<string, unknown>).Window ??= globalThis.constructor
})

afterEach(async () => {
  await barkClientManager.dispose()
  vi.restoreAllMocks()
})

describe('BarkAdapter.connect', () => {
  it('opens with the daemon off and an explicit database name', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    expect(adapter.isConnected()).toBe(true)
    const [network, mnemonic, config, onchain, args] = open.mock.calls[0]
    expect(network).toBe('Signet')
    expect(mnemonic).toBe(CONFIG.mnemonic)
    expect(config.serverAddress).toBe(CONFIG.arkServerUrl)
    expect(onchain).toBeNull()
    // A long-lived daemon cannot survive a service worker; the host ticks.
    expect(args.runDaemon).toBe(false)
    // Wallet.open does NOT check the mnemonic against the stored database.
    expect(args.indexedDbName).toBe('bark-test')
  })

  it('maps mainnet onto the bindings string-literal network', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect({ ...CONFIG, network: 'mainnet' } as never)
    expect(open.mock.calls[0][0]).toBe('Bitcoin')
  })

  it('refuses a config with no seed or server', async () => {
    const adapter = new BarkAdapter()
    await expect(adapter.connect({ ...CONFIG, mnemonic: '' } as never)).rejects.toThrow(
      /recovery secret/i,
    )
    await expect(adapter.connect({ ...CONFIG, arkServerUrl: '' } as never)).rejects.toThrow(
      /arkServerUrl/i,
    )
  })

  it('names the missing Window alias instead of failing inside the wasm', async () => {
    const saved = (globalThis as Record<string, unknown>).Window
    delete (globalThis as Record<string, unknown>).Window
    try {
      const adapter = new BarkAdapter()
      await expect(adapter.connect(CONFIG as never)).rejects.toThrow(/instanceof Window/)
    } finally {
      ;(globalThis as Record<string, unknown>).Window = saved
    }
  })
})

describe('BarkAdapter balances', () => {
  it('reports a VTXO waiting on a round as pending, not spendable', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    const [btc] = await adapter.listAssets()
    expect(btc.id).toBe('BTC')
    expect(btc.layer).toBe('BTC_BARK')
    expect(btc.balance.available).toBe(100_000)
    expect(btc.balance.total).toBe(130_000)
    expect(btc.balance.pending).toBe(30_000)
    expect(btc.capabilities.supportsLightning).toBe(true)
    expect(btc.capabilities.canSwap).toBe(false)
  })
})

describe('BarkAdapter payments', () => {
  it('rejects an unenforceable fee cap before calling either payment API', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG)
    await expect(adapter.sendPayment({ invoice: INVOICE, maxFeeSats: 1 })).rejects.toThrow(/fee cap/)
    expect(wallet.payLightningInvoice).not.toHaveBeenCalled()
    expect(wallet.sendArkoorPayment).not.toHaveBeenCalled()
  })

  it('reads the paid variant`s snake_case payment_hash', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    const result = await adapter.sendPayment({ invoice: INVOICE })
    expect(result.paymentHash).toBe(PAYMENT_HASH)
    expect(result.status).toBe('confirmed')
    expect(wallet.payLightningInvoice).toHaveBeenCalledWith(
      expect.objectContaining({ invoice: INVOICE, wait: true }),
    )
  })

  it('reports an in-progress send as pending, keyed by the invoice hash', async () => {
    wallet.payLightningInvoice.mockResolvedValue({ type: 'inProgress', send: {} })
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    const result = await adapter.sendPayment({ invoice: INVOICE })
    expect(result.status).toBe('pending')
    expect(result.paymentHash).toBe(PAYMENT_HASH)
  })

  it('routes a bark address to an arkoor payment and requires an amount', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    await expect(adapter.sendPayment({ invoice: BARK_ADDRESS })).rejects.toThrow(/amount/i)
    // Submitted, not settled: the movement completes later.
    await expect(adapter.sendPayment({ invoice: BARK_ADDRESS, amount: 2_000 })).resolves.toMatchObject({
      status: 'pending',
      feeKnown: false,
    })
    expect(wallet.sendArkoorPayment).toHaveBeenCalledWith(BARK_ADDRESS, 2_000)
  })

  it("refuses an Arkade address rather than sending it to this Ark's server", async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    // Same HRP, different Ark. Routing on the prefix would lose the money.
    await expect(
      adapter.sendPayment({ invoice: ARKADE_ADDRESS, amount: 2_000 }),
    ).rejects.toThrow(/Unsupported bark destination/)
    expect(wallet.sendArkoorPayment).not.toHaveBeenCalled()
  })

  it('rejects a destination that is neither bolt11 nor an ark address', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    await expect(
      adapter.sendPayment({ invoice: 'not-a-payment-destination' }),
    ).rejects.toThrow(/Unsupported bark destination/)
  })
})

describe('BarkAdapter checks what the wallet reports', () => {
  const connected = async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    return adapter
  }

  it.each([
    ['another payment hash', { type: 'paid', payment_hash: 'ab'.repeat(32), preimage: TEST_PREIMAGE }],
    ['a preimage of another hash', { type: 'paid', payment_hash: PAYMENT_HASH, preimage: 'de'.repeat(32) }],
  ])('does not confirm a payment on %s', async (_name, status) => {
    wallet.payLightningInvoice.mockResolvedValue(status)
    wallet.lightningSendState.mockResolvedValue(status)
    const adapter = await connected()
    const result = await adapter.sendPayment({ invoice: INVOICE })
    expect(result).toMatchObject({ status: 'unknown', paymentHash: PAYMENT_HASH })
    expect(result.preimage).toBeUndefined()
    await expect(adapter.getPaymentStatus(PAYMENT_HASH)).resolves.toMatchObject({ status: 'unknown' })
  })

  it('refuses an invoice for another amount or payment hash', async () => {
    const adapter = await connected()
    await expect(adapter.createInvoice({ amount: 1_000 })).resolves.toMatchObject({ paymentHash: PAYMENT_HASH })
    await expect(adapter.createInvoice({ amount: 2_000 })).rejects.toThrow(/does not match/)
    wallet.bolt11Invoice.mockResolvedValue({ invoice: INVOICE, paymentHash: 'ab'.repeat(32), amountSats: 1000 })
    await expect(adapter.createInvoice({ amount: 1_000 })).rejects.toThrow(/does not match/)
  })

  it('takes only positive whole satoshi amounts, and no fee rate', async () => {
    const adapter = await connected()
    for (const amount of [0, -1, 1.5, Number.NaN, 2 ** 53]) {
      await expect(adapter.createInvoice({ amount })).rejects.toThrow(/whole amount/)
      await expect(adapter.sendPayment({ invoice: BARK_ADDRESS, amount })).rejects.toThrow(/whole amount/)
      await expect(adapter.sendBtcOnchain({ address: 'tb1q', amount })).rejects.toThrow(/whole amount/)
    }
    await expect(adapter.sendBtcOnchain({ address: 'tb1q', amount: 1_000, feeRate: 2 })).rejects.toThrow(/fee rate/)
    expect(wallet.sendArkoorPayment).not.toHaveBeenCalled()
    expect(wallet.sendOnchain).not.toHaveBeenCalled()
  })

  it('refuses to pay when the wallet network is unknown', async () => {
    wallet.properties.mockResolvedValue({ network: 'Other', fingerprint: '6cdd67f0' })
    const adapter = await connected()
    const mainnet = bolt11Fixture({ hrp: 'lnbc10u', timestamp: Math.floor(Date.now() / 1000) })
    await expect(adapter.sendPayment({ invoice: mainnet })).rejects.toThrow(/Unknown Bark network/)
    expect(wallet.payLightningInvoice).not.toHaveBeenCalled()
  })
})

describe('BarkAdapter boarding', () => {
  it('hands back the funding address with the height its output expires', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    const info = await adapter.boardFundingAddress!()
    expect(info.address).toBe('tb1pboard')
    expect(info.expiryHeight).toBe(323_206)
  })

  it("refuses a board under the server's minimum instead of letting it fail there", async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    await expect(adapter.boardAmount!(5_000)).rejects.toThrow(/at least 10000 sats/)
    expect(wallet.boardAmount).not.toHaveBeenCalled()

    await adapter.boardAmount!(10_000)
    expect(wallet.boardAmount).toHaveBeenCalledWith(10_000)
  })

  it('reports the terms a host has to show before boarding', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    expect(await adapter.boardingTerms!()).toEqual({
      minBoardAmountSats: 10_000,
      requiredConfirmations: 1,
    })
  })
})

describe('barkClientManager.runMaintenance', () => {
  it('delegates the refresh so the round does not need this host alive', async () => {
    wallet.getVtxosToRefresh.mockResolvedValue([{ id: 'vtxo-1' }, { id: 'vtxo-2' }])
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    const report = await barkClientManager.runMaintenance()
    expect(wallet.sync).toHaveBeenCalled()
    expect(wallet.progressPendingRounds).toHaveBeenCalled()
    expect(wallet.refreshVtxosDelegated).toHaveBeenCalledWith(['vtxo-1', 'vtxo-2'])
    expect(report.refreshed).toEqual(['vtxo-1', 'vtxo-2'])
    expect(report.nextRequiredRefreshHeight).toBe(323_141)
  })

  it('skips the refresh when nothing is near expiry', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)

    const report = await barkClientManager.runMaintenance()
    expect(wallet.refreshVtxosDelegated).not.toHaveBeenCalled()
    expect(report.refreshed).toEqual([])
  })
})

describe('BarkAdapter Lightning payment validation', () => {
  const freshInvoice = (hrp: string = 'lntbs10u') =>
    bolt11Fixture({ hrp, timestamp: Math.floor(Date.now() / 1000) })

  it('rejects a caller amount that conflicts with the invoice fixed amount', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    // lntbs10u = 1000 sats
    await expect(
      adapter.sendPayment({ invoice: freshInvoice(), amount: 500 }),
    ).rejects.toThrow(/does not match/)
    expect(wallet.payLightningInvoice).not.toHaveBeenCalled()
  })

  it('rejects an amountless payment (no fixed amount, no caller amount)', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    await expect(
      adapter.sendPayment({ invoice: bolt11Fixture({ hrp: 'lntbs', timestamp: Math.floor(Date.now() / 1000) }) }),
    ).rejects.toThrow(/amount/)
    expect(wallet.payLightningInvoice).not.toHaveBeenCalled()
  })

  it('pays an amountless invoice with the caller amount', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    const result = await adapter.sendPayment({ invoice: bolt11Fixture({ hrp: 'lntbs', timestamp: Math.floor(Date.now() / 1000) }), amount: 500 })
    expect(wallet.payLightningInvoice).toHaveBeenCalledWith(
      expect.objectContaining({ amountSats: 500, wait: true }),
    )
    expect(result.amount).toBe(500)
  })

  it('pays a fixed-amount invoice on its own terms without amountSats', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    // lntbs10u = 1000 sats
    const result = await adapter.sendPayment({ invoice: freshInvoice(), amount: 1000 })
    expect(wallet.payLightningInvoice).toHaveBeenCalledWith(
      expect.objectContaining({ amountSats: undefined, wait: true }),
    )
    expect(result.amount).toBe(1000)
  })

  it('rejects a network-mismatched invoice (mainnet invoice on a signet wallet)', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    const mainnetInvoice = bolt11Fixture({ hrp: 'lnbc10u', timestamp: Math.floor(Date.now() / 1000) })
    await expect(
      adapter.sendPayment({ invoice: mainnetInvoice }),
    ).rejects.toThrow(/network/i)
    expect(wallet.payLightningInvoice).not.toHaveBeenCalled()
  })

  it('rejects an expired invoice', async () => {
    const adapter = new BarkAdapter()
    await adapter.connect(CONFIG as never)
    const expired = bolt11Fixture({ hrp: 'lntbs10u', timestamp: Math.floor(Date.now() / 1000) - 7200, expirySeconds: 3600 })
    await expect(
      adapter.sendPayment({ invoice: expired }),
    ).rejects.toThrow(/expired/i)
    expect(wallet.payLightningInvoice).not.toHaveBeenCalled()
  })
})
