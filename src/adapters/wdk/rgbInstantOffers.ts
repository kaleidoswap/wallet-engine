/**
 * Pre-signed RGB sales ("instant offers"): the mapping between rgb-lib-wasm's
 * presigned-sale objects and the wallet-engine contract, with no wallet state.
 */

import { ProtocolError } from '../../types/base'
import type {
  RgbInstantOffer,
  RgbInstantOfferListing,
  RgbInstantOfferPackage,
  RgbInstantOfferStage,
  RgbInstantOfferTerms,
} from '../IProtocolAdapter'

/** The IRgbInstantOfferOperations methods, hidden when the wasm build lacks the bindings. */
export const INSTANT_OFFER_METHODS = [
  'getInstantOfferCapacity',
  'prepareInstantOfferOutput',
  'createInstantOffer',
  'getInstantOffer',
  'listInstantOffers',
  'cancelInstantOffer',
  'syncInstantOffers',
  'beginInstantOfferPurchase',
  'completeInstantOfferPurchase',
  'abortInstantOfferPurchase',
] as const

/** A market fee may take at most this share of the price (design D5). */
export const MARKET_FEE_MAX_SHARE = 0.05

/** Confirmations a bought asset needs before it settles. */
export const INSTANT_OFFER_MIN_CONFIRMATIONS = 3

/** Sats on the output a listing move creates (returned to the seller in the payout). */
export const INSTANT_OFFER_OUTPUT_SATS = 1000

export function instantOffersUnsupported(): ProtocolError {
  return new ProtocolError(
    'Instant offers are not available in this rgb-lib-wasm build',
    'RGB_L1',
    'NOT_SUPPORTED',
  )
}

export function offerInvalid(message: string): ProtocolError {
  return new ProtocolError(message, 'RGB_L1', 'OFFER_INVALID')
}

/** A decimal string of a positive integer amount (base units or sats). */
export function toAmountString(value: unknown, what: string): string {
  const s = typeof value === 'bigint' ? value.toString() : String(value ?? '').trim()
  if (!/^[1-9][0-9]*$/.test(s)) {
    throw new ProtocolError(`Invalid ${what}: ${String(value)}`, 'RGB_L1', 'INVALID_PARAMS')
  }
  return s
}

function bigintString(value: unknown): string {
  return typeof value === 'bigint' ? value.toString() : String(value ?? '0')
}

const STAGES: Record<string, RgbInstantOfferStage> = {
  Open: 'ready',
  Cancelling: 'cancelling',
  Sold: 'sold',
  Cancelled: 'cancelled',
}

/** The v1 package of an offer listed by this wallet (rgb-lib's PresignedOffer). */
export function toInstantOfferPackage(raw: any): RgbInstantOfferPackage {
  const outpoint = String(raw?.sellerOutpoint ?? '')
  const [txid, vout] = outpoint.split(':')
  return {
    version: 1,
    transferId: outpoint,
    assetId: String(raw?.assetId ?? ''),
    amount: bigintString(raw?.amount),
    priceSats: bigintString(raw?.priceSats),
    psbt: String(raw?.psbt ?? ''),
    consignment: String(raw?.consignment ?? ''),
    templateTxid: String(raw?.templateTxid ?? ''),
    sellerOutpoint: { txid: txid ?? '', vout: Number(vout ?? 0) },
    sellerInputIndex: 1,
    sellerPayoutVout: 1,
    receiverVout: 2,
    protocolState: '',
    media: raw?.media && typeof raw.media === 'object' ? { ...(raw.media as Record<string, string>) } : {},
  }
}

export function toInstantOffer(raw: any): RgbInstantOffer {
  const listing = toInstantOfferPackage(raw)
  const spending = raw?.spendingTxid
  return {
    offerId: listing.transferId,
    assetId: listing.assetId,
    amount: listing.amount,
    priceSats: listing.priceSats,
    stage: STAGES[String(raw?.status)] ?? 'ready',
    createdAt: Number(raw?.createdAt ?? 0),
    ...(spending ? { txid: String(spending) } : {}),
    listing,
  }
}

/** A listing in either accepted shape, checked against what the page displayed. */
export interface NormalizedListing {
  psbt: string
  consignment: string
  templateTxid: string
  sellerOutpoint: string
  assetId: string
  amount: string
  priceSats: string
  media?: Record<string, string>
}

export function normalizeListing(listing: RgbInstantOfferListing, offer: RgbInstantOfferTerms): NormalizedListing {
  const l = listing as Record<string, any>
  if (!l || typeof l !== 'object') throw offerInvalid('The listing is missing')
  if (l.version != null && l.version !== 1) throw offerInvalid(`Unsupported listing version ${String(l.version)}`)
  for (const field of ['psbt', 'consignment', 'templateTxid'] as const) {
    if (typeof l[field] !== 'string' || !l[field]) throw offerInvalid(`The listing has no ${field}`)
  }
  if (l.version === 1 && (l.sellerInputIndex !== 1 || l.sellerPayoutVout !== 1 || l.receiverVout !== 2)) {
    throw offerInvalid('The listing does not use the shared layout')
  }
  const op = l.sellerOutpoint
  const sellerOutpoint =
    typeof op === 'string' ? op : op && typeof op === 'object' ? `${String(op.txid)}:${Number(op.vout)}` : ''
  if (!/^[0-9a-f]{64}:[0-9]+$/i.test(sellerOutpoint)) throw offerInvalid('The listing has no seller outpoint')
  const assetId = String(offer?.assetId ?? '')
  if (!assetId.startsWith('rgb:')) {
    throw new ProtocolError('The offer needs an RGB asset id', 'RGB_L1', 'INVALID_PARAMS')
  }
  const amount = toAmountString(offer?.amount, 'amount')
  const priceSats = toAmountString(offer?.priceSats, 'price')
  // a package that names its terms must name the displayed ones
  if (l.assetId != null && String(l.assetId) !== assetId) throw offerInvalid('The listing is for another asset')
  if (l.amount != null && bigintString(l.amount) !== amount) throw offerInvalid('The listing sells another amount')
  if (l.priceSats != null && bigintString(l.priceSats) !== priceSats) {
    throw offerInvalid('The listing has another price')
  }
  return {
    psbt: l.psbt,
    consignment: l.consignment,
    templateTxid: l.templateTxid,
    sellerOutpoint: sellerOutpoint.toLowerCase(),
    assetId,
    amount,
    priceSats,
    ...(l.media && typeof l.media === 'object' ? { media: l.media as Record<string, string> } : {}),
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export function base64ToBytes(b64: string): Uint8Array {
  try {
    return Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0))
  } catch {
    throw offerInvalid('The consignment is not base64')
  }
}

function messageOf(e: unknown): string {
  if (typeof e === 'string') return e
  const m = (e as { message?: unknown })?.message
  return typeof m === 'string' ? m : String(e)
}

/** rgb-lib's instant-offer errors as wallet-engine codes; other errors pass through. */
export function instantOfferError(e: unknown): unknown {
  if (e instanceof ProtocolError) return e
  const message = messageOf(e)
  if (message.startsWith('Invalid pre-signed listing')) {
    const unavailable = /unavailable|already spent/.test(message)
    return new ProtocolError(message, 'RGB_L1', unavailable ? 'OFFER_UNAVAILABLE' : 'OFFER_INVALID')
  }
  if (message.startsWith('Cannot pre-sign the sale')) return new ProtocolError(message, 'RGB_L1', 'INVALID_REQUEST')
  if (message.startsWith('Asset with id') && message.endsWith('not found')) {
    return new ProtocolError(message, 'RGB_L1', 'ASSET_NOT_FOUND')
  }
  if (message.startsWith('Insufficient bitcoins') || message.includes('InsufficientBitcoins')) {
    return new ProtocolError(message, 'RGB_L1', 'INSUFFICIENT_FUNDS')
  }
  return e
}

/** The amount of `assetId` an unspent holds alone and settled, or null. */
export function soleSettledAmount(
  allocations: Array<{ asset_id?: string | null; assignment: unknown; settled: boolean }>,
  assetId: string,
): bigint | null {
  if (allocations.length === 0) return null
  let total = 0n
  for (const a of allocations) {
    const fungible = (a.assignment as { Fungible?: unknown } | null)?.Fungible
    if (a.asset_id !== assetId || !a.settled || fungible == null) return null
    total += BigInt(fungible as number | bigint | string)
  }
  return total > 0n ? total : null
}
