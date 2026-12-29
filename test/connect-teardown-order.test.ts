/**
 * A disconnect() wins over a connect() it overtakes, and a connect() that was
 * overtaken by a later one never replaces what the later one installed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BIP39_TEST_VECTOR_MNEMONIC } from './fixtures/mnemonics'

const arkSdk = vi.hoisted(() => ({ queue: [] as Array<() => Promise<object>> }))

vi.mock('@arkade-os/sdk', () => {
  const identity = () => ({ xOnlyPublicKey: async () => new Uint8Array(32) })
  return {
    Wallet: { create: () => arkSdk.queue.shift()!() },
    SingleKey: { fromHex: identity, fromPrivateKey: identity },
    MnemonicIdentity: { fromMnemonic: identity },
    IndexedDBWalletRepository: class {},
    IndexedDBContractRepository: class {},
    InMemoryWalletRepository: class {},
    InMemoryContractRepository: class {},
    RestArkProvider: class {},
    RestIndexerProvider: class {},
    VtxoManager: class {},
    EsploraProvider: class {},
    RestOperatorProvider: class {},
    RestDelegateProvider: class {},
  }
})

import { ArkadeAdapter } from '../src/adapters/ArkadeAdapter'
import { BarkAdapter } from '../src/adapters/BarkAdapter'
import { RgbAdapter } from '../src/adapters/RgbAdapter'
import { SparkAdapter } from '../src/adapters/SparkAdapter'
import { ArkadeWdkAdapter } from '../src/adapters/wdk/ArkadeWdkAdapter'
import { LiquidWdkAdapter } from '../src/adapters/wdk/LiquidWdkAdapter'
import { RgbLibWasmAdapter } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { RgbLibWdkAdapter } from '../src/adapters/wdk/RgbLibWdkAdapter'
import { RlnWdkAdapter } from '../src/adapters/wdk/RlnWdkAdapter'
import { SparkWdkAdapter } from '../src/adapters/wdk/SparkWdkAdapter'
import { registerWdkModule, unsealWdkModuleRegistryForTests } from '../src/adapters/wdk/moduleLoader'
import { ArkadeIntentsLightning } from '../src/lib/arkade-intents-lightning'
import { arkadeIntentsClientManager } from '../src/lib/arkade-intents-client-manager'
import { arkadeClientManager } from '../src/lib/arkade-client-manager'
import { barkClientManager, setBarkModuleLoader } from '../src/lib/bark-client-manager'
import { kaleidoClientManager } from '../src/lib/kaleido-client-manager'
import { sparkClientManager } from '../src/lib/spark-client-manager'

const MNEMONIC = BIP39_TEST_VECTOR_MNEMONIC
const OTHER_MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const settle = () => new Promise((r) => setTimeout(r, 5))

interface Case {
  adapter: { connect(config: never): Promise<void>; disconnect(): Promise<void>; isConnected(): boolean }
  config: Record<string, unknown>
  /** Let the open that connect() is waiting for finish. */
  finishOpen: () => void
  /** True once that open has started. */
  opening: () => boolean
  /** True once nothing the open created is left live. */
  released: () => boolean
}

/** A WDK manager whose account stays pending until the test releases it. */
function wdkManager(account: object) {
  const gate = deferred<object>()
  const getAccount = vi.fn(() => gate.promise)
  const dispose = vi.fn()
  class Manager {
    getAccount = getAccount
    dispose = dispose
  }
  return {
    Manager,
    finishOpen: () => gate.resolve(account),
    opening: () => getAccount.mock.calls.length > 0,
    released: () => dispose.mock.calls.length > 0,
  }
}

const arkWallet = () => ({
  arkProvider: { getInfo: async () => ({ network: 'signet' }) },
  getVtxoManager: async () => ({ dispose: async () => {} }),
  getContractManager: async () => ({ refreshVtxos: async () => {} }),
  dispose: vi.fn(async () => {}),
  send: vi.fn(async () => 'txid'),
})

const cases: Record<string, () => Case> = {
  LiquidWdkAdapter: () => {
    const m = wdkManager({})
    registerWdkModule('@kaleidoswap/wdk-wallet-liquid', () => m.Manager)
    return { adapter: new LiquidWdkAdapter(), config: { protocol: 'LIQUID', mnemonic: MNEMONIC }, ...m }
  },
  SparkWdkAdapter: () => {
    const m = wdkManager({ getIdentityKey: async () => '02' })
    registerWdkModule('@tetherto/wdk-wallet-spark', () => m.Manager)
    registerWdkModule('@buildonspark/spark-sdk', () => ({}))
    return { adapter: new SparkWdkAdapter(), config: { protocol: 'SPARK', mnemonic: MNEMONIC }, ...m }
  },
  RlnWdkAdapter: () => {
    const m = wdkManager({})
    registerWdkModule('@kaleidoswap/wdk-wallet-rln', () => m.Manager)
    return {
      adapter: new RlnWdkAdapter(),
      config: { protocol: 'RGB_LN', mnemonic: MNEMONIC, nodeUrl: 'http://localhost:3001' },
      ...m,
    }
  },
  RgbLibWdkAdapter: () => {
    const m = wdkManager({ registerWallet: async () => {} })
    registerWdkModule('@utexo/wdk-wallet-rgb', () => m.Manager)
    return {
      adapter: new RgbLibWdkAdapter(),
      config: { protocol: 'RGB_L1', mnemonic: MNEMONIC, dataDir: '/tmp/unused', indexerUrl: 'http://localhost:3000' },
      ...m,
    }
  },
  RgbLibWasmAdapter: () => {
    const gate = deferred<unknown>()
    const goOnline = vi.fn(() => gate.promise)
    const free = vi.fn()
    registerWdkModule('@utexo/rgb-lib-wasm', () => ({
      restoreKeys: () => ({}),
      Wallet: { create: async () => ({ goOnline, free }) },
    }))
    return {
      adapter: new RgbLibWasmAdapter(),
      config: { protocol: 'RGB_L1', mnemonic: MNEMONIC, indexerUrl: 'http://localhost:3000' },
      finishOpen: () => gate.resolve({}),
      opening: () => goOnline.mock.calls.length > 0,
      released: () => free.mock.calls.length > 0,
    }
  },
  ArkadeWdkAdapter: () => {
    const gate = deferred<object>()
    const wallet = arkWallet()
    const create = vi.fn(() => gate.promise)
    arkSdk.queue.push(create)
    return {
      adapter: new ArkadeWdkAdapter(),
      config: { protocol: 'ARKADE', network: 'signet', mnemonic: MNEMONIC, arkServerUrl: 'http://localhost:7070' },
      finishOpen: () => gate.resolve(wallet),
      opening: () => create.mock.calls.length > 0,
      released: () => wallet.dispose.mock.calls.length > 0,
    }
  },
  ArkadeAdapter: () => {
    const gate = deferred<object>()
    const create = vi.fn(() => gate.promise)
    arkSdk.queue.push(create)
    return {
      adapter: new ArkadeAdapter(),
      config: {
        protocol: 'ARKADE',
        network: 'signet',
        mnemonic: MNEMONIC,
        arkServerUrl: 'http://localhost:7070',
        esploraUrl: 'http://localhost:3000',
      },
      finishOpen: () => gate.resolve(arkWallet()),
      opening: () => create.mock.calls.length > 0,
      released: () => !arkadeClientManager.isInitialized(),
    }
  },
  SparkAdapter: () => {
    const gate = deferred<object>()
    const initializeWallet = vi.fn(async () => ({ wallet: await gate.promise }))
    const cleanupConnections = vi.fn(async () => {})
    sparkClientManager.setSdkFactory({ initializeWallet } as never)
    return {
      adapter: new SparkAdapter(),
      config: { protocol: 'SPARK', network: 'regtest', mnemonic: MNEMONIC },
      finishOpen: () => gate.resolve({ cleanupConnections, setPrivacyEnabled: async () => {} }),
      opening: () => initializeWallet.mock.calls.length > 0,
      released: () => cleanupConnections.mock.calls.length > 0 && !sparkClientManager.isInitialized(),
    }
  },
  BarkAdapter: () => {
    const gate = deferred<object>()
    const free = vi.fn()
    const open = vi.fn(() => gate.promise)
    setBarkModuleLoader((async () => ({ default: async () => {}, Wallet: { open } })) as never)
    return {
      adapter: new BarkAdapter(),
      config: {
        protocol: 'BARK',
        mnemonic: MNEMONIC,
        network: 'signet',
        arkServerUrl: 'http://localhost:3535',
        esploraUrl: 'http://localhost:3000',
        dbName: 'teardown-order',
      },
      finishOpen: () => gate.resolve({ free }),
      opening: () => open.mock.calls.length > 0,
      released: () => free.mock.calls.length > 0 && !barkClientManager.isInitialized(),
    }
  },
  RgbAdapter: () => {
    const gate = deferred<object>()
    const getNodeInfo = vi.fn(() => gate.promise)
    vi.spyOn(kaleidoClientManager, 'getClient').mockReturnValue({
      rln: { getNodeInfo },
      hasNode: () => true,
      hasMaker: () => false,
      close: async () => {},
    } as never)
    return {
      adapter: new RgbAdapter(),
      config: { protocol: 'RGB_LN', network: 'regtest', nodeUrl: 'http://localhost:3001' },
      finishOpen: () => gate.resolve({ pubkey: 'pk' }),
      opening: () => getNodeInfo.mock.calls.length > 0,
      released: () => !kaleidoClientManager.isInitialized(),
    }
  },
}

beforeEach(() => {
  unsealWdkModuleRegistryForTests()
  ;(globalThis as Record<string, unknown>).indexedDB ??= {}
  ;(globalThis as Record<string, unknown>).Window ??= globalThis.constructor
})
afterEach(() => {
  unsealWdkModuleRegistryForTests()
  arkadeClientManager.reset()
  sparkClientManager.reset()
  kaleidoClientManager.reset()
  arkSdk.queue.length = 0
  vi.restoreAllMocks()
})

describe.each(Object.entries(cases))('%s', (_name, build) => {
  it('stays disconnected when disconnect() lands during connect()', async () => {
    const c = build()
    const outcome = c.adapter.connect(c.config as never).then(
      () => 'connected',
      () => 'rejected',
    )
    await vi.waitFor(() => expect(c.opening()).toBe(true))

    const disconnecting = c.adapter.disconnect()
    c.finishOpen()

    await disconnecting
    expect(await outcome).toBe('rejected')
    await settle()
    expect(c.adapter.isConnected()).toBe(false)
    expect(c.released()).toBe(true)
  })

  it('connects when nothing overtakes it', async () => {
    const c = build()
    const connecting = c.adapter.connect(c.config as never)
    await vi.waitFor(() => expect(c.opening()).toBe(true))
    c.finishOpen()
    await connecting
    expect(c.adapter.isConnected()).toBe(true)
    await c.adapter.disconnect()
    expect(c.adapter.isConnected()).toBe(false)
  })
})

describe('overlapping connect() calls', () => {
  it('keep the account of the latest call, whichever finishes first', async () => {
    const gates = [deferred<object>(), deferred<object>()]
    const disposed: number[] = []
    let opened = 0
    class Manager {
      private readonly index = opened++
      getAccount = () => gates[this.index].promise
      dispose = () => disposed.push(this.index)
    }
    registerWdkModule('@kaleidoswap/wdk-wallet-liquid', () => Manager)
    const adapter = new LiquidWdkAdapter()
    const config = (mnemonic: string) => ({ protocol: 'LIQUID', mnemonic }) as never

    const first = expect(adapter.connect(config(MNEMONIC))).rejects.toThrow(/superseded/)
    await vi.waitFor(() => expect(opened).toBe(1))
    const second = adapter.connect(config(OTHER_MNEMONIC))
    await vi.waitFor(() => expect(opened).toBe(2))
    const latest = { id: 'latest' }
    gates[1].resolve(latest)
    await second
    gates[0].resolve({ id: 'stale' })
    await first

    expect(adapter.isConnected()).toBe(true)
    expect((adapter as unknown as { account: unknown }).account).toBe(latest)
    expect(disposed).toEqual([0])
  })
})

describe('state scoped to one connection', () => {
  it('drops the Spark invoice lookups on disconnect and on a direct reconnect', async () => {
    sparkClientManager.setSdkFactory({
      initializeWallet: async () => ({
        wallet: { cleanupConnections: async () => {}, setPrivacyEnabled: async () => {} },
      }),
    } as never)
    const adapter = new SparkAdapter()
    const ids = () => (adapter as unknown as { invoiceRequestIds: Map<string, string> }).invoiceRequestIds
    const config = (mnemonic: string) => ({ protocol: 'SPARK', network: 'regtest', mnemonic }) as never
    await adapter.connect(config(MNEMONIC))
    ids().set('lnbc1', 'request')
    await adapter.connect(config(OTHER_MNEMONIC))
    expect(ids().size).toBe(0)
    ids().set('lnbc1', 'request')
    await adapter.disconnect()
    expect(ids().size).toBe(0)
  })

  it('refuses to fund an Arkade swap quoted by a replaced wallet', async () => {
    const wallets = [arkWallet(), arkWallet()]
    arkSdk.queue.push(
      async () => wallets[0],
      async () => wallets[1],
    )
    const adapter = new ArkadeWdkAdapter()
    const config = (mnemonic: string) =>
      ({ protocol: 'ARKADE', network: 'signet', mnemonic, arkServerUrl: 'http://localhost:7070' }) as never
    type Internals = { intents: { deps: { fund(address: string, amount: number): Promise<string> } } }
    await adapter.connect(config(MNEMONIC))
    const { deps } = (adapter as unknown as Internals).intents
    await adapter.connect(config(OTHER_MNEMONIC))
    await expect(deps.fund('tark1', 1_000)).rejects.toMatchObject({ code: 'SESSION_SUPERSEDED' })
    expect(wallets[1].send).not.toHaveBeenCalled()
    await adapter.disconnect()
  })

  it('never caches a Liquid policy asset read by an earlier account', async () => {
    const info = deferred<object>()
    const adapter = new LiquidWdkAdapter() as unknown as {
      account: unknown
      policyAsset: string | null
      getPolicyAsset(): Promise<string>
    }
    adapter.account = { getNetworkInfo: () => info.promise }
    const lookup = adapter.getPolicyAsset()
    adapter.account = {}
    info.resolve({ policy_asset: 'a'.repeat(64) })
    await lookup
    expect(adapter.policyAsset).toBeNull()
  })

  it('never keeps an Ark network read by an earlier session', async () => {
    const info = deferred<object>()
    arkSdk.queue.push(async () => ({ ...arkWallet(), arkProvider: { getInfo: () => info.promise } }))
    const adapter = new ArkadeAdapter()
    await adapter.connect({
      protocol: 'ARKADE',
      network: 'signet',
      mnemonic: MNEMONIC,
      arkServerUrl: 'http://localhost:7070',
      esploraUrl: 'http://localhost:3000',
    } as never)
    const internals = adapter as unknown as { arkNetwork: string | null; getArkNetwork(): Promise<string> }
    const lookup = expect(internals.getArkNetwork()).rejects.toMatchObject({ code: 'SESSION_SUPERSEDED' })
    await adapter.disconnect()
    info.resolve({ network: 'signet' })
    await lookup
    expect(internals.arkNetwork).toBeNull()
  })

  it('ends an Intents helper with its connection', async () => {
    const getVenue = vi.spyOn(arkadeIntentsClientManager, 'getVenue').mockReturnValue({} as never)
    vi.spyOn(arkadeIntentsClientManager, 'isInitialized').mockReturnValue(true)
    const initialize = vi.spyOn(arkadeIntentsClientManager, 'initialize')
    const intents = new ArkadeIntentsLightning({
      config: { transport: {}, reconcileIntervalMs: 0 } as never,
      getWallet: () => ({}),
      getNetwork: async () => 'signet',
      arkServerUrl: 'http://localhost:7070',
      fund: async () => 'txid',
      store: {} as never,
    })
    intents.stop()
    getVenue.mockClear()
    await expect(intents.start()).resolves.toBe(false)
    expect(intents.isAvailable()).toBe(false)
    await expect(intents.executeSend('id')).rejects.toMatchObject({ code: 'SESSION_SUPERSEDED' })
    await expect(intents.reconcile()).rejects.toMatchObject({ code: 'SESSION_SUPERSEDED' })
    expect(getVenue).not.toHaveBeenCalled()
    expect(initialize).not.toHaveBeenCalled()
  })

  it('withholds the Arkade wallet from Intents after disconnect', async () => {
    arkSdk.queue.push(async () => arkWallet())
    const adapter = new ArkadeWdkAdapter()
    await adapter.connect({
      protocol: 'ARKADE',
      network: 'signet',
      mnemonic: MNEMONIC,
      arkServerUrl: 'http://localhost:7070',
    } as never)
    const { deps } = (adapter as unknown as { intents: { deps: { getWallet(): unknown } } }).intents
    expect(deps.getWallet()).not.toBeNull()
    await adapter.disconnect()
    expect(deps.getWallet()).toBeNull()
  })

  it('files a late Spark invoice or status under the session it came from', async () => {
    const created = deferred<object>()
    const looked = deferred<object>()
    const adapter = new SparkWdkAdapter()
    const internals = adapter as unknown as { invoiceRequestIds: Map<string, string> }
    Object.assign(adapter as never, {
      connected: true,
      account: {
        createLightningInvoice: () => created.promise,
        _wallet: { getLightningReceiveRequest: () => looked.promise },
      },
    })
    const earlier = internals.invoiceRequestIds.set('lnbc-old', 'old')
    const invoice = adapter.createInvoice({ amount: 1, layer: 'BTC_LN' })
    const status = adapter.getInvoiceStatus({ invoice: 'lnbc-old' })
    await adapter.disconnect()
    internals.invoiceRequestIds.set('lnbc-old', 'new')
    created.resolve({ id: 'late', invoice: { encodedInvoice: 'lnbc-late' } })
    looked.resolve({ status: 'TRANSFER_COMPLETED' })
    await Promise.all([invoice, status])
    expect([...internals.invoiceRequestIds]).toEqual([['lnbc-old', 'new']])
    expect([...earlier]).toEqual([['lnbc-late', 'late']])
  })
})
