import { describe, it, expect } from 'vitest'
import { RgbLibWasmAdapter } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { asRgbMintOperations, asRgbBurnOperations } from '../src/adapters/IProtocolAdapter'
import { registerWdkModule } from '../src/adapters/wdk/moduleLoader'
import { BIP39_TEST_VECTOR_MNEMONIC } from './fixtures/mnemonics'

const ANVIL = { '31337': { rpcUrl: 'http://127.0.0.1:8545', minMintLockBlocks: 2, maxMintLockBlocks: 100 } }

async function connect(
  network: string,
  evmChains: unknown,
  goOnline: (opts: any) => Promise<unknown>,
  extra: Record<string, unknown> = {},
) {
  const seen: { schemas?: string[]; reckless?: boolean; calls: any[] } = { calls: [] }
  registerWdkModule('@utexo/rgb-lib-wasm', () => ({
    init: () => {},
    restoreKeys: () => ({ mnemonic: 'm', masterFingerprint: 'fp', accountXpubVanilla: 'x1', accountXpubColored: 'x2' }),
    Wallet: {
      create: async (walletData: { supportedSchemas: string[]; allowRecklessSchemas: boolean }) => {
        seen.schemas = walletData.supportedSchemas
        seen.reckless = walletData.allowRecklessSchemas
        return {
          goOnline: async (opts: any) => {
            // the bindings take a Map keyed by chain ID
            expect(opts.evmChains).toBeInstanceOf(Map)
            seen.calls.push(Object.fromEntries(opts.evmChains))
            return goOnline(opts)
          },
          getBtcBalance: async () => ({ vanilla: { settled: 1, spendable: 1 } }),
          sync: async () => {},
        }
      },
    },
  }))
  const adapter = new RgbLibWasmAdapter()
  const error = await adapter
    .connect({
      protocol: 'RGB_L1',
      network,
      mnemonic: BIP39_TEST_VECTOR_MNEMONIC,
      indexerUrl: 'http://indexer',
      evmChains,
      ...extra,
    } as any)
    .then(() => undefined, (e: unknown) => e)
  return { seen, error }
}

describe('RGB on-chain: BFA', () => {
  it('supports BFA on the test networks only', async () => {
    expect((await connect('regtest', undefined, async () => 'online')).seen.schemas).toEqual(['Nia', 'Ifa', 'Bfa'])
    expect((await connect('mainnet', undefined, async () => 'online')).seen.schemas).toEqual(['Nia'])
  })

  it('passes the EVM chains in the bindings shape, never on mainnet', async () => {
    const { seen } = await connect('regtest', ANVIL, async () => 'online')
    expect(seen.calls).toEqual([ANVIL])
    expect((await connect('mainnet', ANVIL, async () => 'online')).seen.calls).toEqual([{}])
  })

  it('enables BFA and its EVM chains on mainnet only when asked, never IFA', async () => {
    const off = await connect('mainnet', ANVIL, async () => 'online')
    expect([off.seen.schemas, off.seen.reckless, off.seen.calls]).toEqual([['Nia'], false, [{}]])
    const on = await connect('mainnet', ANVIL, async () => 'online', { allowBfaOnMainnet: true })
    expect([on.seen.schemas, on.seen.reckless, on.seen.calls]).toEqual([['Nia', 'Bfa'], true, [ANVIL]])
    const test = await connect('regtest', undefined, async () => 'online', { allowBfaOnMainnet: true })
    expect([test.seen.schemas, test.seen.reckless]).toEqual([['Nia', 'Ifa', 'Bfa'], false])
  })

  it('drops EVM chains with an invalid id or lock window', async () => {
    const { seen } = await connect(
      'regtest',
      {
        abc: ANVIL['31337'],
        '1': { rpcUrl: 'http://a', minMintLockBlocks: 10, maxMintLockBlocks: 5 },
        '2': { rpcUrl: '', minMintLockBlocks: 1, maxMintLockBlocks: 5 },
      },
      async () => 'online',
    )
    expect(seen.calls).toEqual([{}])
  })

  it('goes online without EVM chains when their endpoint is unusable', async () => {
    const { seen, error } = await connect('regtest', ANVIL, async (opts) => {
      if (opts.evmChains.size) throw 'Invalid EVM RPC URL: connection refused'
      return 'online'
    })
    expect(error).toBeUndefined()
    expect(seen.calls).toEqual([expect.objectContaining({ '31337': expect.anything() }), {}])
  })

  it('does not retry other go-online failures', async () => {
    const { seen, error } = await connect('regtest', ANVIL, async () => {
      throw 'Data is inconsistent (spent bitcoins with another wallet: ["a:0"]). Please check its integrity.'
    })
    expect(seen.calls).toHaveLength(1)
    expect(error).toMatchObject({ code: 'INCONSISTENT' })
  })

  it('lists BFA assets with the other fungible schemas', async () => {
    const adapter = new RgbLibWasmAdapter()
    Object.assign(adapter as any, {
      connected: true,
      network: 'regtest',
      online: {},
      account: {
        getBtcBalance: () => ({ vanilla: { settled: 0, spendable: 0 } }),
        listAssets: () => ({
          nia: [{ assetId: 'rgb:NIA', ticker: 'N', precision: 0, balance: { spendable: 1 } }],
          ifa: [],
          bfa: [{ assetId: 'rgb:BFA', ticker: 'wUSDT', precision: 6, balance: { spendable: 2_000_000 } }],
        }),
      },
    })
    const assets = await adapter.listAssets()
    expect(assets.map((a) => a.id)).toEqual(['BTC', 'rgb:NIA', 'rgb:BFA'])
    expect(assets.find((a) => a.id === 'rgb:BFA')).toMatchObject({ protocol: 'RGB_L1', precision: 6 })
  })
})

describe('RGB on-chain: received BFA mints', () => {
  const adapter = (getReceivedMint?: (id: string) => unknown) => {
    const a = new RgbLibWasmAdapter()
    Object.assign(a as any, { connected: true, online: {}, account: getReceivedMint ? { getReceivedMint } : {} })
    return a
  }

  it('reads a checked mint in the engine shape', async () => {
    const seen: string[] = []
    const a = adapter((id) => {
      seen.push(id)
      return { lockId: 'ab', amount: 100n, beforeBlock: 1500n, evmChainId: 31337n, bridgeContract: '0xb1fa' }
    })
    expect(asRgbMintOperations(a)).toBe(a)
    expect(await a.getReceivedMint('utxob:x')).toEqual({
      lockId: 'ab',
      amount: '100',
      beforeBlock: '1500',
      evmChainId: '31337',
      bridgeContract: '0xb1fa',
    })
    expect(seen).toEqual(['utxob:x'])
  })

  it('is null without a checked mint or without the binding', async () => {
    expect(await adapter(() => null).getReceivedMint('utxob:x')).toBeNull()
    expect(await adapter().getReceivedMint('utxob:x')).toBeNull()
  })
})

describe('RGB on-chain: received mint for an invoice', () => {
  const INVOICE = 'rgb:~/~/~/bc:utxob:mine?expiry=9999999999'
  const OPID = 'aa'.repeat(32)
  const ASSET = 'rgb:BFA-asset'
  const MINT = { opid: OPID.toUpperCase(), lockId: 'CD', amount: 100n, beforeBlock: 1500n, evmChainId: 31337n, bridgeContract: '0xB1FA' }

  type Opts = {
    invoiceData?: Record<string, unknown>
    transfers?: any[]
    mints?: any[]
    refreshFailure?: boolean
    consignment?: Uint8Array | null
    inspection?: any
  }
  const receive = (extra: Record<string, unknown> = {}) => ({
    idx: 7,
    kind: 'ReceiveWitness',
    recipientId: 'utxob:mine',
    invoiceString: INVOICE,
    status: 'WaitingCounterparty',
    txid: null,
    expirationTimestamp: 9999999999n,
    ...extra,
  })
  const inspection = (assetId = ASSET, opid = OPID) => ({
    assetId,
    witnesses: [{ operations: [{ assetId, transitions: [{ type: 'Mint', opid }] }] }],
  })

  const setup = (o: Opts = {}) => {
    const calls: Record<string, unknown[]> = {}
    const note = (k: string, v: unknown) => (calls[k] ??= []).push(v)
    const a = new RgbLibWasmAdapter()
    Object.assign(a as any, {
      connected: true,
      online: {},
      network: 'regtest',
      rgbNetwork: 'Regtest',
      wasmModule: {
        Invoice: function (s: string) {
          if (!s.startsWith('rgb:')) throw new Error('bad')
          return {
            invoiceData: () => ({ recipientId: 'utxob:mine', assetId: null, network: 'Regtest', expirationTimestamp: 9999999999n, ...o.invoiceData }),
          }
        },
        inspectConsignment: (bytes: Uint8Array, filter: unknown) => {
          note('inspect', filter)
          return o.inspection ?? inspection()
        },
      },
      account: {
        listTransfers: async (filter: unknown) => {
          note('list', filter)
          return o.transfers ?? [receive()]
        },
        refresh: async (...args: unknown[]) => {
          note('refresh', args)
          return new Map(o.refreshFailure ? [[7, { updatedStatus: null, failure: new Error('x') }]] : [])
        },
        getReceivedMint: async (id: string) => {
          note('mint', id)
          return o.mints ?? [MINT]
        },
        getConsignment: async (idx: number) => {
          note('consignment', idx)
          return o.consignment === undefined ? new Uint8Array([1]) : o.consignment
        },
      },
    })
    return { a, calls }
  }

  it('returns the receipt with the asset from the inspected consignment', async () => {
    const { a, calls } = setup()
    expect(await a.getReceivedMintForInvoice(INVOICE)).toEqual({
      invoice: INVOICE,
      recipientId: 'utxob:mine',
      assetId: ASSET,
      network: 'regtest',
      opid: OPID,
      lockId: 'cd',
      amount: '100',
      beforeBlock: '1500',
      evmChainId: '31337',
      bridgeContract: '0xb1fa',
    })
    expect(calls.consignment).toEqual([7])
    expect(calls.inspect).toEqual(['Terminals'])
    expect((calls.refresh[0] as unknown[])[2]).toEqual([{ status: 'WaitingCounterparty', incoming: true }])
  })

  it('adds the txid once the receive is linked to it', async () => {
    const { a } = setup({ transfers: [receive({ txid: 'AB'.repeat(32) })] })
    expect((await a.getReceivedMintForInvoice(INVOICE))?.txid).toBe('ab'.repeat(32))
  })

  it('is null while no checked mint is ready', async () => {
    const { a, calls } = setup({ mints: [] })
    expect(await a.getReceivedMintForInvoice(INVOICE)).toBeNull()
    expect(calls.consignment).toBeUndefined()
  })

  it('rejects an invoice this wallet did not issue, even with its recipient id', async () => {
    const { a, calls } = setup({ transfers: [receive({ invoiceString: 'rgb:other' })] })
    await expect(a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(calls.mint).toBeUndefined()
  })

  it('rejects malformed and other-network invoices', async () => {
    await expect(setup().a.getReceivedMintForInvoice('nope')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(setup().a.getReceivedMintForInvoice('')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    const other = setup({ invoiceData: { network: 'Mainnet' } })
    await expect(other.a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it('rejects an expired invoice without a mint', async () => {
    const { a } = setup({ mints: [], transfers: [receive({ expirationTimestamp: 1n })] })
    await expect(a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it('rejects a failed receive', async () => {
    await expect(setup({ refreshFailure: true }).a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({
      code: 'TRANSFER_FAILED',
    })
    const failed = setup({ transfers: [receive({ status: 'Failed' })] })
    await expect(failed.a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({ code: 'TRANSFER_FAILED' })
  })

  it('rejects a consignment that does not carry the mint', async () => {
    const { a } = setup({ inspection: inspection(ASSET, 'ff'.repeat(32)) })
    await expect(a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    await expect(setup({ consignment: null }).a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    })
  })

  it('rejects a mint of another asset than the invoice names', async () => {
    const { a } = setup({ invoiceData: { assetId: 'rgb:selected' } })
    await expect(a.getReceivedMintForInvoice(INVOICE)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    const same = setup({ invoiceData: { assetId: ASSET } })
    expect((await same.a.getReceivedMintForInvoice(INVOICE))?.assetId).toBe(ASSET)
  })

  it('reads the bindings array in getReceivedMint, with an empty array as no mint', async () => {
    expect(await setup({ mints: [] }).a.getReceivedMint('utxob:mine')).toBeNull()
    expect(await setup().a.getReceivedMint('utxob:mine')).toEqual({
      lockId: 'cd',
      amount: '100',
      beforeBlock: '1500',
      evmChainId: '31337',
      bridgeContract: '0xb1fa',
    })
  })
})

describe('RGB on-chain: mint receipt capability', () => {
  it('is hidden when the bindings cannot inspect a consignment', async () => {
    const { asRgbMintReceiptOperations } = await import('../src/adapters/IProtocolAdapter')
    registerWdkModule('@utexo/rgb-lib-wasm', () => ({
      init: () => {},
      restoreKeys: () => ({ mnemonic: 'm', masterFingerprint: 'fp', accountXpubVanilla: 'x1', accountXpubColored: 'x2' }),
      Wallet: {
        create: async () => ({
          goOnline: async () => 'online',
          getBtcBalance: async () => ({ vanilla: { settled: 1, spendable: 1 } }),
          sync: async () => {},
          getReceivedMint: () => [],
        }),
      },
    }))
    const a = new RgbLibWasmAdapter()
    await a.connect({ protocol: 'RGB_L1', network: 'regtest', mnemonic: BIP39_TEST_VECTOR_MNEMONIC, indexerUrl: 'http://i' } as any)
    expect(asRgbMintReceiptOperations(a)).toBeNull()
    expect(asRgbMintOperations(a)).toBe(a)
  })
})

describe('RGB on-chain: BFA burns', () => {
  const REASON = 'ab'.repeat(32)
  const TXID = 'CD'.repeat(32)
  const params = { assetId: 'rgb:BFA', amount: '1500', burnReason: REASON, feeRate: 2.1, minConfirmations: 3 }

  const setup = (o: { transfers?: any[]; consignment?: Uint8Array | null } = {}) => {
    const calls: Record<string, unknown[][]> = {}
    const note = (k: string, args: unknown[]) => (calls[k] ??= []).push(args)
    const a = new RgbLibWasmAdapter()
    Object.assign(a as any, {
      connected: true,
      online: { id: 1 },
      network: 'signet',
      account: {
        sync: async () => {},
        refresh: async () => new Map(),
        burnBegin: async (...args: unknown[]) => {
          note('burnBegin', args)
          return { psbt: 'cHNidP8=', batchTransferIdx: null, details: {} }
        },
        signPsbt: async (psbt: string) => {
          note('signPsbt', [psbt])
          return 'signed'
        },
        burnEnd: async (...args: unknown[]) => {
          note('burnEnd', args)
          return { txid: TXID, batchTransferIdx: 4, entropy: 9n }
        },
        listTransfers: async (...args: unknown[]) => {
          note('listTransfers', args)
          return o.transfers ?? [{ idx: 11, kind: 'Burn', txid: TXID.toLowerCase() }]
        },
        getConsignment: async (idx: number) => {
          note('getConsignment', [idx])
          return o.consignment === undefined ? new Uint8Array([1, 2, 3]) : o.consignment
        },
      },
    })
    ;(a as any).flushState = async () => {}
    ;(a as any).inspectRgbPsbt = async (psbt: string) => ({ txid: 't', feeSat: 321, psbt })
    return { a, calls }
  }

  it('burns with a u64 amount, whole fee rate and the commitment, then broadcasts', async () => {
    const { a, calls } = setup()
    expect(asRgbBurnOperations(a)).toBe(a)
    expect(await a.burnRgbAsset(params)).toEqual({ txid: TXID.toLowerCase(), batchTransferIdx: 4 })
    const [online, assetId, amount, reason, feeRate, minConf, dryRun] = calls.burnBegin[0]
    expect([online, assetId, amount, reason, feeRate, minConf, dryRun]).toEqual([
      { id: 1 },
      'rgb:BFA',
      1500n,
      REASON,
      3n,
      3,
      false,
    ])
    expect(calls.signPsbt[0]).toEqual(['cHNidP8='])
    expect(calls.burnEnd[0]).toEqual([{ id: 1 }, 'signed'])
  })

  it('previews without signing or broadcasting', async () => {
    const { a, calls } = setup()
    expect(await a.previewBurnRgbAsset(params)).toMatchObject({ feeSat: 321 })
    expect(calls.burnBegin[0][6]).toBe(true)
    expect(calls.signPsbt).toBeUndefined()
    expect(calls.burnEnd).toBeUndefined()
  })

  it.each([
    { amount: '0' },
    { amount: '01' },
    { amount: '1.5' },
    { amount: 1500 },
    { amount: '18446744073709551616' },
    { burnReason: 'AB'.repeat(32) },
    { burnReason: '0x' + 'ab'.repeat(31) },
    { feeRate: 0 },
    { minConfirmations: 0 },
    { minConfirmations: 256 },
  ])('rejects %o before beginning a burn', async (bad) => {
    const { a, calls } = setup()
    await expect(a.burnRgbAsset({ ...params, ...bad } as any)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(calls.burnBegin).toBeUndefined()
  })

  it('returns the consignment of the burn in that transaction only', async () => {
    const { a, calls } = setup()
    expect(await a.getRgbBurnConsignment({ assetId: 'rgb:BFA', txid: TXID })).toEqual(new Uint8Array([1, 2, 3]))
    expect(calls.listTransfers[0]).toEqual([{ Id: 'rgb:BFA' }, { Txid: TXID.toLowerCase() }])
    expect(calls.getConsignment[0]).toEqual([11])
    const send = setup({ transfers: [{ idx: 12, kind: 'Send', txid: TXID.toLowerCase() }] })
    expect(await send.a.getRgbBurnConsignment({ assetId: 'rgb:BFA', txid: TXID })).toBeNull()
    await expect(setup().a.getRgbBurnConsignment({ assetId: 'rgb:BFA', txid: 'nope' })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    })
  })
})
