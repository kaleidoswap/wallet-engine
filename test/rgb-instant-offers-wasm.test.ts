import { describe, it, expect, vi } from 'vitest'
import { hex } from '@scure/base'
import { OutScript, Address } from '@scure/btc-signer'
import { RgbLibWasmAdapter } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { asRgbInstantOfferOperations } from '../src/adapters/IProtocolAdapter'
import { normalizeListing, soleSettledAmount, toInstantOffer } from '../src/adapters/wdk/rgbInstantOffers'

const ASSET = 'rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd'
const OTHER = 'rgb:other'
const TEMPLATE_TXID = 'bb'.repeat(32)
const SELLER_OP = `${'aa'.repeat(32)}:1`
const REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef }
const PAYOUT_SCRIPT = '5120' + '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const PAYOUT_ADDRESS = Address(REGTEST).encode(OutScript.decode(hex.decode(PAYOUT_SCRIPT)))
const FEE_SCRIPT = '5120' + 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
const FEE_ADDRESS = Address(REGTEST).encode(OutScript.decode(hex.decode(FEE_SCRIPT)))

const checkConsignment = vi.fn()
const WASM = {
  psbtUnsignedTxHex: () => 'TEMPLATE_HEX',
  checkPresignedConsignment: (...a: any[]) => checkConsignment(...a),
}

function connected(account: Record<string, any>) {
  const adapter = new RgbLibWasmAdapter()
  Object.assign(adapter as any, {
    connected: true,
    account: { flush: async () => {}, ...account },
    online: { _online: true },
    network: 'regtest',
    rgbNetwork: 'Regtest',
    transportEndpoints: ['rpcs://proxy.example/json-rpc'],
    wasmModule: WASM,
  })
  return adapter
}

const RAW_OFFER = {
  sellerOutpoint: SELLER_OP,
  assetId: ASSET,
  amount: 300,
  priceSats: 20000,
  sellerSats: 1000,
  payoutScript: PAYOUT_SCRIPT,
  payoutSats: 21000,
  templateTxid: TEMPLATE_TXID,
  psbt: 'cHNidP8=',
  consignment: 'AAEC',
  createdAt: 1700000000,
  status: 'Open',
  spendingTxid: null,
}

const LISTING = {
  psbt: 'cHNidP8=',
  consignment: 'AAEC',
  templateTxid: TEMPLATE_TXID,
  sellerOutpoint: { txid: 'aa'.repeat(32), vout: 1 },
}
const TERMS = { assetId: ASSET, amount: '300', priceSats: '20000' }

function buyerAccount(calls: any[], over: Record<string, any> = {}) {
  return {
    checkPresignedListing: async (psbt: string) => {
      calls.push(['check', psbt])
      return { priceSats: 20000, sellerOutpoint: SELLER_OP, templateTxid: TEMPLATE_TXID, payoutScript: PAYOUT_SCRIPT }
    },
    saveNewAsset: async (...a: any[]) => calls.push(['save', ...a]),
    witnessReceive: async (...a: any[]) => {
      calls.push(['receive', ...a])
      return { invoice: 'rgb:inv', recipientId: 'wvout:buyer', batchTransferIdx: 7 }
    },
    presignedBuyBegin: async (...a: any[]) => {
      calls.push(['begin', ...a])
      return { psbt: 'BUY_PSBT', txid: 'cc'.repeat(32), priceSats: 20000, payoutScript: PAYOUT_SCRIPT, feeSats: 300, netSpendSats: 20300 }
    },
    signPsbt: async (p: string) => {
      calls.push(['sign', p])
      return 'SIGNED'
    },
    presignedBuyEnd: async (...a: any[]) => {
      calls.push(['end', ...a])
      return { batchTransferIdx: 7, status: 'WaitingConfirmations', txid: 'cc'.repeat(32), broadcast: a[5] }
    },
    failTransfers: async (...a: any[]) => {
      calls.push(['fail', ...a])
      return true
    },
    abortPendingVanillaTx: async (txid: string) => calls.push(['release', txid]),
    presignSale: async () => RAW_OFFER,
    ...over,
  }
}

describe('instant offer helpers', () => {
  it('maps an rgb-lib offer to the v1 package', () => {
    const o = toInstantOffer({ ...RAW_OFFER, amount: 300n, status: 'Sold', spendingTxid: 'dd'.repeat(32) })
    expect(o.offerId).toBe(SELLER_OP)
    expect(o.stage).toBe('sold')
    expect(o.txid).toBe('dd'.repeat(32))
    expect(o.listing.media).toEqual({})
    expect(toInstantOffer({ ...RAW_OFFER, media: { d: 'eA==' } }).listing.media).toEqual({ d: 'eA==' })
    expect(o.listing).toMatchObject({
      version: 1,
      transferId: SELLER_OP,
      amount: '300',
      priceSats: '20000',
      sellerOutpoint: { txid: 'aa'.repeat(32), vout: 1 },
      sellerInputIndex: 1,
      sellerPayoutVout: 1,
      receiverVout: 2,
    })
  })

  it('accepts both listing shapes and checks them against the displayed terms', () => {
    expect(normalizeListing(LISTING, TERMS).sellerOutpoint).toBe(SELLER_OP)
    const pkg = toInstantOffer(RAW_OFFER).listing
    expect(normalizeListing(pkg, TERMS).amount).toBe('300')
    expect(() => normalizeListing({ ...pkg, priceSats: '19999' }, TERMS)).toThrow(/another price/)
    expect(() => normalizeListing({ ...pkg, amount: '301' }, TERMS)).toThrow(/another amount/)
    expect(() => normalizeListing({ ...pkg, assetId: OTHER }, TERMS)).toThrow(/another asset/)
    expect(() => normalizeListing({ ...pkg, receiverVout: 3 } as any, TERMS)).toThrow(/shared layout/)
    expect(() => normalizeListing({ ...LISTING, sellerOutpoint: 'nope' }, TERMS)).toThrow(/seller outpoint/)
    expect(() => normalizeListing(LISTING, { ...TERMS, amount: '0' })).toThrow(/Invalid amount/)
  })

  it('counts an output as listable only when it holds one settled asset', () => {
    const f = (v: number) => ({ Fungible: v })
    expect(soleSettledAmount([{ asset_id: ASSET, assignment: f(5), settled: true }], ASSET)).toBe(5n)
    expect(
      soleSettledAmount(
        [
          { asset_id: ASSET, assignment: f(5), settled: true },
          { asset_id: OTHER, assignment: f(1), settled: true },
        ],
        ASSET,
      ),
    ).toBeNull()
    expect(soleSettledAmount([{ asset_id: ASSET, assignment: f(5), settled: false }], ASSET)).toBeNull()
    expect(soleSettledAmount([], ASSET)).toBeNull()
  })
})

describe('RgbLibWasmAdapter instant offers', () => {
  it('is reachable through asRgbInstantOfferOperations', () => {
    expect(asRgbInstantOfferOperations(new RgbLibWasmAdapter())).not.toBeNull()
  })

  it('refuses on a build without the bindings', async () => {
    const adapter = connected({})
    await expect(adapter.listInstantOffers()).rejects.toMatchObject({ code: 'NOT_SUPPORTED' })
    await expect(adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })).rejects.toMatchObject({
      code: 'NOT_SUPPORTED',
    })
  })

  it('lists the ready output holding exactly the amount, paid to a vanilla address', async () => {
    const presignSale = vi.fn(async () => RAW_OFFER)
    const adapter = connected({
      getAssetBalance: async () => ({ spendable: 500 }),
      reservedOutpoints: async () => [`${'ee'.repeat(32)}:0`],
      listUnspents: async () => [
        { utxo: { outpoint: `${'ee'.repeat(32)}:0` }, rgbAllocations: [{ assetId: ASSET, assignment: { Fungible: 300 }, settled: true }] },
        { utxo: { outpoint: `${'ff'.repeat(32)}:0` }, rgbAllocations: [{ assetId: ASSET, assignment: { Fungible: 200 }, settled: true }] },
        { utxo: { outpoint: SELLER_OP }, rgbAllocations: [{ assetId: ASSET, assignment: { Fungible: 300 }, settled: true }] },
      ],
      getAddress: async () => PAYOUT_ADDRESS,
      presignSale,
    })
    const capacity = await adapter.getInstantOfferCapacity({ assetId: ASSET })
    expect(capacity.spendable).toBe('500')
    expect(capacity.ready.map((r) => r.outpoint)).toEqual([`${'ff'.repeat(32)}:0`, SELLER_OP])
    const offer = await adapter.createInstantOffer({ assetId: ASSET, amount: 300, priceSats: '20000' })
    expect(presignSale).toHaveBeenCalledWith({ _online: true }, ASSET, '300', SELLER_OP, PAYOUT_SCRIPT, '20000')
    expect(offer.stage).toBe('ready')
    await expect(adapter.createInstantOffer({ assetId: ASSET, amount: 7, priceSats: 1 })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    })
  })

  it('cancels by moving the listed output only, then restores the reserved list', async () => {
    const reservations: string[][] = []
    const otherOp = `${'ff'.repeat(32)}:0`
    const manualOp = `${'99'.repeat(32)}:3`
    const adapter = connected({
      getPresignedOffer: async () => RAW_OFFER,
      cancelPresignedOffer: vi.fn(async () => ({ ...RAW_OFFER, status: 'Cancelling' })),
      listPresignedOffers: async () => [RAW_OFFER],
      reservedOutpoints: async () => [SELLER_OP, manualOp],
      setReservedOutpoints: async (list: string[]) => reservations.push(list),
      listUnspents: async () => [
        { utxo: { outpoint: SELLER_OP }, rgbAllocations: [{ assetId: ASSET, assignment: { Fungible: 300 }, settled: true }] },
        { utxo: { outpoint: otherOp }, rgbAllocations: [{ assetId: ASSET, assignment: { Fungible: 5 }, settled: true }] },
      ],
      witnessReceive: async () => ({ invoice: 'rgb:self', recipientId: 'wvout:self' }),
    })
    const sendAsset = vi.fn(async () => ({ txid: 'ab'.repeat(32) }))
    ;(adapter as any).sendAsset = sendAsset
    expect(await adapter.cancelInstantOffer({ offerId: SELLER_OP })).toEqual({ txid: 'ab'.repeat(32) })
    expect(reservations).toEqual([[manualOp, otherOp], [manualOp]])
    expect(sendAsset).toHaveBeenCalledWith(expect.objectContaining({ token: ASSET, amount: 300, invoice: 'rgb:self', donation: true }))
  })

  it('moves the tokens onto their own output with a send broadcast at once', async () => {
    const adapter = connected({
      presignSale: async () => RAW_OFFER,
      witnessReceive: async () => ({ invoice: 'rgb:self', recipientId: 'wvout:self' }),
    })
    const sendAsset = vi.fn(async () => ({ txid: 'cd'.repeat(32) }))
    ;(adapter as any).sendAsset = sendAsset
    expect(await adapter.prepareInstantOfferOutput({ assetId: ASSET, amount: '300' })).toEqual({
      txid: 'cd'.repeat(32),
      recipientId: 'wvout:self',
    })
    expect(sendAsset).toHaveBeenCalledWith(
      expect.objectContaining({ token: ASSET, amount: 300, recipient: 'rgb:self', donation: true }),
    )
  })

  it('buys: checks, begins, then signs only the PSBT it built', async () => {
    const calls: any[] = []
    const adapter = connected(buyerAccount(calls))
    const purchase = await adapter.beginInstantOfferPurchase({
      listing: LISTING,
      offer: TERMS,
      maxBtcSpend: 25000,
      marketFee: { address: FEE_ADDRESS, sats: 1000 },
      feeRate: 2,
    })
    expect(purchase).toMatchObject({
      purchaseId: 'cc'.repeat(32),
      netSpendSats: 20300,
      feeSats: 300,
      marketFeeSats: 1000,
      payoutAddress: PAYOUT_ADDRESS,
      minConfirmations: 3,
    })
    expect(checkConsignment).toHaveBeenLastCalledWith(new Uint8Array([0, 1, 2]), 'TEMPLATE_HEX', ASSET, '300', 'Regtest')
    expect(calls.findIndex((c) => c[0] === 'save')).toBeGreaterThan(-1)
    const begin = calls.find((c) => c[0] === 'begin')
    expect(begin.slice(2, 8)).toEqual(['cHNidP8=', new Uint8Array([0, 1, 2]), ASSET, '300', 'wvout:buyer', 2n])
    expect(begin[8]).toEqual([{ script: FEE_SCRIPT, sats: 1000 }])
    expect(begin[9]).toEqual({})
    const receive = calls.find((c) => c[0] === 'receive')
    expect(receive.slice(2, 5)).toEqual([ASSET, { Fungible: 300 }, 'Whatever'])
    expect(receive[7]).toBe(3)

    const done = await adapter.completeInstantOfferPurchase({ purchaseId: purchase.purchaseId })
    expect(done).toEqual({ txid: 'cc'.repeat(32) })
    expect(calls.find((c) => c[0] === 'sign')).toEqual(['sign', 'BUY_PSBT'])
    expect(calls.find((c) => c[0] === 'end').slice(2)).toEqual([
      'SIGNED',
      'cHNidP8=',
      new Uint8Array([0, 1, 2]),
      'wvout:buyer',
      true,
    ])
    await expect(adapter.completeInstantOfferPurchase({ purchaseId: purchase.purchaseId })).rejects.toMatchObject({
      code: 'OFFER_INVALID',
    })
  })

  it('returns the signed PSBT when the market broadcasts', async () => {
    const adapter = connected(buyerAccount([]))
    const { purchaseId } = await adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })
    expect(await adapter.completeInstantOfferPurchase({ purchaseId, broadcast: false })).toEqual({
      txid: 'cc'.repeat(32),
      signedPsbt: 'SIGNED',
    })
  })

  it('forgets a begun purchase with its session', async () => {
    const adapter = connected(buyerAccount([]))
    const { purchaseId } = await adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })
    const state = adapter as unknown as { account: unknown; online: unknown; connected: boolean }
    const { account, online } = state
    await adapter.disconnect()
    Object.assign(state, { account, online, connected: true })
    await expect(adapter.completeInstantOfferPurchase({ purchaseId })).rejects.toThrow(/Unknown or expired/)
  })

  it('refuses above the spend limit and fails the purchase receive', async () => {
    const calls: any[] = []
    const adapter = connected(buyerAccount(calls))
    await expect(
      adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS, maxBtcSpend: 20000 }),
    ).rejects.toMatchObject({ code: 'SPEND_LIMIT_EXCEEDED' })
    expect(calls.find((c) => c[0] === 'fail')?.[2]).toBe(7)
    expect(calls.find((c) => c[0] === 'release')).toEqual(['release', 'cc'.repeat(32)])
  })

  it('passes the listing media and releases the coins when the user declines', async () => {
    const calls: any[] = []
    const adapter = connected(buyerAccount(calls))
    const media = { ['ab'.repeat(32)]: 'cGljdHVyZQ==' }
    const { purchaseId } = await adapter.beginInstantOfferPurchase({ listing: { ...LISTING, media }, offer: TERMS })
    expect(calls.find((c) => c[0] === 'begin')[9]).toEqual(media)
    await adapter.abortInstantOfferPurchase(purchaseId)
    expect(calls.filter((c) => c[0] === 'release')).toEqual([['release', purchaseId]])
    expect(calls.find((c) => c[0] === 'fail')?.[2]).toBe(7)
    // after a restart the purchase is gone, the coins are still released
    await adapter.abortInstantOfferPurchase('dd'.repeat(32))
    expect(calls.filter((c) => c[0] === 'release').at(-1)).toEqual(['release', 'dd'.repeat(32)])
  })

  it('releases the coins of purchases a restart left behind', async () => {
    const calls: any[] = []
    const adapter = connected({
      listPendingVanillaTxs: async () => [
        { txid: 'aa'.repeat(32), type: 'PresignedPurchase' },
        { txid: 'bb'.repeat(32), type: 'SendBtc' },
      ],
      abortPendingVanillaTx: async (txid: string) => calls.push(txid),
    })
    await (adapter as any).releaseStalePurchases()
    expect(calls).toEqual(['aa'.repeat(32)])
  })

  it('reports a purchase held back until its history is at the safe height', async () => {
    const calls: any[] = []
    const adapter = connected(
      buyerAccount(calls, {
        presignedBuyEnd: async (...a: any[]) => {
          calls.push(['end', ...a])
          return { batchTransferIdx: 7, status: 'WaitingSafeHeight', txid: 'cc'.repeat(32), broadcast: false }
        },
      }),
    )
    const { purchaseId } = await adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })
    const res = await adapter.completeInstantOfferPurchase({ purchaseId })
    expect(res).toEqual({ txid: 'cc'.repeat(32), waitingSafeHeight: true })
    // its coins stay reserved: the TX spends them once it goes out
    expect(calls.some((c) => c[0] === 'release')).toBe(false)
  })

  it('does not flag a market purchase it was asked not to broadcast', async () => {
    const adapter = connected(
      buyerAccount([], {
        presignedBuyEnd: async () => ({ batchTransferIdx: 7, status: 'WaitingSafeHeight', txid: 'cc'.repeat(32), broadcast: false }),
      }),
    )
    const { purchaseId } = await adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })
    const res = await adapter.completeInstantOfferPurchase({ purchaseId, broadcast: false })
    expect(res).toEqual({ txid: 'cc'.repeat(32), signedPsbt: 'SIGNED' })
  })

  describe('purchases waiting for the safe height', () => {
    const WAITING = 'aa'.repeat(32)
    const STALE = 'bb'.repeat(32)
    const REFUSED = 'cc'.repeat(32)
    const CONSIGNMENT = new Uint8Array([1, 2, 3])

    function waitingAccount(calls: any[], acceptStatus: (rid: string) => string) {
      return {
        listPendingVanillaTxs: async () => [
          { txid: WAITING, type: 'PresignedPurchase' },
          { txid: STALE, type: 'PresignedPurchase' },
          { txid: REFUSED, type: 'PresignedPurchase' },
          { txid: 'dd'.repeat(32), type: 'SendBtc' },
        ],
        listTransfers: async (filter: unknown) => {
          calls.push(['list', filter])
          return [
            { idx: 3, kind: 'ReceiveWitness', txid: WAITING, status: 'WaitingSafeHeight', recipientId: 'wvout:a' },
            { idx: 4, kind: 'ReceiveWitness', txid: REFUSED, status: 'WaitingConfirmations', recipientId: 'wvout:c' },
            { idx: 5, kind: 'ReceiveWitness', txid: null, status: 'WaitingCounterparty', recipientId: 'wvout:b' },
          ]
        },
        getConsignment: async (idx: number) => {
          calls.push(['consignment', idx])
          return CONSIGNMENT
        },
        acceptPresignedReceive: async (online: unknown, rid: string, bytes: Uint8Array, broadcast: boolean) => {
          calls.push(['accept', rid, bytes, broadcast])
          return { status: acceptStatus(rid), broadcast: acceptStatus(rid) === 'WaitingConfirmations' }
        },
        abortPendingVanillaTx: async (txid: string) => calls.push(['release', txid]),
      }
    }

    it('accepts their stored consignment again on refresh so they go out', async () => {
      const calls: any[] = []
      const adapter = connected(waitingAccount(calls, (rid) => (rid === 'wvout:c' ? 'Failed' : 'WaitingConfirmations')))
      expect(await (adapter as any).resumeInstantOfferPurchases()).toEqual([STALE])
      expect(calls.filter((c) => c[0] === 'accept')).toEqual([
        ['accept', 'wvout:a', CONSIGNMENT, true],
        ['accept', 'wvout:c', CONSIGNMENT, true],
      ])
      // a refused purchase releases its coins; the others keep theirs until the TX spends them
      expect(calls.filter((c) => c[0] === 'release')).toEqual([['release', REFUSED]])
    })

    it('resumes them on connect and releases only the never-completed ones', async () => {
      const calls: any[] = []
      const adapter = connected(waitingAccount(calls, () => 'WaitingSafeHeight'))
      await (adapter as any).releaseStalePurchases()
      expect(calls.filter((c) => c[0] === 'accept').map((c) => c[1])).toEqual(['wvout:a', 'wvout:c'])
      expect(calls.filter((c) => c[0] === 'release')).toEqual([['release', STALE]])
    })

    it('leaves a purchase begun in this session alone', async () => {
      const calls: any[] = []
      const adapter = connected(waitingAccount(calls, () => 'WaitingSafeHeight'))
      ;(adapter as any).instantPurchases.set(WAITING, {})
      ;(adapter as any).instantPurchases.set(STALE, {})
      await (adapter as any).releaseStalePurchases()
      expect(calls.filter((c) => c[0] === 'accept').map((c) => c[1])).toEqual(['wvout:c'])
      expect(calls.filter((c) => c[0] === 'release')).toEqual([])
    })
  })

  it('refuses a listing that moves another asset or amount before importing it', async () => {
    const calls: any[] = []
    const adapter = connected(buyerAccount(calls))
    checkConsignment.mockImplementationOnce(() => {
      throw new Error('Invalid pre-signed listing: the seal gets 299 of the asset, not 300')
    })
    await expect(adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })).rejects.toMatchObject({
      code: 'OFFER_INVALID',
    })
    expect(calls.some((c) => c[0] === 'save' || c[0] === 'receive')).toBe(false)
  })

  it('caps the market fee at 5% of the price', async () => {
    const adapter = connected(buyerAccount([]))
    await expect(
      adapter.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS, marketFee: { address: FEE_ADDRESS, sats: 1001 } }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
  })

  it('maps an unavailable or invalid listing', async () => {
    const unavailable = connected(
      buyerAccount([], {
        presignedBuyBegin: async () => {
          throw new Error('Invalid pre-signed listing: the offer is unavailable: the seller\'s output is already spent')
        },
      }),
    )
    await expect(unavailable.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })).rejects.toMatchObject({
      code: 'OFFER_UNAVAILABLE',
    })
    const own = connected(
      buyerAccount([], {
        checkPresignedListing: async () => {
          throw new Error("Invalid pre-signed listing: the seller's output is this wallet's")
        },
      }),
    )
    await expect(own.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })).rejects.toMatchObject({
      code: 'OFFER_INVALID',
    })
    const otherPrice = connected(
      buyerAccount([], {
        checkPresignedListing: async () => ({ priceSats: 1, sellerOutpoint: SELLER_OP, templateTxid: TEMPLATE_TXID }),
      }),
    )
    await expect(otherPrice.beginInstantOfferPurchase({ listing: LISTING, offer: TERMS })).rejects.toMatchObject({
      code: 'OFFER_INVALID',
    })
  })

  it('settles sold offers on refresh', async () => {
    const sync = vi.fn(async () => [])
    const adapter = connected({ sync: async () => {}, refresh: async () => new Map(), syncPresignedOffers: sync })
    await adapter.refreshBalances()
    expect(sync).toHaveBeenCalledWith({ _online: true })
  })

  it('broadcasts a purchase waiting for the safe height on refresh', async () => {
    const accept = vi.fn(async () => ({ status: 'WaitingConfirmations', broadcast: true }))
    const adapter = connected({
      sync: async () => {},
      refresh: async () => new Map(),
      syncPresignedOffers: async () => [],
      listPendingVanillaTxs: async () => [{ txid: 'aa'.repeat(32), type: 'PresignedPurchase' }],
      listTransfers: async () => [
        { idx: 3, kind: 'ReceiveWitness', txid: 'aa'.repeat(32), status: 'WaitingSafeHeight', recipientId: 'wvout:a' },
      ],
      getConsignment: async () => new Uint8Array([1]),
      acceptPresignedReceive: accept,
    })
    await adapter.refreshBalances()
    expect(accept).toHaveBeenCalledWith({ _online: true }, 'wvout:a', new Uint8Array([1]), true)
  })
})
