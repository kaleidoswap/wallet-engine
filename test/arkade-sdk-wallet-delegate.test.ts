import { describe, expect, it, vi } from 'vitest'
import * as arkSdk from '@arkade-os/sdk'
import { createArkadeSdkWallet, type ArkadeWalletSdk } from '../src/lib/arkade-sdk-wallet'

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const DELEGATOR = 'https://delegator.example'

// The real SDK exports with only `Wallet.create` replaced: a renamed export
// must fail here, not pass against a hand-written fake.
function setup(overrides: Record<string, unknown> = {}) {
  const create = vi.fn(async (_config: Record<string, unknown>) => ({}))
  const sdk = { ...arkSdk, Wallet: { create }, ...overrides } as unknown as ArkadeWalletSdk
  const connect = (options: { delegatorUrl?: string; delegationEnabled?: boolean }) =>
    createArkadeSdkWallet(sdk, { secret: MNEMONIC, derivation: 'WDK_COMPAT', network: 'signet', arkServerUrl: 'https://ark.example', ...options })
  return { create, connect }
}

describe('createArkadeSdkWallet delegation', () => {
  it('passes the SDK delegate provider when a delegator URL is set', async () => {
    const { create, connect } = setup()
    const created = await connect({ delegatorUrl: DELEGATOR })
    expect(create.mock.calls[0]![0].delegateProvider).toBeInstanceOf(arkSdk.RestDelegateProvider)
    expect(created.delegationEnabled).toBe(true)
  })

  it.each([
    ['no delegator URL', {}],
    ['delegation turned off', { delegatorUrl: DELEGATOR, delegationEnabled: false }],
  ])('passes no provider with %s', async (_name, options) => {
    const { create, connect } = setup()
    const created = await connect(options)
    expect(create.mock.calls[0]![0]).not.toHaveProperty('delegateProvider')
    expect(created.delegationEnabled).toBe(false)
  })

  it('refuses to connect when the SDK has no delegate provider', async () => {
    const { create, connect } = setup({ RestDelegateProvider: undefined })
    await expect(connect({ delegatorUrl: DELEGATOR })).rejects.toMatchObject({ code: 'CONFIG' })
    expect(create).not.toHaveBeenCalled()
  })
})
