import { afterEach, describe, expect, it, vi } from 'vitest'
import { bech32 } from '@scure/base'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { SingleKey, Wallet } from '@arkade-os/sdk'
import { ArkadeWdkAdapter } from '../src/adapters/wdk/ArkadeWdkAdapter'
import { resolveArkadePrivateKeyHex } from '../src/lib/arkade-client-manager'
import { deriveArkadeIdentityKey } from '../src/lib/arkade-identity'
import { BIP39_TEST_VECTOR_MNEMONIC as MNEMONIC } from './fixtures/mnemonics'

const HEX_KEY = '1'.repeat(64)
const NSEC = bech32.encode('nsec', bech32.toWords(hexToBytes(HEX_KEY)), 1023)

describe('BIP86_HARDENED opens the wallet ArkadeAdapter opens', () => {
  it.each([
    ['mnemonic', MNEMONIC],
    ['hex key', HEX_KEY],
    ['nsec', NSEC],
  ])('%s', (_name, secret) => {
    for (const network of ['mainnet', 'signet']) {
      const key = deriveArkadeIdentityKey(secret, { derivation: 'BIP86_HARDENED', network })
      expect(bytesToHex(key)).toBe(resolveArkadePrivateKeyHex(secret, network === 'mainnet'))
    }
  })

  it('refuses a second account on a single-key secret', () => {
    expect(() => deriveArkadeIdentityKey(HEX_KEY, { derivation: 'BIP86_HARDENED', index: 1 })).toThrow(/single account/)
  })
})

describe('ArkadeWdkAdapter derivation', () => {
  afterEach(() => vi.restoreAllMocks())

  async function connectedKey(config: Record<string, unknown>) {
    const create = vi.spyOn(Wallet, 'create').mockResolvedValue({
      arkProvider: { getInfo: async () => ({ network: 'bitcoin' }) },
    } as never)
    const adapter = new ArkadeWdkAdapter()
    await adapter.connect({
      protocol: 'ARKADE',
      mnemonic: MNEMONIC,
      network: 'mainnet',
      arkServerUrl: 'https://ark.example',
      ...config,
    } as never)
    const { identity } = create.mock.calls.at(-1)![0] as unknown as { identity: SingleKey }
    return bytesToHex(await identity.xOnlyPublicKey())
  }

  const publicKey = async (hex: string) => bytesToHex(await SingleKey.fromHex(hex).xOnlyPublicKey())

  it('keeps its original keys when none is named', async () => {
    expect(await connectedKey({})).toBe('508540e92ece36148463bacdd289402dd5b174435aa5ea53081d327277923933')
  })

  it.each([
    ['top level', { derivation: 'BIP86_HARDENED' }],
    ['nested', { arkadeConfig: { derivation: 'BIP86_HARDENED' } }],
  ])('opens the ArkadeAdapter wallet when asked (%s)', async (_name, config) => {
    expect(await connectedKey(config)).toBe(await publicKey(resolveArkadePrivateKeyHex(MNEMONIC, true)))
  })

  it('refuses an unknown name before it creates a wallet', async () => {
    const create = vi.spyOn(Wallet, 'create')
    await expect(connectedKey({ derivation: 'bip86' })).rejects.toMatchObject({ code: 'CONFIG' })
    expect(create).not.toHaveBeenCalled()
  })
})
