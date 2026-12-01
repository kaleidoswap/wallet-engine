/**
 * RgbCore
 * -------
 * Pure, transport-agnostic translation helpers shared by every RGB-backed adapter:
 * the node-backed `RlnWdkAdapter` and the local `RgbLibWdkAdapter`. Only the
 * BACKING differs — asset, balance and status shapes are identical — so keeping
 * the mapping here is the single source of truth against drift.
 *
 * Everything here is pure: no I/O, no SDK calls, no `this`.
 */

import type { ProtocolType, Layer, UnifiedAsset, AssetBalance, TransactionStatus } from '../../types/base'
import { formatAmount } from '../../lib/amount'

/**
 * What differs between the two RGB backings: the node-backed `RGB` adapter has
 * Lightning + swaps and lists assets on the RGB-LN layer, while the local `RGB_L1`
 * adapter is on-chain only. Adapters pass their profile and share the rest.
 */
export interface RgbProfile {
  protocol: ProtocolType
  /** Layer reported for RGB asset balances (RGB_LN for the node, RGB_L1 for rgb-lib). */
  assetLayer: Layer
  supportsLightning: boolean
  supportsSwaps: boolean
}

/** Node-backed RGB over an rgb-lightning-node (Lightning + swaps). */
export const RLN_PROFILE: RgbProfile = {
  protocol: 'RGB_LN',
  assetLayer: 'RGB_LN',
  supportsLightning: true,
  supportsSwaps: true,
}

/** Local rgb-lib RGB-L1 (on-chain only, no Lightning/swaps). */
export const RGB_L1_PROFILE: RgbProfile = {
  protocol: 'RGB_L1',
  assetLayer: 'RGB_L1',
  supportsLightning: false,
  supportsSwaps: false,
}

/** Map an RGB node/lib status string → domain TransactionStatus. */
export function mapRgbStatus(s?: string): TransactionStatus {
  const v = (s ?? '').toLowerCase()
  if (v.includes('succeed') || v.includes('settled') || v === 'paid') return 'confirmed'
  if (v.includes('fail')) return 'failed'
  return 'pending'
}

/** Build the unified BTC asset entry for an RGB wallet from its spendable total. */
export function rgbBtcAsset(total: number, profile: RgbProfile): UnifiedAsset {
  return {
    id: 'BTC',
    name: 'Bitcoin',
    ticker: 'BTC',
    precision: 8,
    protocol: profile.protocol,
    layer: 'BTC_L1',
    balance: makeBalance(total, 8),
    capabilities: {
      canSend: true,
      canReceive: true,
      canSwap: profile.supportsSwaps,
      supportsLightning: profile.supportsLightning,
      supportsOnchain: true,
    },
  }
}

/** Map a raw RGB NIA (fungible) asset record → UnifiedAsset for the given profile. */
export function rgbNiaAsset(
  raw: {
    asset_id: string
    name?: string
    ticker?: string
    precision?: number | string
    balance?: RgbBalanceLike
  },
  profile: RgbProfile
): UnifiedAsset {
  return {
    id: raw.asset_id,
    name: raw.name ?? raw.ticker ?? raw.asset_id,
    ticker: raw.ticker ?? raw.asset_id?.slice(0, 6),
    precision: Number(raw.precision ?? 0),
    protocol: profile.protocol,
    layer: profile.assetLayer,
    balance: rgbAssetBalance(raw.balance, Number(raw.precision ?? 0)),
    capabilities: {
      canSend: true,
      canReceive: true,
      canSwap: profile.supportsSwaps,
      supportsLightning: profile.supportsLightning,
      supportsOnchain: true,
    },
  }
}

/**
 * Map a raw rgb-lib Balance ({ settled, future, spendable }) → domain AssetBalance.
 * `future` is the projected total (confirmed + incoming), so it is the "owned"
 * amount; `spendable` is what can be sent now. Uses `||` not `??`, so a
 * present-but-zero `spendable` doesn't hide a real `settled`/`future` — a
 * just-received asset has spendable: 0 but a non-zero balance.
 */
export type RgbBalanceLike = {
  spendable?: number | string | bigint
  settled?: number | string | bigint
  future?: number | string | bigint
  available?: number | string | bigint
  total?: number | string | bigint
  pending?: number | string | bigint
  offchain_outbound?: number | string | bigint
  offchain_inbound?: number | string | bigint
  locked?: number | string | bigint
}

export function rgbAssetBalance(raw?: RgbBalanceLike, precision = 0): AssetBalance {
  const b = raw ?? {}
  const settled = toFiniteNumber(b.settled ?? b.total ?? 0)
  const future = toFiniteNumber(b.future ?? b.pending ?? settled)
  const spendable = toFiniteNumber(b.spendable ?? b.available ?? settled)
  const owned = toFiniteNumber(
    b.future ?? b.pending ?? b.settled ?? b.total ?? b.spendable ?? b.available ?? 0,
  )
  return {
    total: owned,
    available: spendable,
    pending: Math.max(0, future - settled),
    locked: toFiniteNumber(b.offchain_outbound ?? b.locked ?? 0),
    settled,
    future,
    spendable,
    offchain_outbound: toFiniteNumber(b.offchain_outbound ?? b.locked ?? 0),
    offchain_inbound: toFiniteNumber(b.offchain_inbound ?? 0),
    totalDisplay: formatAmount(owned, precision),
    availableDisplay: formatAmount(spendable, precision),
  } as AssetBalance
}

function makeBalance(total: number, precision: number): AssetBalance {
  return {
    total,
    available: total,
    pending: 0,
    totalDisplay: formatAmount(total, precision),
    availableDisplay: formatAmount(total, precision),
  }
}

function toFiniteNumber(value: number | string | bigint | null | undefined): number {
  if (typeof value === 'bigint') return Number(value)
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

export type RgbAssetSchema = 'Nia' | 'Ifa' | 'Bfa' | 'Uda' | 'Cfa'

/** A media file an RGB contract commits to, by digest; hosts fetch the bytes separately. */
export interface RgbMediaRef {
  digest: string
  mime: string
}

/** The single token of a UDA (collectible). */
export interface RgbUdaToken {
  index: number
  ticker: string | null
  name: string | null
  details: string | null
  embeddedMedia: boolean
  media: RgbMediaRef | null
  attachments: Record<number, RgbMediaRef>
  reserves: boolean
}

/** The per-schema lists of an rgb-lib/RLN `listAssets`, each tagged with its schema. */
export function rgbListedAssets(res: any): Array<{ raw: any; schema: RgbAssetSchema }> {
  if (Array.isArray(res)) return res.map((raw) => ({ raw, schema: 'Nia' as const }))
  const lists: Array<[RgbAssetSchema, unknown]> = [
    ['Nia', res?.nia],
    ['Ifa', res?.ifa],
    ['Bfa', res?.bfa],
    ['Uda', res?.uda],
    ['Cfa', res?.cfa],
  ]
  return lists.flatMap(([schema, list]) => (Array.isArray(list) ? list.map((raw) => ({ raw, schema })) : []))
}

export function rgbMediaRef(raw: any): RgbMediaRef | null {
  const digest = raw?.digest
  if (typeof digest !== 'string' || !digest) return null
  return { digest, mime: typeof raw?.mime === 'string' ? raw.mime : 'application/octet-stream' }
}

export function rgbUdaToken(raw: any): RgbUdaToken | null {
  if (!raw || typeof raw !== 'object') return null
  const attachments: Record<number, RgbMediaRef> = {}
  const rawAttachments = raw.attachments instanceof Map ? Object.fromEntries(raw.attachments) : raw.attachments
  for (const [k, v] of Object.entries(rawAttachments ?? {})) {
    const ref = rgbMediaRef(v)
    if (ref && Number.isInteger(Number(k))) attachments[Number(k)] = ref
  }
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return {
    index: Number(raw.index ?? 0),
    ticker: str(raw.ticker),
    name: str(raw.name),
    details: str(raw.details),
    embeddedMedia: Boolean(raw.embeddedMedia ?? raw.embedded_media),
    media: rgbMediaRef(raw.media),
    attachments,
    reserves: Boolean(raw.reserves),
  }
}

/**
 * Map a listed RGB asset of any schema. A UDA is one indivisible token, so its
 * ticker falls back to the token's and its precision is the contract's (0 in practice).
 */
export function rgbListedAsset(
  raw: any,
  schema: RgbAssetSchema,
  profile: RgbProfile,
  normalize: (a: any) => Parameters<typeof rgbNiaAsset>[0] = (a) => a,
): UnifiedAsset {
  const token = schema === 'Uda' ? rgbUdaToken(raw?.token) : null
  const base = normalize(raw)
  const asset = rgbNiaAsset({ ...base, ticker: base.ticker ?? token?.ticker ?? undefined }, profile)
  const metadata: Record<string, unknown> = { schema }
  const details = typeof raw?.details === 'string' && raw.details ? raw.details : null
  if (details) metadata.details = details
  const media = rgbMediaRef(raw?.media)
  if (media) metadata.media = media
  if (token) metadata.token = token
  if (schema === 'Uda' || schema === 'Cfa') metadata.collectible = true
  asset.metadata = metadata
  return asset
}
