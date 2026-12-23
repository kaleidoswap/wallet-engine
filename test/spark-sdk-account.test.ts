import { afterEach, describe, expect, it, vi } from 'vitest'
import * as sparkSdk from '@buildonspark/spark-sdk'
import { bytesToHex } from '@noble/hashes/utils.js'
import { SparkWdkAdapter } from '../src/adapters/wdk/SparkWdkAdapter'
import { openSparkSdkAccount } from '../src/lib/spark-sdk-account'
import { wdkCompatKeysGenerator } from '../src/lib/spark-identity'
import { sparkClientManager } from '../src/lib/spark-client-manager'
import { resolveWalletSeed } from '../src/lib/wallet-seed'

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const seed = resolveWalletSeed(MNEMONIC)
const ID = '0190f0c2-0000-7000-8000-000000000001'

/** Every key the signer can hand out, so a wrong child path cannot hide behind the right identity. */
async function signerKeys(signer: any): Promise<string[]> {
  return Promise.all([
    signer.getIdentityPublicKey(),
    signer.getDepositSigningKey(),
    signer.getStaticDepositSigningKey(0),
    signer.getStaticDepositSecretKey(1),
    signer.getPublicKeyFromDerivation({ type: 'leaf', path: ID }),
    signer.htlcHMAC(ID),
  ]).then((keys) => keys.map((key) => bytesToHex(key)))
}

// Frozen from @tetherto/wdk-wallet-spark (1.0.0-beta.17 and beta.31 agree).
// Existing wallets hold funds on these keys: if one changes, they lose access.
const FROZEN: Array<[account: number, index: number, keys: string[]]> = [
  [0, 0, ['0313376ffab89a9fa6c5599e041c3e92af3c94c1595fc8d93b6215a4e431c28cf8', '02cdc2b9d4fe5b5438a2b548f30a64ae193500f2924ed67fe17871a9b7df4301a5', '03a78651568732c87b66f8b5be15629436756a97a1e368fb512127387209e82df9', 'ebded5494c5a2cf7476a7b384cd6ee20fd89b79642312b1af9d70c02d2180c86', '029ec0b4f4db3e97f5bda6afd71d3c78ce036ed04a98cc21e4969fb223213e674e', '729f699be11fa745e0799071b950bca6f15f43db98fa148815009062405b3242']],
  [1, 0, ['03d2c2e1c71b64779b0ce10bb0fc22e14564c25b8aa74dab901a2c7b867f131e48', '03509a86bf557c3c2bf24a6564ca14a913eb780b4f5c219ca45cf35215db6a724d', '030dfa030652c22ded00634a8d6e8573549df1e850fb8f5ea8cc395a2a36b1de12', 'a9dd670e0b7973b1216968deb5f108de4b2dc3ee947aced83a00099b4d875360', '038921d65c11d35d9327dd69c49d377dcb8637c71f301937873165b971675e76c1', '42f81814e7d6215ba5d5abb3ffec41b5deb6c3946af0b6ef05151697d871b1b6']],
  [1, 1, ['022fde836615fc9128442bfe14bd34b4f253e53754591f2cd86580f35ffd5951bd', '027f6f307acb63814035f2180a5e015eb142784740ef9dc05bbda6f82ee643ad4d', '03cce984794fd2e1fb8831c2a8e626437322cbd6acf8489ea280be069792a60e02', 'a126f57c2d366903ebf29f9343b42b39ec6884918cdc7bd81e97fa9354c9086f', '02df9d7fa2872833031a0923107249bdecd72bce93ec35e22520e42deba3d32c99', 'e3be891f58c8c6976801d2ff675b1cfaaf85e3d4f775af3b9b0a7a8de2c13430']],
]

/** The real SDK with only the network taken out: `initialize` derives keys as it does, then stops. */
function offlineSdk(wallet: Record<string, unknown> = {}, reader: Record<string, unknown> = {}) {
  const initialize = vi.fn(async ({ mnemonicOrSeed, signer, options }: any) => {
    await signer.createSparkWalletFromSeed(mnemonicOrSeed, options.network === 'REGTEST' ? 0 : 1)
    return {
      wallet: {
        getSparkAddress: async () => 'sp1me',
        getIdentityPublicKey: async () => bytesToHex(await signer.getIdentityPublicKey()),
        cleanup: vi.fn(async () => {}),
        ...wallet,
      },
    }
  })
  const createWithSigner = vi.fn((_config: unknown, _signer: any) => reader)
  const sdk = { ...sparkSdk, SparkWallet: { initialize }, SparkReadonlyClient: { createWithSigner } }
  return { sdk, initialize, createWithSigner }
}

describe('WDK_COMPAT keys', () => {
  it.each(FROZEN)('account %i, index %i', async (account, index, keys) => {
    const signer = new sparkSdk.DefaultSparkSigner({ sparkKeysGenerator: wdkCompatKeysGenerator(index) as never })
    await signer.createSparkWalletFromSeed(seed, account)
    expect(await signerKeys(signer)).toEqual(keys)
  })

  it('refuses an invalid index', () => {
    for (const index of [-1, 0.5, Number.NaN]) expect(() => wdkCompatKeysGenerator(index)).toThrow(/index/)
  })
})

describe('openSparkSdkAccount', () => {
  const open = (options: object, wallet = {}, reader = {}) => {
    const mock = offlineSdk(wallet, reader)
    return { ...mock, account: openSparkSdkAccount(mock.sdk, { seed, network: 'MAINNET', derivation: 'WDK_COMPAT', ...options }) }
  }

  it('opens the SDK wallet with SPARK_SDK', async () => {
    const reference = new sparkSdk.DefaultSparkSigner()
    await reference.createSparkWalletFromSeed(seed, 1)
    const { initialize, account } = open({ derivation: 'SPARK_SDK' })
    await account
    expect(await signerKeys(initialize.mock.calls[0]![0].signer)).toEqual(await signerKeys(reference))
  })

  it('refuses a second SPARK_SDK account and an unknown derivation', async () => {
    await expect(open({ derivation: 'SPARK_SDK', index: 1 }).account).rejects.toThrow(/single account/)
    await expect(open({ derivation: 'bip44' }).account).rejects.toThrow(/Unknown Spark derivation/)
  })

  it('reads history authenticated as the wallet', async () => {
    const { initialize, createWithSigner, account } = open({ network: 'REGTEST' })
    await account
    expect(createWithSigner).toHaveBeenCalledWith({ network: 'REGTEST' }, initialize.mock.calls[0]![0].signer)
  })

  it('pages history past a short page, then stops at the end', async () => {
    const rows = [1, 2, 3, 4, 5].map((id) => ({ id }))
    const getTransfers = vi.fn(async ({ offset }: any) => ({ transfers: rows.slice(offset, offset + 2) }))
    const account = await open({}, {}, { getTransfers }).account
    expect(await account.getTransfers({ limit: 3, skip: 1 })).toEqual([{ id: 2 }, { id: 3 }, { id: 4 }])
    expect(await account.getTransfers({ limit: 50 })).toEqual(rows)
    expect(await account.getTransfers({ limit: 0 })).toEqual([])
  })

  it('returns null for a transfer the operators do not know', async () => {
    const account = await open({}, {}, { getTransfersByIds: async () => [] }).account
    expect(await account.getTransactionReceipt(ID)).toBeNull()
  })

  it('wipes the keys on dispose even when closing fails', async () => {
    const { initialize, account } = open({}, { cleanup: async () => { throw new Error('offline') } })
    const opened = await account
    const { signer } = initialize.mock.calls[0]![0]
    const { identityKey, signingKey } = signer
    await expect(opened.dispose()).rejects.toThrow('offline')
    expect(identityKey.privateKey.every((byte: number) => byte === 0)).toBe(true)
    expect(signingKey.privateKey).toBeNull()
    await expect(signer.getIdentityPublicKey()).rejects.toThrow()
  })
})

describe('SparkWdkAdapter connect', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['its original keys by default', {}, FROZEN[1]![2][0]],
    ['the index asked for', { accountIndex: 1 }, FROZEN[2]![2][0]],
    ['the SparkAdapter wallet when asked', { derivation: 'SPARK_SDK' }, '0281363910b0dc0015a4a25e758da30f0e28388ea5252c0e3713936f2d4ef7d3d5'],
  ])('opens %s', async (_name, config, identity) => {
    const { initialize } = offlineSdk()
    const spy = vi.spyOn(sparkSdk.SparkWallet, 'initialize').mockImplementation(initialize as never)
    const adapter = new SparkWdkAdapter()
    await adapter.connect({ protocol: 'SPARK', mnemonic: MNEMONIC, network: 'mainnet', ...config } as never)
    const { signer } = spy.mock.calls[0]![0] as any
    expect(bytesToHex(await signer.getIdentityPublicKey())).toBe(identity)
    await adapter.disconnect()
    expect(adapter.isConnected()).toBe(false)
  })

  it.each([[undefined, true], [false, false]])('shareClient %s hands the wallet over: %s', async (shareClient, shared) => {
    vi.spyOn(sparkSdk.SparkWallet, 'initialize').mockImplementation(offlineSdk().initialize as never)
    const adopt = vi.spyOn(sparkClientManager, 'adoptExternalWallet')
    const adapter = new SparkWdkAdapter()
    await adapter.connect({ protocol: 'SPARK', mnemonic: MNEMONIC, network: 'mainnet', shareClient } as never)
    expect(adopt).toHaveBeenCalledTimes(shared ? 1 : 0)
    await adapter.disconnect()
  })

  it('refuses an unknown derivation before it opens a wallet', async () => {
    const spy = vi.spyOn(sparkSdk.SparkWallet, 'initialize')
    const connect = new SparkWdkAdapter().connect({ protocol: 'SPARK', mnemonic: MNEMONIC, derivation: 'x' } as never)
    await expect(connect).rejects.toMatchObject({ code: 'CONFIG' })
    expect(spy).not.toHaveBeenCalled()
  })
})
