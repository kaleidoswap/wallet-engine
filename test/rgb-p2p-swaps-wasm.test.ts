import { describe, it, expect, vi } from 'vitest'
import { base64, hex } from '@scure/base'
import { OutScript, Address } from '@scure/btc-signer'
import { RgbLibWasmAdapter } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { asRgbP2pSwapOperations } from '../src/adapters/IProtocolAdapter'
import { P2P_SWAP_METHODS, psbtHex, toP2pBuy, toP2pSale } from '../src/adapters/wdk/rgbP2pSwaps'

const ASSET = 'rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd'
const OTHER = 'rgb:other'
const SEAL_TXID = 'aa'.repeat(32)
const SEAL = `${SEAL_TXID}:1`
const SWAP_TXID = 'cc'.repeat(32)
const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef }
const PAYOUT_SCRIPT = '5120' + '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const PAYOUT_ADDRESS = Address(REGTEST).encode(OutScript.decode(hex.decode(PAYOUT_SCRIPT)))
const PSBT_B64 = 'cHNidP8BAA=='
const PSBT_HEX = hex.encode(base64.decode(PSBT_B64))
const NOW = Math.floor(Date.now() / 1000)

function invoiceData(over: Record<string, unknown> = {}) {
  return {
    recipientId: 'bcrt:utxob:buyer',
    assetId: null,
    transportEndpoints: ['rpcs://proxy.buyer/json-rpc'],
    publicKey: 'ab'.repeat(32),
    encryption: 'Required',
    expirationTimestamp: NOW + 7200,
    ...over,
  }
}

function connected(account: Record<string, any>, invoice = invoiceData()) {
  const adapter = new RgbLibWasmAdapter()
  Object.assign(adapter as any, {
    connected: true,
    account: {
      flush: async () => {},
      sync: async () => {},
      refresh: async () => ({}),
      ...account,
    },
    online: { _online: true },
    network: 'regtest',
    rgbNetwork: 'Regtest',
    indexerUrl: 'https://esplora.example',
    transportEndpoints: ['rpcs://proxy.seller/json-rpc'],
    wasmModule: {
      WasmInvoice: class {
        invoiceData() {
          return invoice
        }
      },
    },
  })
  ;(adapter as any).refreshBalances = vi.fn(async () => {})
  return adapter
}

const RAW_SALE = {
  txid: SWAP_TXID,
  sealOutpoint: SEAL,
  assetId: ASSET,
  amount: 300n,
  sealAmount: 300n,
  priceSats: 20000n,
  payoutScript: PAYOUT_SCRIPT,
  recipientId: 'bcrt:utxob:buyer',
  colouredPsbt: PSBT_B64,
  makerSignedPsbt: PSBT_B64,
  stage: 'Published',
  createdAt: 1700000000,
}

describe('interactive swap helpers', () => {
  it('maps a sale and turns its PSBTs into hex', () => {
    const s = toP2pSale(RAW_SALE)
    expect(s.stage).toBe('signed')
    expect(s.amount).toBe('300')
    expect(s.colouredPsbtHex).toBe(PSBT_HEX)
    expect(s.makerSignedPsbtHex).toBe(PSBT_HEX)
    expect(toP2pSale({ ...RAW_SALE, stage: 'Coloured', makerSignedPsbt: null }).makerSignedPsbtHex).toBeUndefined()
  })

  it('keeps hex PSBTs as they are', () => {
    expect(psbtHex(PSBT_HEX.toUpperCase())).toBe(PSBT_HEX)
    expect(psbtHex(PSBT_B64)).toBe(PSBT_HEX)
  })

  it('maps a held receive', () => {
    const b = toP2pBuy({
      recipientId: 'r',
      amount: 300n,
      buyerPsbtHash: 'ff',
      accepted: false,
      received: { txid: SWAP_TXID, assetId: ASSET, amount: 300n },
      createdAt: 1,
    })
    expect(b.signed).toBe(true)
    expect(b.received).toEqual({ txid: SWAP_TXID, assetId: ASSET, amount: '300' })
  })
})

describe('RgbLibWasmAdapter interactive swaps', () => {
  it('hides the methods when the wasm build lacks them', () => {
    const adapter = connected({})
    ;(adapter as any).exposeP2pSwapOperations(false)
    expect(asRgbP2pSwapOperations(adapter)).toBeNull()
    for (const m of P2P_SWAP_METHODS) expect((adapter as any)[m]).toBeUndefined()
    ;(adapter as any).exposeP2pSwapOperations(true)
    expect(asRgbP2pSwapOperations(adapter)).not.toBeNull()
  })

  it('lists the smallest output holding only the asset, at least the amount when partial', async () => {
    const f = (v: number) => ({ Fungible: v })
    const unspents = [
      { utxo: { outpoint: `${'01'.repeat(32)}:0`, btcAmount: 1000 }, rgbAllocations: [{ assetId: ASSET, assignment: f(500), settled: true }] },
      { utxo: { outpoint: SEAL, btcAmount: 1000 }, rgbAllocations: [{ assetId: ASSET, assignment: f(400), settled: true }] },
      { utxo: { outpoint: `${'02'.repeat(32)}:0`, btcAmount: 1000 }, rgbAllocations: [{ assetId: OTHER, assignment: f(300), settled: true }] },
    ]
    const adapter = connected({
      swapSaleBegin: async () => RAW_SALE,
      reservedOutpoints: async () => [],
      listUnspents: async () => unspents,
      getAddress: async () => PAYOUT_ADDRESS,
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ vout: [{}, { scriptpubkey: '5120' + '11'.repeat(32) }] })),
    )
    const l = await adapter.p2pListable({ assetId: ASSET, amount: 300, partial: true })
    expect(l).toMatchObject({ sealTxid: SEAL_TXID, sealVout: 1, sealAmount: '400', sellerAddress: PAYOUT_ADDRESS })
    expect(l.sealScriptPubKey).toBe('5120' + '11'.repeat(32))
    await expect(adapter.p2pListable({ assetId: ASSET, amount: 300 })).rejects.toThrow(/exactly 300/)
    fetchMock.mockRestore()
  })

  it('colours a sale from the buyer invoice, ending the operation before the invoice', async () => {
    const calls: any[] = []
    const adapter = connected({
      swapSaleBegin: async (...a: any[]) => {
        calls.push(a)
        return { ...RAW_SALE, stage: 'Coloured' }
      },
    })
    const sale = await adapter.beginP2pSale({
      assetId: ASSET,
      amount: 300,
      priceSats: 20000,
      sealOutpoint: SEAL,
      payoutAddress: PAYOUT_ADDRESS,
      invoice: 'rgb:inv',
      draftPsbt: PSBT_B64,
    })
    expect(sale.stage).toBe('coloured')
    const [, recipient, asset, amount, draft, seal, payout, price, partial, , expiration, sender] = calls[0]
    expect(recipient).toMatchObject({ recipientId: 'bcrt:utxob:buyer', assignment: { Fungible: 300 }, witnessData: null })
    expect([asset, amount, draft, seal, payout, price, partial]).toEqual([
      ASSET,
      '300',
      PSBT_HEX,
      SEAL,
      PAYOUT_SCRIPT,
      '20000',
      false,
    ])
    expect(Number(expiration)).toBeLessThanOrEqual(NOW + 7200 - 600)
    expect(sender).toBe('rpcs://proxy.seller/json-rpc')
  })

  it('refuses an invoice for another asset', async () => {
    const adapter = connected({ swapSaleBegin: async () => RAW_SALE }, invoiceData({ assetId: OTHER }))
    await expect(
      adapter.beginP2pSale({
        assetId: ASSET,
        amount: 300,
        priceSats: 20000,
        sealOutpoint: SEAL,
        payoutAddress: PAYOUT_ADDRESS,
        invoice: 'rgb:inv',
        draftPsbt: PSBT_B64,
      }),
    ).rejects.toMatchObject({ code: 'SWAP_MISMATCH' })
  })

  it('maps engine check failures to SWAP_MISMATCH', async () => {
    const adapter = connected({
      swapSaleBegin: async () => {
        throw new Error('Swap refused: the draft pays 1 sats to the seller, the price is 20000')
      },
    })
    await expect(
      adapter.beginP2pSale({
        assetId: ASSET,
        amount: 300,
        priceSats: 20000,
        sealOutpoint: SEAL,
        payoutAddress: PAYOUT_ADDRESS,
        invoice: 'rgb:inv',
        draftPsbt: PSBT_B64,
      }),
    ).rejects.toMatchObject({ code: 'SWAP_MISMATCH', message: expect.stringMatching(/^the draft pays/) })
  })

  it('passes the buyer PSBT on as received to the commitment', async () => {
    const calls: any[] = []
    const adapter = connected({
      swapSaleBegin: async () => RAW_SALE,
      swapSaleCommit: async (...a: any[]) => {
        calls.push(a)
        return { commitment: 'c0', proxyTransferId: 'p', senderPublicKey: 'k', txid: SWAP_TXID, buyerSignedPsbtHash: 'h' }
      },
    })
    const c = await adapter.commitP2pSale({ txid: SWAP_TXID, buyerSignedPsbt: ` ${PSBT_HEX}\n` })
    expect(calls[0][2]).toBe(PSBT_HEX)
    expect(c).toEqual({ commitment: 'c0', proxyTransferId: 'p', senderPublicKey: 'k', txid: SWAP_TXID, buyerSignedPsbtHash: 'h' })
  })

  it('drafts a buy with a held receive and enforces the spend limit, releasing on failure', async () => {
    const calls: any[] = []
    const account = {
      swapSaleBegin: async () => RAW_SALE,
      blindReceive: async (...a: any[]) => {
        calls.push(['receive', ...a])
        return { invoice: 'rgb:inv', recipientId: 'bcrt:utxob:buyer' }
      },
      swapBuyHold: async (rid: string) => calls.push(['hold', rid]),
      swapBuyDraft: async (...a: any[]) => {
        calls.push(['draft', ...a])
        return { psbt: PSBT_B64, feeSats: 300n, netSpendSats: 21300n }
      },
      swapBuyCancel: async (_o: unknown, rid: string) => calls.push(['cancel', rid]),
      getAssetBalance: async () => {
        throw new Error('Asset not found')
      },
    }
    const adapter = connected(account)
    const seller = { sealTxid: SEAL_TXID, sealVout: 1, address: PAYOUT_ADDRESS }
    const buy = await adapter.beginP2pBuy({
      assetId: ASSET,
      amount: 300,
      priceSats: 20000,
      seller,
      partial: true,
      sealAmount: 500,
      maxBtcSpend: 22000,
    })
    expect(buy).toEqual({
      invoice: 'rgb:inv',
      recipientId: 'bcrt:utxob:buyer',
      draftPsbtHex: PSBT_HEX,
      feeSats: '300',
      netSpendSats: '21300',
    })
    const draft = calls.find((c) => c[0] === 'draft')
    expect(draft.slice(2, 9)).toEqual(['bcrt:utxob:buyer', ASSET, '300', SEAL, PAYOUT_SCRIPT, '20000', '600'])
    expect(calls.map((c) => c[0])).toEqual(['receive', 'hold', 'draft'])
    // an unknown asset: an any-asset invoice, the engine checks the asset before signing
    expect(calls[0][2]).toBeNull()

    calls.length = 0
    await expect(
      adapter.beginP2pBuy({ assetId: ASSET, amount: 300, priceSats: 20000, seller, maxBtcSpend: 21000 }),
    ).rejects.toMatchObject({ code: 'SPEND_LIMIT_EXCEEDED' })
    expect(calls.map((c) => c[0])).toEqual(['receive', 'hold', 'draft', 'cancel'])
    // a whole lot pays nothing back to the seal
    expect(calls[2][8]).toBe('0')
  })

  it('signs only once the seller transfer arrived', async () => {
    let info: unknown = undefined
    const adapter = connected({
      swapSaleBegin: async () => RAW_SALE,
      swapReceiveInfo: async () => info,
      swapBuySign: async (_rid: string, psbt: string) => ({ psbt: PSBT_B64, txid: SWAP_TXID, hash: 'h', got: psbt }),
    })
    await expect(adapter.signP2pBuy({ recipientId: 'r', colouredPsbt: PSBT_B64 })).rejects.toMatchObject({
      code: 'NOT_READY',
    })
    expect((adapter as any).refreshBalances).toHaveBeenCalled()
    info = { txid: SWAP_TXID }
    expect(await adapter.signP2pBuy({ recipientId: 'r', colouredPsbt: PSBT_B64 })).toEqual({
      buyerSignedPsbtHex: PSBT_HEX,
      txid: SWAP_TXID,
      buyerSignedPsbtHash: 'h',
    })
  })

  it('accepts only a commitment the engine verifies, then refreshes', async () => {
    const adapter = connected({
      swapSaleBegin: async () => RAW_SALE,
      swapBuyCommitCheck: async (_rid: string, c: string) => {
        if (c !== 'good') throw new Error("Swap refused: the seller's commitment does not verify")
        return { txid: SWAP_TXID, accepted: true }
      },
    })
    await expect(adapter.acceptP2pBuy({ recipientId: 'r', commitment: 'bad' })).rejects.toMatchObject({
      code: 'SWAP_MISMATCH',
    })
    expect((adapter as any).refreshBalances).not.toHaveBeenCalled()
    expect(await adapter.acceptP2pBuy({ recipientId: 'r', commitment: ' good ' })).toEqual({
      status: 'accepted',
      txid: SWAP_TXID,
    })
    expect((adapter as any).refreshBalances).toHaveBeenCalledTimes(1)
  })
})
