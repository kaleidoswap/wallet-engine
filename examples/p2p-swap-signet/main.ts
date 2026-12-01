/**
 * Cross-wallet test of the interactive RGB swap on public signet: this page is
 * the market, relaying UniSat's seven "pure P2P" steps between the wallet
 * engine (RgbLibWasmAdapter, in the page) and the UniSat extension.
 *
 * A: KaleidoSwap sells, UniSat buys (the page builds UniSat's draft, as rgbp2p.trade does).
 * B: UniSat sells, KaleidoSwap buys (our wallet builds the draft).
 */

import { generateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { hex } from '@scure/base'
import * as btc from '@scure/btc-signer'
import { registerWdkModule } from '../../src/adapters/wdk/moduleLoader'
import { RgbLibWasmAdapter } from '../../src/adapters/wdk/RgbLibWasmAdapter'

// our signet esplora, through the dev server (see vite.config.ts)
const INDEXER = `${location.origin}/esplora`
const PROXY = 'rpcs://proxy-v1.kaleidoswap.com/json-rpc'
const ESPLORA = 'https://mempool.space/signet/api'
const SIGNET = btc.TEST_NETWORK
const MNEMONIC_KEY = 'p2p-swap-test-mnemonic'
const PAGE_FEE = 500

registerWdkModule('@utexo/rgb-lib-wasm', async () => {
  const mod: any = await import(/* @vite-ignore */ './pkg/rgb_lib_wasm_bindings.js')
  await mod.default()
  return mod
})

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T
const logEl = $<HTMLPreElement>('log')
function log(...a: unknown[]) {
  const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))).join(' ')
  logEl.textContent += `[${new Date().toISOString().slice(11, 19)}] ${line}\n`
  logEl.scrollTop = logEl.scrollHeight
}
let stop = false
async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (stop) throw new Error('stopped')
  log(`▶ ${name}`)
  try {
    const r = await fn()
    log(`✓ ${name}`, r ?? '')
    return r
  } catch (e: any) {
    log(`✗ ${name}:`, e?.code ? `${e.code} ` : '', e?.message ?? String(e))
    throw e
  }
}
const button = (id: string, fn: () => Promise<unknown>) =>
  ($(id) as HTMLButtonElement).addEventListener('click', () => {
    stop = false
    fn().catch(() => {})
  })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function poll<T>(what: string, fn: () => Promise<T | null | undefined>, tries = 60, ms = 5000): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const v = await fn()
    if (v) return v
    if (stop) throw new Error('stopped')
    if (i % 6 === 0) log(`  …waiting for ${what}`)
    await sleep(ms)
  }
  throw new Error(`timed out waiting for ${what}`)
}
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hex.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}
async function esplora(path: string, init?: RequestInit) {
  const r = await fetch(ESPLORA + path, init)
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`)
  return r
}

// --- KaleidoSwap -------------------------------------------------------------

let ks: RgbLibWasmAdapter | null = null
function wallet(): RgbLibWasmAdapter {
  if (!ks) throw new Error('connect the KaleidoSwap wallet first')
  return ks
}

async function ksConnect() {
  let mnemonic = localStorage.getItem(MNEMONIC_KEY)
  if (!mnemonic) {
    mnemonic = generateMnemonic(wordlist)
    localStorage.setItem(MNEMONIC_KEY, mnemonic)
  }
  const a = new RgbLibWasmAdapter()
  await a.connect({
    protocol: 'RGB_L1',
    network: 'signet',
    mnemonic,
    indexerUrl: INDEXER,
    transportEndpoints: [PROXY],
    dataDir: 'p2p-swap-test-signet',
  } as any)
  if (typeof (a as any).beginP2pSale !== 'function') throw new Error('this rgb-lib-wasm build has no swap calls')
  ks = a
  await ksShow()
}

async function ksShow() {
  const a = wallet()
  await a.refreshBalances()
  const address = (await a.getReceiveAddress()).address
  const btcBal = await a.getBtcBalance()
  const assets = await a.listAssets()
  $('ks-info').textContent =
    `BTC address ${address} · ${btcBal.total} sats spendable · ` +
    assets
      .filter((x: any) => String(x.id ?? x.assetId ?? '').startsWith('rgb:'))
      .map((x: any) => `${x.ticker ?? ''} ${x.id ?? x.assetId} ${JSON.stringify(x.balance ?? '')}`)
      .join(' · ')
  log('KaleidoSwap', { address, btc: btcBal })
}

// --- UniSat ------------------------------------------------------------------

const unisat = () => {
  const u = (window as any).unisat
  if (!u?.rgb) throw new Error('UniSat with RGB is not installed in this browser')
  if (typeof u.rgb.signBuySwapCommit !== 'function') throw new Error('UniSat 1.8.4+ is needed (signBuySwapCommit)')
  return u
}
let usAddress = ''

async function usConnect() {
  const u = unisat()
  try {
    await u.switchChain?.('BITCOIN_SIGNET')
  } catch (e) {
    log('switchChain:', String(e))
  }
  ;[usAddress] = await u.requestAccounts()
  await (window as any).rgb?.enable?.()
  $('us-info').textContent = `UniSat ${usAddress}`
  log('UniSat', { address: usAddress, chain: await u.getChain?.() })
}

async function usSpendableCoins(): Promise<Array<{ txid: string; vout: number; value: number; script: Uint8Array }>> {
  const list: any[] = await (await esplora(`/address/${usAddress}/utxo`)).json()
  const out = []
  for (const u of list.filter((x) => x.status?.confirmed)) {
    const spent = await (await esplora(`/tx/${u.txid}/outspend/${u.vout}`)).json()
    if (spent.spent) continue
    const tx = await (await esplora(`/tx/${u.txid}`)).json()
    out.push({ txid: u.txid, vout: u.vout, value: u.value, script: hex.decode(tx.vout[u.vout].scriptpubkey) })
  }
  return out.sort((a, b) => b.value - a.value)
}

// --- Trade terms ---------------------------------------------------------------

function terms() {
  const assetId = ($('t-asset') as HTMLInputElement).value.trim()
  const amount = Number(($('t-amount') as HTMLInputElement).value)
  const priceSats = Number(($('t-price') as HTMLInputElement).value)
  const partial = ($('t-partial') as HTMLInputElement).checked
  if (!assetId.startsWith('rgb:') || !(amount > 0) || !(priceSats > 0)) throw new Error('fill asset, amount and price')
  return { assetId, amount, priceSats, partial }
}

// --- A: KaleidoSwap sells, UniSat buys ----------------------------------------

async function runA() {
  const a = wallet()
  const u = unisat()
  const t = terms()
  const listing = await step('1 list (KaleidoSwap)', () => a.p2pListable(t))

  // 2. UniSat's invoice; the draft built here from UniSat's coins, as rgbp2p.trade does
  const inv: any = await step('2a invoice (UniSat, purpose buy_swap)', () =>
    u.rgb.createReceiveInvoice({ assetId: t.assetId, amount: String(t.amount), purpose: 'buy_swap' }),
  )
  const draftPsbtHex = await step('2b draft (page, UniSat coins)', async () => {
    const change = t.partial && t.amount < Number(listing.sealAmount) ? 600 : 0
    const need = t.priceSats + change + PAGE_FEE
    const coins = await usSpendableCoins()
    const pick: typeof coins = []
    let total = 0
    for (const c of coins) {
      pick.push(c)
      total += c.value
      if (total >= need) break
    }
    if (total < need) throw new Error(`UniSat has ${total} sats spendable, needs ${need}`)
    const tx = new btc.Transaction({ allowUnknownOutputs: true })
    tx.addInput({
      txid: listing.sealTxid,
      index: listing.sealVout,
      witnessUtxo: { script: hex.decode(listing.sealScriptPubKey), amount: BigInt(listing.sealSatoshis) },
    })
    for (const c of pick) tx.addInput({ txid: c.txid, index: c.vout, witnessUtxo: { script: c.script, amount: BigInt(c.value) } })
    tx.addOutput({ script: new Uint8Array([0x6a]), amount: 0n })
    tx.addOutputAddress(listing.sellerAddress, BigInt(t.priceSats), SIGNET)
    if (change) tx.addOutput({ script: hex.decode(listing.sealScriptPubKey), amount: BigInt(change) })
    const back = total - need
    if (back > 546) tx.addOutputAddress(usAddress, BigInt(back), SIGNET)
    return hex.encode(tx.toPSBT())
  })

  // 3. KaleidoSwap colours, the person approves (here: this button), it signs and publishes
  const sale = await step('3a colour (KaleidoSwap)', () =>
    a.beginP2pSale({
      ...t,
      sealOutpoint: `${listing.sealTxid}:${listing.sealVout}`,
      payoutAddress: listing.sellerAddress,
      invoice: inv.invoice ?? inv,
      draftPsbt: draftPsbtHex,
    }),
  )
  const published = await step('3b sign + publish (KaleidoSwap)', () => a.publishP2pSale(sale.txid))

  // 4. UniSat signs the unsigned coloured PSBT once it holds our transfer
  await step('4a wait PendingAccept (UniSat)', () =>
    poll('UniSat to see the transfer', async () => {
      const r: any = await u.rgb.getPendingReceives()
      const p = (r?.list ?? r ?? []).find((x: any) => x.recipientId === inv.recipientId)
      if (p?.status === 'ValidationFailed') throw new Error('UniSat refused the transfer')
      return p?.status === 'PendingAccept' ? p : null
    }),
  )
  const buyer: any = await step('4b sign (UniSat)', () =>
    u.rgb.signBuySwap({
      recipientId: inv.recipientId,
      assetId: t.assetId,
      amount: String(t.amount),
      maxBtcSpend: String(t.priceSats + 3000),
      swapPsbt: published.colouredPsbtHex,
    }),
  )
  // 5. KaleidoSwap commits to UniSat's exact PSBT
  const commit = await step('5 commit (KaleidoSwap)', () =>
    a.commitP2pSale({ txid: sale.txid, buyerSignedPsbt: buyer.buyerSignedPsbt }),
  )
  const theirHash = await sha256Hex(hex.decode(buyer.buyerSignedPsbt))
  log(`  hash check: ours ${commit.buyerSignedPsbtHash} / page ${theirHash}`)
  // 6. UniSat ACKs (it gets and broadcasts the complete TX)
  await step('6 accept (UniSat)', () => u.rgb.acceptBuySwap({ recipientId: inv.recipientId, backendCommit: commit.commitment }))
  // 7. KaleidoSwap sees the ACK and broadcasts (idempotent)
  const done = await step('7 finish (KaleidoSwap)', () =>
    poll('the swap to go out', async () => {
      const s = await a.finishP2pSale(sale.txid)
      return s.stage === 'done' ? s : null
    }, 24, 10000),
  )
  log(`DONE A: https://mempool.space/signet/tx/${done.txid}`)
}

// --- B: UniSat sells, KaleidoSwap buys ----------------------------------------

async function runB() {
  const a = wallet()
  const u = unisat()
  const t = terms()
  // 1. UniSat's seal: one funding UTXO holding the amount (or more, partial)
  const seal: any = await step('1 list (UniSat funding UTXO)', async () => {
    const r: any = await u.rgb.getFundingUtxos(t.assetId)
    const utxos: any[] = Array.isArray(r) ? r : r?.utxos ?? r?.list ?? []
    const held = (x: any) => x.allocations.reduce((s: number, al: any) => s + Number(al.amount), 0)
    const s =
      utxos.find((x) => held(x) === t.amount) ??
      (t.partial ? utxos.filter((x) => held(x) >= t.amount).sort((x, y) => held(x) - held(y))[0] : undefined)
    if (!s) throw new Error(`no UniSat UTXO holds ${t.partial ? 'at least ' : ''}${t.amount}: ${utxos.map(held).join(', ')}`)
    return { ...s, sealAmount: held(s) }
  })
  // 2. KaleidoSwap: held invoice + draft from its own coins
  const buy = await step('2 invoice + draft (KaleidoSwap)', () =>
    a.beginP2pBuy({
      ...t,
      seller: { sealTxid: seal.txid, sealVout: seal.vout, address: usAddress },
      sealAmount: seal.sealAmount,
      maxBtcSpend: t.priceSats + Number(seal.satoshis) + 5000,
    }),
  )
  // 3. UniSat colours, signs its seal and publishes the transfer
  const prepared: any = await step('3a prepareSwap (UniSat)', () =>
    u.rgb.prepareSwap({
      invoice: buy.invoice,
      assetId: t.assetId,
      amount: String(t.amount),
      btcReceiveAmount: String(t.priceSats),
      psbt: buy.draftPsbtHex,
    }),
  )
  const seller: any = await step('3b signSellSwapAndPublishConsignment (UniSat)', () =>
    u.rgb.signSellSwapAndPublishConsignment(prepared.transferId, prepared.coloredPsbt),
  )
  // 4. KaleidoSwap checks the held transfer and the coloured PSBT, signs
  const signed = await step('4 sign (KaleidoSwap)', () =>
    poll('our wallet to receive the transfer', async () => {
      try {
        return await a.signP2pBuy({ recipientId: buy.recipientId, colouredPsbt: prepared.coloredPsbt })
      } catch (e: any) {
        if (e?.code === 'NOT_READY') return null
        throw e
      }
    }, 30, 10000),
  )
  // 5. UniSat commits to our exact PSBT
  const hash = await sha256Hex(hex.decode(signed.buyerSignedPsbtHex))
  log(`  hash check: ours ${signed.buyerSignedPsbtHash} / page ${hash}`)
  const commit: any = await step('5 signBuySwapCommit (UniSat)', () =>
    u.rgb.signBuySwapCommit(prepared.transferId, signed.txid, hash),
  )
  // 6. KaleidoSwap verifies the commitment and ACKs
  await step('6 accept (KaleidoSwap)', () => a.acceptP2pBuy({ recipientId: buy.recipientId, commitment: commit.commitment }))
  // 7. the page combines, UniSat confirms, the page broadcasts (UniSat registered an unsigned TX)
  const txid = await step('7 combine + confirmSellSwap + broadcast (page/UniSat)', async () => {
    const opts = { allowUnknownOutputs: true, allowUnknownInputs: true }
    const tx = btc.Transaction.fromPSBT(hex.decode(seller.makerSignedPsbt), opts)
    tx.combine(btc.Transaction.fromPSBT(hex.decode(signed.buyerSignedPsbtHex), opts))
    const ready: any = await u.rgb.confirmSellSwap(prepared.transferId, hex.encode(tx.toPSBT()))
    if (ready?.status && ready.status !== 'ready_for_dapp_finalize') throw new Error(`UniSat: ${ready.status}`)
    const final = btc.Transaction.fromPSBT(hex.decode(ready?.signedPsbt ?? hex.encode(tx.toPSBT())), opts)
    for (let i = 0; i < final.inputsLength; i++) {
      if (!final.getInput(i).finalScriptWitness?.length) final.finalizeIdx(i)
    }
    const raw = hex.encode(final.extract())
    const r = await fetch(ESPLORA + '/tx', { method: 'POST', body: raw })
    const body = await r.text()
    if (!r.ok && !/already|known/i.test(body)) throw new Error(`broadcast: ${body}`)
    return signed.txid
  })
  await step('7b settle (KaleidoSwap)', () => a.refreshBalances())
  log(`DONE B: https://mempool.space/signet/tx/${txid}`)
}


// --- Masked: the same seven steps, its own calls -------------------------------

const masked = () => {
  const m = (window as any).masked
  if (typeof m?.rgb?.p2pBuyPrepare !== 'function') throw new Error('Masked 2.31+ with p2p swaps is not installed')
  return m
}
let mkAddress = ''
const MK_NET = 'Signet'

async function mkConnect() {
  const m = masked()
  try {
    await m.switchNetwork?.('testnet')
  } catch (e) {
    log('Masked switchNetwork:', String(e))
  }
  ;[mkAddress] = await m.requestAccounts()
  $('mk-info').textContent = `Masked ${mkAddress}`
  return { address: mkAddress, network: await m.getNetwork?.() }
}

function mkOffer(t: ReturnType<typeof terms>, tag: string) {
  const offerId = `ks-test-${tag}-${Date.now().toString(36)}`
  return { offerId, offer: { offerId, assetId: t.assetId, amount: String(t.amount), priceSats: String(t.priceSats) }, network: MK_NET }
}

// C: KaleidoSwap sells, Masked buys (Masked builds the draft from its coins)
async function runC() {
  const a = wallet()
  const m = masked()
  const t = terms()
  const base = mkOffer(t, 'c')
  const listing = await step('1 list (KaleidoSwap)', () => a.p2pListable(t))
  const buy: any = await step('2 p2pBuyPrepare (Masked)', () =>
    m.rgb.p2pBuyPrepare({
      ...base,
      seller: {
        sealTxid: listing.sealTxid,
        sealVout: listing.sealVout,
        sealSatoshis: listing.sealSatoshis,
        sealScriptPubKey: listing.sealScriptPubKey,
        address: listing.sellerAddress,
      },
      partial: t.partial,
      sealAmount: Number(listing.sealAmount),
    }),
  )
  const sale = await step('3a colour (KaleidoSwap)', () =>
    a.beginP2pSale({
      ...t,
      sealOutpoint: `${listing.sealTxid}:${listing.sealVout}`,
      payoutAddress: listing.sellerAddress,
      invoice: buy.invoice,
      draftPsbt: buy.draftPsbtHex,
    }),
  )
  const published = await step('3b sign + publish (KaleidoSwap)', () => a.publishP2pSale(sale.txid))
  const signed: any = await step('4 p2pBuySign (Masked)', () =>
    poll('Masked to hold the transfer', async () => {
      try {
        return await m.rgb.p2pBuySign({ ...base, coloredPsbtHex: published.colouredPsbtHex, txid: sale.txid })
      } catch (e: any) {
        if (/not.*(arrived|received|yet)|waiting|pending/i.test(String(e?.message))) return null
        throw e
      }
    }, 20, 10000),
  )
  const commit = await step('5 commit (KaleidoSwap)', () =>
    a.commitP2pSale({ txid: sale.txid, buyerSignedPsbt: signed.buyerSignedPsbt }),
  )
  await step('6 p2pBuyAccept (Masked)', () => m.rgb.p2pBuyAccept({ ...base, commitment: commit.commitment }))
  const done = await step('7 finish (KaleidoSwap)', () =>
    poll('the swap to go out', async () => {
      const s = await a.finishP2pSale(sale.txid)
      return s.stage === 'done' ? s : null
    }, 24, 10000),
  )
  log(`DONE C: https://mempool.space/signet/tx/${done.txid}`)
}

// D: Masked sells, KaleidoSwap buys (our wallet builds the draft)
async function runD() {
  const a = wallet()
  const m = masked()
  const t = terms()
  const base = mkOffer(t, 'd')
  const listing: any = await step('1 p2pListable (Masked)', () => m.rgb.p2pListable({ ...base, partial: t.partial }))
  const buy = await step('2 invoice + draft (KaleidoSwap)', () =>
    a.beginP2pBuy({
      ...t,
      seller: { sealTxid: listing.sealTxid, sealVout: listing.sealVout, address: listing.sellerAddress },
      sealAmount: listing.sealAmount,
      maxBtcSpend: t.priceSats + Number(listing.sealSatoshis) + 5000,
    }),
  )
  const sale: any = await step('3 p2pSaleSign (Masked)', () =>
    m.rgb.p2pSaleSign({ ...base, invoice: buy.invoice, draftPsbtHex: buy.draftPsbtHex }),
  )
  const signed = await step('4 sign (KaleidoSwap)', () =>
    poll('our wallet to receive the transfer', async () => {
      try {
        return await a.signP2pBuy({ recipientId: buy.recipientId, colouredPsbt: sale.coloredPsbtHex })
      } catch (e: any) {
        if (e?.code === 'NOT_READY') return null
        throw e
      }
    }, 30, 10000),
  )
  const commit: any = await step('5 p2pSaleCommit (Masked)', () =>
    m.rgb.p2pSaleCommit({ ...base, buyerSignedPsbtHex: signed.buyerSignedPsbtHex }),
  )
  log(`  hash check: ours ${signed.buyerSignedPsbtHash} / Masked ${commit.buyerSignedPsbtHash}`)
  await step('6 accept (KaleidoSwap)', () => a.acceptP2pBuy({ recipientId: buy.recipientId, commitment: commit.commitment }))
  const fin: any = await step('7 p2pSaleFinish (Masked)', () =>
    poll('Masked to finish', async () => {
      try {
        return await m.rgb.p2pSaleFinish(base)
      } catch (e: any) {
        if (/not.*(yet|accepted)|waiting/i.test(String(e?.message))) return null
        throw e
      }
    }, 18, 10000),
  )
  await step('7b settle (KaleidoSwap)', () => a.refreshBalances())
  log(`DONE D: https://mempool.space/signet/tx/${fin?.txid ?? signed.txid}`)
}

// --- Wiring --------------------------------------------------------------------

button('ks-connect', () => step('connect KaleidoSwap', ksConnect))
button('ks-refresh', () => step('refresh', ksShow))
button('ks-utxos', () => step('create RGB UTXOs', () => wallet().createRgbUtxos({ num: 4, size: 2000, upTo: true })))
button('ks-issue', () =>
  step('issue NIA', async () => {
    const supply = Number(($('ks-supply') as HTMLInputElement).value)
    const ticker = ($('ks-ticker') as HTMLInputElement).value.trim()
    const asset: any = await wallet().issueAssetNia({ ticker, name: `${ticker} swap test`, amounts: [supply] })
    ;($('t-asset') as HTMLInputElement).value = asset.id ?? asset.assetId ?? ''
    return asset
  }),
)
button('ks-btc-send', () =>
  step('send BTC', () =>
    wallet().sendBtcOnchain({
      address: ($('ks-btc-to') as HTMLInputElement).value.trim(),
      amount: Number(($('ks-btc-amount') as HTMLInputElement).value),
    } as any),
  ),
)
button('ks-reset', async () => {
  if (confirm('Forget the test wallet mnemonic in this browser? Funds on it become unreachable.')) {
    localStorage.removeItem(MNEMONIC_KEY)
    log('mnemonic forgotten; reload the page')
  }
})
button('us-connect', () => step('connect UniSat', usConnect))
button('us-assets', () => step('UniSat RGB assets', () => unisat().rgb.getAssets(1, 50)))
button('us-fund', () =>
  step('send to UniSat', async () => {
    const t = terms()
    const amount = Number(($('us-fund-amount') as HTMLInputElement).value)
    const inv: any = await unisat().rgb.createReceiveInvoice({ assetId: t.assetId, amount: String(amount) })
    return wallet().sendAsset({ token: t.assetId, recipient: inv.invoice, invoice: inv.invoice, amount } as any)
  }),
)
button('mk-connect', () => step('connect Masked', mkConnect))
button('mk-fund', () =>
  step('send to Masked', async () => {
    const t = terms()
    const amount = Number(($('mk-fund-amount') as HTMLInputElement).value)
    const inv: any = await masked().rgb.requestInvoice({ assetId: t.assetId, baseUnits: String(amount) })
    return wallet().sendAsset({ token: t.assetId, recipient: inv.invoice, invoice: inv.invoice, amount } as any)
  }),
)
button('c-run', runC)
button('d-run', runD)
button('a-run', runA)
button('b-run', runB)
;($('t-stop') as HTMLButtonElement).addEventListener('click', () => {
  stop = true
  log('stop requested')
})
log('ready: connect both wallets. The test wallet mnemonic lives in this browser only (signet).')
