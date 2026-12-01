import { describe, it, expect, vi } from 'vitest'
import { RgbLibWasmAdapter } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { rgbListedAssets, rgbListedAsset, rgbUdaToken, RLN_PROFILE } from '../src/adapters/wdk/RgbCore'

const EXPIRATION = Math.floor(Date.now() / 1000) + 86_400
const INVOICES: Record<string, Record<string, unknown>> = {
  'rgb:UDA/blinded': {
    recipientId: 'utxob:u',
    assetId: 'rgb:UDA',
    transportEndpoints: ['rpc://recipient.proxy'],
    publicKey: 'aa'.repeat(32),
    encryption: 'Required',
    expirationTimestamp: BigInt(EXPIRATION),
  },
}
const wasmModule = {
  WasmInvoice: class {
    constructor(private readonly invoice: string) {
      if (!INVOICES[invoice]) throw 'Invalid invoice'
    }
    invoiceData() {
      return INVOICES[this.invoice]
    }
  },
}

const UDA = {
  assetId: 'rgb:UDA',
  ticker: 'ART',
  name: 'Artwork',
  details: 'one of one',
  precision: 0,
  balance: { settled: 1, future: 1, spendable: 1 },
  token: {
    index: 0,
    embeddedMedia: false,
    media: { digest: 'ab'.repeat(32), mime: 'image/png' },
    attachments: { 0: { digest: 'cd'.repeat(32), mime: 'text/plain' } },
    reserves: false,
  },
}
const CFA = {
  assetId: 'rgb:CFA',
  name: 'Cards',
  details: null,
  precision: 0,
  balance: { settled: 10, future: 10, spendable: 10 },
  media: { digest: 'ef'.repeat(32), mime: 'image/jpeg' },
}

function connected(account: Record<string, any>) {
  const adapter = new RgbLibWasmAdapter()
  Object.assign(adapter as any, {
    connected: true,
    account: {
      sync: async () => {},
      refresh: async () => new Map(),
      getBtcBalance: async () => ({ vanilla: { settled: 0, spendable: 0, future: 0 }, colored: {} }),
      flush: async () => {},
      ...account,
    },
    online: { _online: true },
    network: 'regtest',
    transportEndpoints: ['rpc://proxy.example'],
    wasmModule,
  })
  return adapter
}

describe('RGB collectibles (UDA/CFA)', () => {
  it('tags every listed asset with its schema', () => {
    const listed = rgbListedAssets({ nia: [{ asset_id: 'n' }], uda: [UDA], cfa: [CFA], ifa: null })
    expect(listed.map((a) => a.schema)).toEqual(['Nia', 'Uda', 'Cfa'])
  })

  it('maps a UDA with its token and a CFA with its media', () => {
    const norm = (a: any) => ({ ...a, asset_id: a.assetId })
    const uda = rgbListedAsset(UDA, 'Uda', RLN_PROFILE, norm)
    expect(uda.ticker).toBe('ART')
    expect(uda.metadata).toMatchObject({
      schema: 'Uda',
      collectible: true,
      details: 'one of one',
      token: {
        media: { digest: 'ab'.repeat(32), mime: 'image/png' },
        attachments: { 0: { digest: 'cd'.repeat(32), mime: 'text/plain' } },
      },
    })
    const cfa = rgbListedAsset(CFA, 'Cfa', RLN_PROFILE, norm)
    expect(cfa.metadata).toMatchObject({ schema: 'Cfa', collectible: true, media: { mime: 'image/jpeg' } })
    expect(cfa.metadata?.token).toBeUndefined()
  })

  it('reads token attachments from a Map and snake_case fields', () => {
    const token = rgbUdaToken({
      index: 0,
      embedded_media: true,
      attachments: new Map([[1, { digest: '01'.repeat(32), mime: 'image/gif' }]]),
    })
    expect(token).toMatchObject({ embeddedMedia: true, attachments: { 1: { mime: 'image/gif' } } })
  })

  it('lists UDA and CFA assets next to fungible ones', async () => {
    const adapter = connected({ listAssets: async () => ({ nia: [], uda: [UDA], cfa: [CFA] }) })
    const assets = await adapter.listAssets()
    expect(assets.map((a) => a.id)).toEqual(['BTC', 'rgb:UDA', 'rgb:CFA'])
  })

  it('issues a UDA with media and attachments through the wasm binding', async () => {
    const issueAssetUda = vi.fn(async () => UDA)
    const adapter = connected({ issueAssetUda })
    const media = { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }
    const asset = await adapter.issueAssetUda({ ticker: 'ART', name: 'Artwork', details: 'one of one', media })
    expect(issueAssetUda).toHaveBeenCalledWith('ART', 'Artwork', 'one of one', 0, media, [])
    expect(asset.id).toBe('rgb:UDA')
    expect(asset.metadata?.schema).toBe('Uda')
  })

  it('refuses bad media and builds without the binding', async () => {
    const adapter = connected({ issueAssetUda: vi.fn() })
    await expect(
      adapter.issueAssetUda({ ticker: 'A', name: 'A', media: { bytes: new Uint8Array(), mime: 'image/png' } }),
    ).rejects.toThrow('non-empty')
    await expect(
      adapter.issueAssetUda({ ticker: 'A', name: 'A', media: { bytes: new Uint8Array([1]), mime: 'png' } }),
    ).rejects.toThrow('Invalid media type')
    await expect(connected({}).issueAssetCfa({ name: 'C', amounts: [1] })).rejects.toThrow('not available')
  })

  it('issues a CFA and rejects non-integer amounts', async () => {
    const issueAssetCfa = vi.fn(async () => CFA)
    const adapter = connected({ issueAssetCfa })
    await expect(adapter.issueAssetCfa({ name: 'Cards', amounts: [1.5] })).rejects.toThrow('positive safe integers')
    const asset = await adapter.issueAssetCfa({ name: 'Cards', amounts: [10] })
    expect(issueAssetCfa).toHaveBeenCalledWith('Cards', null, 0, [10], null)
    expect(asset.metadata).toMatchObject({ schema: 'Cfa', media: { mime: 'image/jpeg' } })
  })

  it('sends a UDA as a NonFungible assignment and only as a whole token', async () => {
    const seen: any = {}
    const adapter = connected({
      getAssetMetadata: async () => ({ assetSchema: 'Uda' }),
      sendBegin: async (_o: any, map: any) => {
        seen.map = map
        return { psbt: 'unsigned' }
      },
      signPsbt: (p: string) => `signed:${p}`,
      sendEnd: async () => ({ txid: 'sent' }),
    })
    await expect(adapter.sendAsset({ token: 'rgb:UDA', recipient: 'rgb:UDA/blinded', amount: 2 })).rejects.toThrow(
      'single token',
    )
    await adapter.sendAsset({ token: 'rgb:UDA', recipient: 'rgb:UDA/blinded', amount: 1 })
    expect(seen.map['rgb:UDA'][0].assignment).toBe('NonFungible')
    // the generic amount assignment a send form passes
    await adapter.sendAsset({
      token: 'rgb:UDA',
      recipient: 'rgb:UDA/blinded',
      amount: 1,
      assignment: { type: 'Fungible', value: 1 },
    })
    expect(seen.map['rgb:UDA'][0].assignment).toBe('NonFungible')
    await expect(
      adapter.sendAsset({
        token: 'rgb:UDA',
        recipient: 'rgb:UDA/blinded',
        amount: 1,
        assignment: { type: 'InflationRight', value: 1 },
      }),
    ).rejects.toThrow('Unsupported RGB-L1 assignment type')
  })

  it('asks for a NonFungible assignment when receiving a known UDA', async () => {
    const blindReceive = vi.fn(async () => ({ invoice: 'rgb:inv', recipientId: 'utxob:r' }))
    const adapter = connected({ getAssetMetadata: async () => ({ assetSchema: 'Uda' }), blindReceive })
    await adapter.createInvoice({ asset: 'rgb:UDA', assetAmount: 1 } as any)
    expect((blindReceive.mock.calls[0] as unknown[])[2]).toBe('NonFungible')
  })

  it('returns stored media bytes, or null without the binding', async () => {
    const bytes = new Uint8Array([9])
    expect(await connected({ getMedia: async () => bytes }).getAssetMedia('ab')).toBe(bytes)
    expect(await connected({}).getAssetMedia('ab')).toBeNull()
  })
})

describe('RGB collectible metadata', () => {
  it('takes a CFA media from the listing when the metadata has none', async () => {
    const adapter = new RgbLibWasmAdapter()
    Object.assign(adapter as any, {
      connected: true,
      account: {
        getAssetMetadata: async () => ({ assetSchema: 'Cfa', name: 'Cards', precision: 0 }),
        listAssets: async () => ({ cfa: [CFA] }),
      },
    })
    const meta = await adapter.getAssetMetadata('rgb:CFA')
    expect(meta.media).toEqual({ digest: 'ef'.repeat(32), mime: 'image/jpeg' })
  })
})
