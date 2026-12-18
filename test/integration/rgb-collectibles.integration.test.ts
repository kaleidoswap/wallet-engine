/**
 * RGB-L1 collectibles (UDA, CFA) · live integration
 * --------------------------------------------------------
 * Two RgbLibWasmAdapter wallets run in Node on an in-memory IndexedDB: Alice
 * issues a UDA (media + attachment) and a CFA (media) and sends them to Bob's
 * blinded invoices; Bob's wallet settles both and serves the same media bytes,
 * which it can only have fetched from the transport proxy.
 *
 * Opt-in (RUN_COLLECTIBLE_TESTS=1): it moves test coins and waits for blocks.
 * Defaults to mutinynet; RGB_LIB_WASM_PKG points at an unreleased wasm-pack `pkg`.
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

const env = (name: string, fallback: string) => process.env[name]?.trim() || fallback
const NETWORK = env('COLLECTIBLE_NETWORK', 'mutinynet')
const INDEXER = env('COLLECTIBLE_INDEXER_URL', 'https://esplora.mutinynet.kaleidoswap.com')
const PROXY = env('COLLECTIBLE_PROXY', 'rpcs://proxy-v1.kaleidoswap.com/json-rpc')
const ENABLED = HAVE_WALLETS && process.env.RUN_COLLECTIBLE_TESTS === '1'

const CFA_SUPPLY = 100
const CFA_SENT = 40
const POLL_MS = 30_000
const MINUTES = 60_000

const RUN = Date.now().toString(36)
const bytes = (label: string) => new TextEncoder().encode(`${label}-${RUN}`)
const UDA_MEDIA = { bytes: bytes('uda-image'), mime: 'image/png' }
const UDA_ATTACHMENT = { bytes: bytes('uda-attachment'), mime: 'text/plain' }
const CFA_MEDIA = { bytes: bytes('cfa-image'), mime: 'image/jpeg' }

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
    dataDir: `collectibles-${wallet.name}`,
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
      console.warn(`[collectibles] ${label}: ${String(e?.message ?? e)}`)
      return undefined
    })
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`${label}: not reached in ${minutes} min`)
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
}

async function colorableOutputs(wallet: RgbLibWasmAdapter, label: string): Promise<void> {
  await wallet.createRgbUtxos({ num: 4, size: 1000, upTo: true }).catch((e) => {
    if (!/Allocations already available/.test(String(e?.message ?? e))) throw e
  })
  await waitFor(`${label} colorable outputs confirmed`, 40, async () => {
    await wallet.refreshBalances()
    return (await wallet.getBtcBalance()).unconfirmed === 0 ? true : undefined
  })
}

const log = (step: string, detail: Record<string, unknown>) =>
  console.log(`[collectibles] ${step} ${JSON.stringify(detail)}`)

describe.skipIf(!ENABLED)(`RGB-L1 collectibles on ${NETWORK} (Alice issues, Bob receives)`, () => {
  let alice: RgbLibWasmAdapter
  let bob: RgbLibWasmAdapter
  let unavailable: string | undefined
  let udaId = ''
  let cfaId = ''
  let udaToken: any
  let cfaMedia: any
  let sent = false

  beforeAll(async () => {
    unavailable = await liveSetup(`RGB-L1 collectibles ${NETWORK}`, async () => {
      await loadWasm()
      alice = await connect(ALICE)
      bob = await connect(BOB)
    })
  }, 300_000)

  beforeEach((ctx) => skipWhenUnavailable(ctx, unavailable))

  afterAll(async () => {
    await Promise.all([safeDisconnect(alice), safeDisconnect(bob)])
  })

  it('both wallets are funded and the build issues collectibles', async () => {
    const [a, b] = [await alice.getBtcBalance(), await bob.getBtcBalance()]
    log('balances', { alice: a, bob: b })
    expect(typeof (alice as any).account.issueAssetUda).toBe('function')
    expect(a.confirmed).toBeGreaterThan(10_000)
    expect(b.confirmed).toBeGreaterThan(5_000)
  })

  it('creates colorable outputs on both wallets', async () => {
    await Promise.all([colorableOutputs(alice, 'alice'), colorableOutputs(bob, 'bob')])
  }, 45 * MINUTES)

  it('issues a UDA with a media and an attachment, and a CFA with a media', async () => {
    const uda = await alice.issueAssetUda({
      ticker: 'KSUDA',
      name: 'Collectible run',
      details: `run ${RUN}`,
      media: UDA_MEDIA,
      attachments: [UDA_ATTACHMENT],
    })
    const cfa = await alice.issueAssetCfa({ name: 'Series run', details: `run ${RUN}`, amounts: [CFA_SUPPLY], media: CFA_MEDIA })
    udaId = uda.id
    cfaId = cfa.id
    udaToken = uda.metadata?.token
    cfaMedia = cfa.metadata?.media
    log('issued', { udaId, cfaId, udaToken, cfaMedia })
    expect(udaToken?.media?.mime).toBe('image/png')
    expect(udaToken?.attachments?.[0]?.mime).toBe('text/plain')
    expect(cfaMedia?.mime).toBe('image/jpeg')
    const listed = await alice.listAssets()
    expect(listed.find((a) => a.id === udaId)?.metadata?.schema).toBe('Uda')
    expect(listed.find((a) => a.id === cfaId)?.metadata?.schema).toBe('Cfa')
    expect(await alice.getAssetMedia(udaToken.media.digest)).toEqual(UDA_MEDIA.bytes)
  }, 5 * MINUTES)

  it('sends the UDA and part of the CFA to blinded invoices of Bob', async () => {
    // Bob does not know either asset yet: rgb-lib only names an asset in an invoice it holds.
    const udaInvoice = await bob.createRgbInvoice({})
    const cfaInvoice = await bob.createRgbInvoice({ amount: CFA_SENT })
    await expect(alice.sendAsset({ token: udaId, invoice: udaInvoice.invoice, amount: 2 } as any)).rejects.toThrow(
      'single token',
    )
    const udaSend = await alice.sendAsset({ token: udaId, invoice: udaInvoice.invoice, amount: 1 } as any)
    const cfaSend = await alice.sendAsset({ token: cfaId, invoice: cfaInvoice.invoice, amount: CFA_SENT } as any)
    log('sent', { uda: udaSend, cfa: cfaSend })
    expect(udaSend?.txid).toBeTruthy()
    expect(cfaSend?.txid).toBeTruthy()
    sent = true
  }, 10 * MINUTES)

  it('Bob settles both and holds the same media the issuer committed to', async () => {
    expect(sent, 'the send step failed').toBe(true)
    const settled = await waitFor('bob collectibles settled', 60, async () => {
      await Promise.all([alice.refreshBalances(), bob.refreshBalances()])
      const [u, c] = [await bob.getAssetBalance(udaId), await bob.getAssetBalance(cfaId)]
      return Number((u as any)?.settled ?? 0) >= 1 && Number((c as any)?.settled ?? 0) >= CFA_SENT ? { u, c } : undefined
    })
    log('settled', settled)
    const listed = await bob.listAssets()
    const uda = listed.find((a) => a.id === udaId)
    const cfa = listed.find((a) => a.id === cfaId)
    expect(uda?.metadata?.schema).toBe('Uda')
    expect(uda?.metadata?.token?.media?.digest).toBe(udaToken.media.digest)
    expect(cfa?.metadata?.media?.digest).toBe(cfaMedia.digest)
    expect(await bob.getAssetMedia(udaToken.media.digest)).toEqual(UDA_MEDIA.bytes)
    expect(await bob.getAssetMedia(udaToken.attachments[0].digest)).toEqual(UDA_ATTACHMENT.bytes)
    expect(await bob.getAssetMedia(cfaMedia.digest)).toEqual(CFA_MEDIA.bytes)
    const meta = await bob.getAssetMetadata(udaId)
    expect((meta.token as any)?.attachments?.[0]?.digest).toBe(udaToken.attachments[0].digest)
  }, 65 * MINUTES)

  it('Alice no longer holds the UDA and keeps the CFA change', async () => {
    expect(sent, 'the send step failed').toBe(true)
    await alice.refreshBalances()
    const [u, c] = [await alice.getAssetBalance(udaId), await alice.getAssetBalance(cfaId)]
    log('alice after', { u, c })
    expect(Number((u as any)?.future ?? 0)).toBe(0)
    expect(Number((c as any)?.future ?? 0)).toBe(CFA_SUPPLY - CFA_SENT)
  }, 5 * MINUTES)
})
