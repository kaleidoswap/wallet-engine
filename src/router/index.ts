/** Route destinations through connected adapters using capability data. */

import { ProtocolAdapterRegistry, IProtocolAdapter } from '../adapters/IProtocolAdapter'
import { ProtocolType, Layer } from '../types/base'
import { getCapabilities } from '../capabilities'
import { liveOperationAvailable } from '../capabilities/operations'
import { classifyDestination, ClassifiedDestination } from './destination'
import { parseUnifiedReceiveURI, type UnifiedReceiveParams } from '../receive/unifiedReceive'
import {
  type Rail,
  type RoutePreference,
  layerPreferenceFor,
  compareByPreference,
  railOfKind,
} from './preference'

/** Gate for operations a protocol offers only once set up (Arkade Lightning needs an Intents solver). */
function adapterOffers(
  protocol: ProtocolType,
  adapter: IProtocolAdapter,
  operation: 'lightning-send' | 'lightning-receive',
): boolean {
  return liveOperationAvailable(protocol, operation, adapter.capabilities)
}

/** Capability-based direct settlement, including alternate protocol paths. */
function canSettleDirectly(protocol: ProtocolType, dest: ClassifiedDestination, adapter: IProtocolAdapter): boolean {
  const caps = getCapabilities(protocol)
  switch (dest.kind) {
    case 'BOLT11':
    case 'LN_ADDRESS':
      return caps.supportsLightning && adapterOffers(protocol, adapter, 'lightning-send')
    case 'BOLT12':
      // BOLT12 payment is distinct from generic Lightning support.
      return caps.supportsLightning && caps.supportsBolt12 && adapterOffers(protocol, adapter, 'lightning-send')
    case 'BTC_ONCHAIN':
    case 'BIP21':
      return caps.supportsOnchain
    case 'RGB_INVOICE':
      return caps.supportsAssets && caps.layers.some((l) => l.startsWith('RGB'))
    case 'SPARK':
      return protocol === 'SPARK'
    case 'ARKADE':
      return protocol === 'ARKADE'
    case 'LIQUID':
      return protocol === 'LIQUID'
    default:
      return false
  }
}

export interface SendRoute {
  readonly protocol: ProtocolType
  readonly layer: Layer | null
  /** True when this protocol can pay the destination directly (no swap). */
  readonly direct: boolean
}

export interface SendResolution {
  readonly destination: Readonly<Omit<ClassifiedDestination, 'candidates'> & { candidates: readonly ProtocolType[] }>
  /** Routes that can pay the destination directly, best-first. */
  readonly routes: readonly SendRoute[]
  /** The auto-selected route for lite mode (first direct route), or null. */
  readonly best: SendRoute | null
}

export interface ReceiveRoute {
  readonly protocol: ProtocolType
  readonly layer: Layer
}

/** A send route through a specific rail of a unified payment URI. */
export interface UnifiedSendRoute extends SendRoute {
  /** Which embedded rail this route pays through (lno/lightning/spark/…/onchain). */
  readonly rail: Rail
  /** The payable value for this rail (invoice/offer/address). */
  readonly value: string
}

export interface UnifiedSendResolution {
  /** The parsed unified URI (null when the input was a single raw destination). */
  readonly source: Readonly<UnifiedReceiveParams> | null
  /** Every payable rail×protocol route, ranked by preference (best first). */
  readonly routes: readonly UnifiedSendRoute[]
  /** Highest-ranked direct route; a ranking hint, not payment authorization. */
  readonly best: UnifiedSendRoute | null
}

export class CrossProtocolRouter {
  readonly #registry: ProtocolAdapterRegistry

  constructor(registry: ProtocolAdapterRegistry) {
    this.#registry = registry
  }

  /** Only adapters that are registered AND connected are eligible to route. */
  #connected(protocol: ProtocolType): IProtocolAdapter | null {
    const a = this.#registry.get(protocol)
    return a && a.isConnected() ? a : null
  }

  /**
   * Resolve how to SEND to a destination string. Lite mode uses `.best`; advanced
   * mode can offer the full `.routes` list.
   */
  resolveSend(input: string): SendResolution {
    const classified = classifyDestination(input)
    const routes: SendRoute[] = []

    for (const protocol of classified.candidates) {
      const adapter = this.#connected(protocol)
      if (!adapter) continue
      // `direct` is verified against the capability manifest, not assumed: lite
      // mode's auto-route must never claim a protocol can pay directly when the
      // manifest disagrees.
      const direct = canSettleDirectly(protocol, classified, adapter)
      routes.push(Object.freeze({ protocol, layer: classified.layer, direct }))
    }

    // Direct routes first, so `best` is always a genuinely-direct route (or null).
    routes.sort((a, b) => Number(b.direct) - Number(a.direct))
    const destination = Object.freeze({ ...classified, candidates: Object.freeze([...classified.candidates]) })
    return Object.freeze({ destination, routes: Object.freeze(routes), best: routes.find((r) => r.direct) ?? null })
  }

  /**
   * Resolve how to SEND to a UNIFIED payment URI (BIP21/BIP321) carrying several
   * rails at once. Each present rail is matched to the registered+connected
   * protocols that can settle it, then ranked by the user's `preference`, falling
   * back to Lightning-first. `.best` is lite mode's auto-route.
   *
   * A plain (non-`bitcoin:`) string falls back to `resolveSend`, so one entry
   * point handles any pasted destination.
   *
   * BIP353 (₿user@domain) is out of scope: it needs a DNS-over-HTTPS lookup the
   * dependency-free engine doesn't perform. Resolve it to a BIP321 URI in the host.
   */
  resolveUnifiedSend(uri: string, opts?: { preference?: RoutePreference }): UnifiedSendResolution {
    const parsed = parseUnifiedReceiveURI(uri)

    // Not a unified `bitcoin:` URI → treat as a single raw destination.
    if (!parsed) {
      const r = this.resolveSend(uri)
      const routes: UnifiedSendRoute[] = r.routes.map((rt) => Object.freeze({
        ...rt,
        rail: railOfKind(r.destination.kind),
        value: r.destination.value,
      }))
      return Object.freeze({ source: null, routes: Object.freeze(routes), best: routes.find((rt) => rt.direct) ?? null })
    }

    // Collect the (rail, payable value) pairs actually present in the URI.
    const railValues: Array<{ rail: Rail; value: string }> = []
    if (parsed.lightningOffer) railValues.push({ rail: 'lno', value: parsed.lightningOffer })
    if (parsed.lightningInvoice) railValues.push({ rail: 'lightning', value: parsed.lightningInvoice })
    if (parsed.sparkAddress) railValues.push({ rail: 'spark', value: parsed.sparkAddress })
    if (parsed.arkadeAddress) railValues.push({ rail: 'ark', value: parsed.arkadeAddress })
    if (parsed.rgbInvoice) railValues.push({ rail: 'rgb', value: parsed.rgbInvoice })
    if (parsed.liquidAddress) railValues.push({ rail: 'liquid', value: parsed.liquidAddress })
    if (parsed.btcAddress) railValues.push({ rail: 'onchain', value: parsed.btcAddress })

    const routes: UnifiedSendRoute[] = []
    for (const { value } of railValues) {
      // Classify each rail's value through the same single source of truth.
      const classified = classifyDestination(value)
      for (const protocol of classified.candidates) {
        const adapter = this.#connected(protocol)
        if (!adapter) continue
        routes.push(Object.freeze({
          protocol,
          layer: classified.layer,
          direct: canSettleDirectly(protocol, classified, adapter),
          // The parameter name is only a hint; a mismatched value must be
          // labelled by what the selected adapter will actually pay.
          rail: railOfKind(classified.kind),
          value,
        }))
      }
    }

    // Rank: direct routes first, then by the (per-asset) layer preference, then
    // the default Lightning-first rail order.
    const layerPref = layerPreferenceFor(opts?.preference, parsed.assetId)
    routes.sort((a, b) => {
      if (a.direct !== b.direct) return Number(b.direct) - Number(a.direct)
      return compareByPreference(a, b, layerPref)
    })

    return Object.freeze({
      source: Object.freeze(parsed),
      routes: Object.freeze(routes),
      best: routes.find((r) => r.direct) ?? null,
    })
  }

  /**
   * Which protocols can RECEIVE on a given layer, e.g. to show the available
   * "receive over Lightning / Spark / on-chain" options.
   */
  resolveReceive(layer: Layer): readonly ReceiveRoute[] {
    const out: ReceiveRoute[] = []
    for (const protocol of this.#registry.getSupportedProtocols()) {
      const caps = getCapabilities(protocol)
      if (!caps.layers.includes(layer)) continue
      const adapter = this.#connected(protocol)
      if (!adapter) continue
      if (layer === 'BTC_LN' && !adapterOffers(protocol, adapter, 'lightning-receive')) continue
      out.push(Object.freeze({ protocol, layer }))
    }
    return Object.freeze(out)
  }

  /** Connected protocols matching a host capability check. */
  resolveByCapability(predicate: (protocol: ProtocolType) => boolean): readonly ProtocolType[] {
    return Object.freeze(this.#registry.getSupportedProtocols()
      .filter((protocol) => predicate(protocol) && this.#connected(protocol) !== null))
  }
}
