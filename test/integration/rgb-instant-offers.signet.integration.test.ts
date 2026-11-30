/**
 * RGB-L1 instant offers (pre-signed sales) · signet — live integration
 * --------------------------------------------------------
 * Two RgbLibWasmAdapter wallets, the build the extension ships, run in Node on an
 * in-memory IndexedDB: Alice issues a NIA asset and lists two pre-signed offers,
 * Bob buys one, Alice cancels the other while Bob tries to take it, and both
 * wallets follow the chain until the sale is recorded and Bob's asset settles.
 *
 * Opt-in (RUN_INSTANT_OFFER_TESTS=1): it moves test coins and waits for blocks,
 * about an hour on the default public signet. State lives in memory, so the run
 * is one process; the coins stay on the mnemonics' Taproot addresses.
 * RGB_LIB_WASM_PKG points at another wasm-pack `pkg` (for an unreleased build).
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ALICE, BOB, HAVE_WALLETS, type WalletFixture } from './config'
import { liveSetup, safeDisconnect, skipWhenUnavailable } from './helpers'
import { registerWdkModule } from '../../src/adapters/wdk/moduleLoader'
import { RgbLibWasmAdapter } from '../../src/adapters/wdk/RgbLibWasmAdapter'
import type { RgbInstantOffer } from '../../src/adapters/IProtocolAdapter'

const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback
const NETWORK = env('INSTANT_OFFER_NETWORK', 'signet')
const INDEXER = env('INSTANT_OFFER_INDEXER_URL', 'https://esplora.signet-next.kaleidoswap.com')
const PROXY = env('INSTANT_OFFER_PROXY', 'rpcs://proxy-v1.kaleidoswap.com/json-rpc')
const ENABLED = HAVE_WALLETS && process.env.RUN_INSTANT_OFFER_TESTS === '1'

const AMOUNT = 300
const PRICE = 3000
const POLL_MS = 30_000
const MINUTES = 60_000

async function loadWasm(): Promise<void> {
  await import('fake-indexeddb/auto')
  const pkg =
    process.env.RGB_LIB_WASM_PKG ??
    dirname(createRequire(import.meta.url).resolve('@utexo/rgb-lib-wasm/package.json'))
  const mod = await import(pathToFileURL(join(pkg, 'rgb_lib_wasm_bindings.js')).href)
  mod.initSync({ module: readFileSync(join(pkg, 'rgb_lib_wasm_bindings_bg.wasm')) })
  registerWdkModule('@utexo/rgb-lib-wasm', async () => mod)
}

async function connect(wallet: WalletFixture): Promise<RgbLibWasmAdapter> {
  const adapter = new RgbLibWasmAdapter()
  await adapter.connect({
    protocol: 'RGB_L1',
    network: NETWORK,
    mnemonic: wallet.mnemonic!,
    dataDir: `instant-offers-${wallet.name}`,
    indexerUrl: INDEXER,
    transportEndpoints: [PROXY],
    skipConsistencyCheck: true,
  } as any)
  return adapter
}

async function waitFor<T>(label: string, minutes: number, poll: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + minutes * MINUTES
  for (;;) {
    const value = await poll().catch((e) => {
      console.warn(`[instant-offers] ${label}: ${String(e?.message ?? e)}`)
      return undefined
    })
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`${label}: not reached in ${minutes} min`)
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
}

function log(step: string, detail: Record<string, unknown>): void {
  console.log(`[instant-offers] ${step} ${JSON.stringify(detail)}`)
}

describe.skipIf(!ENABLED)(`RGB-L1 instant offers on ${NETWORK} (Alice sells, Bob buys)`, () => {
  let seller: RgbLibWasmAdapter
  let buyer: RgbLibWasmAdapter
  let unavailable: string | undefined
  let assetId = ''
  let sold: RgbInstantOffer
  let cancelled: RgbInstantOffer
  let purchaseTxid = ''
  let cancelTxid = ''

  beforeAll(async () => {
    unavailable = await liveSetup(`RGB-L1 instant offers ${NETWORK}`, async () => {
      await loadWasm()
      seller = await connect(ALICE)
      buyer = await connect(BOB)
    })
  }, 300_000)

  beforeEach((ctx) => skipWhenUnavailable(ctx, unavailable))

  afterAll(async () => {
    await Promise.all([safeDisconnect(seller), safeDisconnect(buyer)])
  })

  it('both wallets are funded and support instant offers', async () => {
    const [s, b] = [await seller.getBtcBalance(), await buyer.getBtcBalance()]
    log('balances', { seller: s, buyer: b })
    expect(typeof seller.createInstantOffer).toBe('function')
    expect(s.confirmed, 'seller needs coins for colorable outputs and the cancel').toBeGreaterThan(10_000)
    expect(b.confirmed, 'buyer needs the price and the fee').toBeGreaterThan(PRICE + 5_000)
  })

  it('issues a NIA asset onto two outputs of its own', async () => {
    await seller.createRgbUtxos({ num: 3, size: 1000, upTo: true })
    await waitFor('colorable outputs confirmed', 40, async () => {
      await seller.refreshBalances()
      const { unconfirmed } = await seller.getBtcBalance()
      return unconfirmed === 0 ? true : undefined
    })
    const asset = await seller.issueAssetNia({ ticker: 'IOFR', name: 'Instant offer run', amounts: [AMOUNT, AMOUNT] })
    assetId = asset.id
    const capacity = await seller.getInstantOfferCapacity({ assetId })
    log('issued', { assetId, capacity })
    expect(capacity.ready.filter((r) => r.amount === String(AMOUNT))).toHaveLength(2)
  }, 45 * MINUTES)

  it('lists two pre-signed offers', async () => {
    const { ready } = await seller.getInstantOfferCapacity({ assetId })
    sold = await seller.createInstantOffer({ assetId, amount: AMOUNT, priceSats: PRICE, outpoint: ready[0]!.outpoint })
    cancelled = await seller.createInstantOffer({ assetId, amount: AMOUNT, priceSats: PRICE, outpoint: ready[1]!.outpoint })
    log('listed', { sold: sold.offerId, cancelled: cancelled.offerId })
    expect(sold.stage).toBe('ready')
    expect(sold.listing.psbt).toBeTruthy()
    expect((await seller.getInstantOfferCapacity({ assetId })).ready).toHaveLength(0)
  })

  it('refuses a purchase of its own offer', async () => {
    const terms = { assetId, amount: String(AMOUNT), priceSats: String(PRICE) }
    await expect(seller.beginInstantOfferPurchase({ listing: sold.listing, offer: terms })).rejects.toMatchObject({
      code: 'OFFER_INVALID',
    })
  })

  it('buys an offer with the buyer coins only', async () => {
    const offer = { assetId, amount: String(AMOUNT), priceSats: String(PRICE) }
    const purchase = await buyer.beginInstantOfferPurchase({
      listing: sold.listing,
      offer,
      maxBtcSpend: PRICE + 5_000,
    })
    expect(purchase.sellerOutpoint).toBe(sold.offerId)
    const { txid } = await buyer.completeInstantOfferPurchase({ purchaseId: purchase.purchaseId, broadcast: true })
    purchaseTxid = txid
    log('bought', { txid, feeSats: purchase.feeSats, netSpendSats: purchase.netSpendSats })
  }, 5 * MINUTES)

  it('cancels the other offer, and a buyer racing the cancel is refused', async () => {
    cancelTxid = (await seller.cancelInstantOffer({ offerId: cancelled.offerId })).txid
    log('cancel sent', { txid: cancelTxid })
    const offer = { assetId, amount: String(AMOUNT), priceSats: String(PRICE) }
    const race = await waitFor('cancel visible to the buyer', 5, async () => {
      try {
        const p = await buyer.beginInstantOfferPurchase({ listing: cancelled.listing, offer, maxBtcSpend: PRICE + 5_000 })
        await buyer.abortInstantOfferPurchase(p.purchaseId)
        log('race attempt went through', { purchaseId: p.purchaseId })
        return undefined
      } catch (e) {
        return e as { code?: string }
      }
    })
    log('race refused', { code: race.code })
    expect(race.code).toBe('OFFER_UNAVAILABLE')
  }, 10 * MINUTES)

  it('the seller sees the sale and the cancel once they confirm', async () => {
    const offers = await waitFor('seller offers final', 60, async () => {
      await seller.refreshBalances()
      const [a, b] = [await seller.getInstantOffer(sold.offerId), await seller.getInstantOffer(cancelled.offerId)]
      return a?.stage === 'sold' && b?.stage === 'cancelled' ? { a, b } : undefined
    })
    expect(offers.a.txid).toBe(purchaseTxid)
    expect(offers.b.txid).toBe(cancelTxid)
    const transfers = (await seller.listTransfers({ asset_id: assetId })) as Array<Record<string, unknown>>
    log('seller transfers', { transfers: transfers.map((t) => ({ kind: t.kind, status: t.status, txid: t.txid })) })
    expect(transfers.some((t) => t.txid === purchaseTxid)).toBe(true)
  }, 65 * MINUTES)

  it('the buyer holds the asset once the purchase settles', async () => {
    const balance = await waitFor('buyer asset settled', 60, async () => {
      await buyer.refreshBalances()
      const b = await buyer.getAssetBalance(assetId)
      return Number(b?.settled ?? 0) >= AMOUNT ? b : undefined
    })
    log('settled', { buyer: balance, purchaseTxid, cancelTxid })
  }, 65 * MINUTES)
})
