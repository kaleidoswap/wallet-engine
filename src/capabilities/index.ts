/** Protocol differences are data consumed by routing and disclosure. */

import { ProtocolType, Layer } from '../types/base'

export type LightningFeeBudget =
  | {
      kind: 'fixed'
      /** Fee ceiling used when the caller does not provide `maxFeeSats`. */
      defaultMaxFeeSats: number
      /** Whether the adapter still accepts the legacy `maxFee` request field. */
      legacyMaxFeeAlias?: boolean
    }
  | {
      kind: 'proportional'
      /** Fee ceiling in basis points when the caller does not provide `maxFeeSats`. */
      defaultMaxFeeBps: number
    }

export interface ProtocolCapabilities {
  protocol: ProtocolType
  /** Layers this protocol can move value on. */
  layers: Layer[]

  // --- Receive / send surface ---
  supportsOnchain: boolean
  supportsLightning: boolean
  /** BOLT12 offer support, distinct from BOLT11 Lightning support. */
  supportsBolt12: boolean
  /** Can hold/transfer non-BTC assets (RGB assets, Liquid assets, Spark tokens). */
  supportsAssets: boolean
  /** Native swap capability exposed by the protocol/module. */
  supportsSwaps: boolean

  /** Resolve non-Lightning payment terms through decodeInvoice before policy evaluation. */
  decodesNativePaymentTerms?: boolean
  /** Maximum Lightning fee debited in addition to the invoice principal. */
  lightningFeeBudget?: LightningFeeBudget

  // --- Behavioural quirks the UI/router must know about ---
  /** Spark: transfers are zero-fee. */
  zeroFee: boolean
  /** Receive address is static/reusable for the wallet (Spark static, Arkade). */
  staticReceiveAddress: boolean
  /** Arkade: on-chain "boarding" address to fund the off-chain account. */
  boarding: boolean
  /** Invoices expire (LN / Spark / Liquid-Lightning) → needs a refresh story. */
  invoiceExpiry: boolean
  /** Needs a Lightning channel / inbound liquidity before it can receive over LN. */
  needsChannelLiquidity: boolean

  // --- Provenance / migration ---
  /** The backing WDK package, or null if still on a native SDK / not yet wired. */
  wdkModule: string | null
  /** Maturity of the backing module — drives whether native fallback stays on. */
  maturity: 'beta' | 'stable'
}

export const SPARK_LIGHTNING_FEE_BUDGET = {
  kind: 'fixed',
  defaultMaxFeeSats: 1000,
  legacyMaxFeeAlias: true,
} as const satisfies LightningFeeBudget

export const ARKADE_LIGHTNING_FEE_BUDGET = {
  kind: 'proportional',
  defaultMaxFeeBps: 300,
} as const satisfies LightningFeeBudget

/**
 * Single source of truth for what each protocol can do, keyed by ProtocolType.
 * 'BTC' is the abstract on-chain-only base.
 */
export const PROTOCOL_CAPABILITIES: Record<ProtocolType, ProtocolCapabilities> = {
  BTC: {
    protocol: 'BTC',
    layers: ['BTC_L1'],
    supportsOnchain: true,
    supportsLightning: false,
    supportsBolt12: false, // no adapter has an offer flow — see the field JSDoc
    supportsAssets: false,
    supportsSwaps: false,
    zeroFee: false,
    staticReceiveAddress: false,
    boarding: false,
    invoiceExpiry: false,
    needsChannelLiquidity: false,
    wdkModule: null,
    maturity: 'stable',
  },
  SPARK: {
    protocol: 'SPARK',
    decodesNativePaymentTerms: true,
    lightningFeeBudget: SPARK_LIGHTNING_FEE_BUDGET,
    layers: ['BTC_SPARK', 'SPARK_SPARK', 'BTC_LN'],
    supportsOnchain: true, // via static/single-use deposit addresses
    supportsLightning: true,
    supportsBolt12: false, // no adapter has an offer flow — see the field JSDoc
    supportsAssets: true, // Spark tokens
    supportsSwaps: false, // swaps handled by the cross-protocol router / Flashnet
    zeroFee: true,
    staticReceiveAddress: true,
    boarding: false,
    invoiceExpiry: true,
    needsChannelLiquidity: false, // Spark has no LN channels to manage
    wdkModule: '@tetherto/wdk-wallet-spark',
    maturity: 'beta',
  },
  ARKADE: {
    protocol: 'ARKADE',
    lightningFeeBudget: ARKADE_LIGHTNING_FEE_BUDGET,
    layers: ['BTC_ARKADE', 'ARKADE_ARKADE', 'BTC_LN'],
    supportsOnchain: true, // boarding
    // Via Arkade Intents; a connected adapter lists `lightning-send` /
    // `lightning-receive` only while a solver venue is live.
    supportsLightning: true,
    supportsBolt12: false, // no adapter has an offer flow — see the field JSDoc
    supportsAssets: true,
    supportsSwaps: false,
    zeroFee: false,
    staticReceiveAddress: true,
    boarding: true,
    invoiceExpiry: true,
    needsChannelLiquidity: false,
    // The Arkade adapter builds on `@arkade-os/sdk` directly; `@arkade-os/wdk`
    // is no longer a dependency of this path and installing it buys nothing.
    wdkModule: '@arkade-os/sdk',
    maturity: 'beta',
  },
  BARK: {
    protocol: 'BARK',
    layers: ['BTC_BARK', 'BTC_L1', 'BTC_LN'],
    supportsOnchain: true, // boarding + offboard/sendOnchain
    supportsLightning: true, // the Ark server gateways it — no Boltz, no channels
    // The bindings expose payLightningOffer, but this adapter's send path does
    // not route `lno1…` yet — see the B-F5 regression test.
    supportsBolt12: false,
    supportsAssets: false, // BTC only
    supportsSwaps: false,
    zeroFee: false,
    // Bark hands out a fresh address per call and rotates key indices.
    staticReceiveAddress: false,
    boarding: true,
    invoiceExpiry: true,
    needsChannelLiquidity: false,
    wdkModule: '@secondts/bark',
    maturity: 'beta',
  },
  RGB_LN: {
    protocol: 'RGB_LN',
    layers: ['BTC_L1', 'BTC_LN', 'RGB_L1', 'RGB_LN'],
    supportsOnchain: true,
    supportsLightning: true,
    supportsBolt12: false, // no adapter has an offer flow — see the field JSDoc
    supportsAssets: true, // RGB assets (USDT, XAUT)
    supportsSwaps: true, // RGB-LN atomic swaps via the maker
    zeroFee: false,
    staticReceiveAddress: false,
    boarding: false,
    invoiceExpiry: true,
    needsChannelLiquidity: true, // RGB-LN needs channels / LSPS1
    wdkModule: '@kaleidoswap/wdk-wallet-rln',
    maturity: 'beta',
  },
  RGB_L1: {
    protocol: 'RGB_L1',
    layers: ['BTC_L1', 'RGB_L1'],
    supportsOnchain: true,
    supportsLightning: false, // rgb-lib is on-chain only — no channels
    supportsBolt12: false, // no adapter has an offer flow — see the field JSDoc
    supportsAssets: true, // RGB assets (USDT, XAUT) on L1
    supportsSwaps: false, // RGB-LN atomic swaps need the node-backed RGB path
    zeroFee: false,
    staticReceiveAddress: false,
    boarding: false,
    invoiceExpiry: true, // RGB invoices expire
    needsChannelLiquidity: false,
    wdkModule: '@utexo/wdk-wallet-rgb',
    maturity: 'beta',
  },
  LIQUID: {
    protocol: 'LIQUID',
    layers: ['BTC_LIQUID', 'LIQUID_ASSET'],
    supportsOnchain: true, // Liquid is its own L1
    supportsLightning: false, // (Boltz could add this later → flag, not new method)
    supportsBolt12: false, // no adapter has an offer flow — see the field JSDoc
    supportsAssets: true, // USDt on Liquid = lite-mode "USD"
    supportsSwaps: false,
    zeroFee: false,
    staticReceiveAddress: false,
    boarding: false,
    invoiceExpiry: false,
    needsChannelLiquidity: false,
    wdkModule: '@kaleidoswap/wdk-wallet-liquid',
    maturity: 'beta',
  },
}

export function getCapabilities(protocol: ProtocolType): ProtocolCapabilities {
  return PROTOCOL_CAPABILITIES[protocol]
}

/** Protocols that can settle a given layer — used by the cross-protocol router. */
export function protocolsForLayer(layer: Layer): ProtocolType[] {
  return (Object.values(PROTOCOL_CAPABILITIES) as ProtocolCapabilities[])
    .filter((c) => c.layers.includes(layer))
    .map((c) => c.protocol)
}
