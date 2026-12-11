/**
 * @kaleidoswap/wallet-engine
 * Headless multi-protocol Bitcoin L2 wallet engine — one `IProtocolAdapter`
 * contract over Spark, RGB-LN, RGB-L1, Liquid and Arkade, with a cross-protocol
 * router, BIP321 unified receive and lite/advanced disclosure.
 *
 * This barrel is deliberately SDK-free; adapters live behind their own subpaths.
 */

// Types
export * from './types/base'
export * from './types/cross-l2'
export type { BarkConfig, BarkBalance, BarkMaintenanceReport } from './types/bark.js'
export type { BarkReactNativeConfig, BarkWalletInfo, BarkFeeEstimate, BarkValue } from './types/bark-native.js'
export type { SparkConfig, SparkTransfer, SparkLightningInvoice, SparkLightningSend, SparkNodeInfo } from './types/spark'
export type { ArkadeConfig, ArkadeVtxo, ArkadeBalance, ArkadeTransaction } from './types/arkade'
export type { RgbConfig, RgbAssetMetadata, RgbChannel, RgbInvoice, RgbTransfer, KaleidoswapQuote, RgbNodeInfo, TradingPair } from './types/rgb'
export * from './types/flashnet'
export * from './types/simplicity'

// SDK-free, transport-neutral Lightning payment contract. Concrete transports
// remain opt-in subpaths and are deliberately not imported by this barrel.
export * from './lightning'

// Adapter interface
export {
  type IProtocolAdapter,
  type ICoreProtocolAdapter,
  type BaseProtocolConfig,
  type ProtocolConfig,
  type IProtocolAdapterFactory,
  // Capability-group interfaces (compose into IProtocolAdapter; implement directly for stronger typing).
  type IKeysendOperations,
  type ISigningOperations,
  type IOnchainOperations,
  type ISimplicityOperations,
  type IRgbOperations,
  type IRgbHtlcOperations,
  type IRgbInstantOfferOperations,
  type RgbInstantOffer,
  type RgbInstantOfferBuyParams,
  type RgbInstantOfferListing,
  type RgbInstantOfferPackage,
  type RgbInstantOfferPurchase,
  type RgbInstantOfferStage,
  type RgbInstantOfferTerms,
  type IRgbMintOperations,
  type IRgbMintReceiptOperations,
  type IRgbBurnOperations,
  type RgbBurnParams,
  type RgbBurnResult,
  type RgbReceivedMintReceipt,
  type IRgbPreviewOperations,
  type RgbPsbtSummary,
  type RgbReceivedMint,
  type RgbHtlcOperation,
  type RgbHtlcOperationStatus,
  type RgbHtlcAllocation,
  type IBackupOperations,
  type ISparkOperations,
  type IArkadeOperations,
  type IBarkOperations,
  type ISwapOperations,
  type ISwapRecoveryOperations,
  type IExtensibleAdapter,
  // Capability narrowing helpers.
  asSwapOperations,
  asSwapRecoveryOperations,
  asRgbOperations,
  asRgbHtlcOperations,
  asRgbInstantOfferOperations,
  asRgbMintOperations,
  asRgbMintReceiptOperations,
  asRgbBurnOperations,
  asSigningOperations,
  asSimplicityOperations,
  asBackupOperations,
  asSparkOperations,
  asArkadeOperations,
  asBarkOperations,
  ProtocolAdapterRegistry,
} from './adapters/IProtocolAdapter'

export type {
  KaleidoswapSwapRecord,
  KaleidoswapSwapState,
} from './swap/kaleidoswap-swap-store'

// Capability manifest (differences-as-data backbone)
export { PROTOCOL_CAPABILITIES, getCapabilities, protocolsForLayer, type ProtocolCapabilities } from './capabilities'

// Operation-level capability manifest (per-adapter `capabilities` field)
export {
  PROTOCOL_OPERATIONS,
  ARKADE_LIGHTNING_OPERATIONS,
  CONDITIONAL_OPERATIONS,
  getProtocolOperations,
  liveOperationAvailable,
  protocolSupportsOperation,
  type ProtocolCapability,
} from './capabilities/operations'

// Platform ports (injected per host)
export type {
  IStorageProvider,
  IRuntimeProvider,
  PlatformContext,
  Logger,
  IChainDataProvider,
  ChainKind,
  ChainTransaction,
  ChainTxInput,
  ChainTxOutput,
  ChainOutspend,
} from './ports'
// Platform injection — consumers call setPlatform() once at startup to supply
// storage/runtime/logger (extension: chrome.storage-backed; RN: AsyncStorage-backed).
// Engine modules that persist state (e.g. Spark sent-token records) read getPlatform().storage.
export { setPlatform, getPlatform, getLogger, consoleLogger } from './ports'

// Shared constants
export { LIQUID_USDT_ASSET_ID, LIQUID_TESTNET_USDT_ASSET_ID } from './constants'

// Adapters are deliberately NOT exported here — they pull heavy SDK/WDK weight an
// extension host does not want. Import them from the opt-in sub-paths:
//   @kaleidoswap/wallet-engine/adapters/native | /adapters/wdk | /swap

// Cross-protocol router (chooses BETWEEN protocols)
export {
  CrossProtocolRouter,
  type SendRoute,
  type SendResolution,
  type ReceiveRoute,
  type UnifiedSendRoute,
  type UnifiedSendResolution,
} from './router'
export {
  classifyDestination,
  sparkAddressNetwork,
  type ClassifiedDestination,
  type DestinationKind,
  type SparkAddressNetwork,
} from './router/destination'
export {
  DEFAULT_RAIL_ORDER,
  layerPreferenceFor,
  railOfKind,
  type Rail,
  type RoutePreference,
} from './router/preference'

// Unified receive QR (single BIP21 with embedded LN/Ark/Spark/Liquid/RGB)
export {
  buildUnifiedReceiveURI,
  parseUnifiedReceiveURI,
  receiveMethodsOf,
  type UnifiedReceiveParams,
} from './receive/unifiedReceive'

// Lite/Advanced disclosure model
export {
  policyFor,
  liteBucketOf,
  aggregateForLite,
  LITE_USD,
  type DisclosureLevel,
  type DisclosurePolicy,
  type LiteBucket,
  type LiteBalances,
} from './disclosure'

// Arkade VTXO lifecycle + delegator management (platform-agnostic core).
// @arkade-os/sdk is referenced by TYPE only, so this is safe for the SDK-free root
// barrel. Consumers supply the VtxoManager/Wallet from the native client manager.
export {
  runArkadeVtxoLifecycle,
  delegateSpendableVtxos,
  getArkadeDelegateInfo,
  resolveArkadeLifecycleSettings,
  sanitizeDelegatorUrl,
  sanitizeDelegationEnabled,
  sanitizeVtxoThresholdSeconds,
  ARKADE_DELEGATOR_URLS,
  DEFAULT_DELEGATOR_URL,
  DEFAULT_VTXO_THRESHOLD_SECONDS,
  type ArkadeNetwork,
  type ArkadeLifecycleSettings,
  type ArkadeLifecycleRunConfig,
  type ArkadeLifecycleCallbacks,
  type ArkadeRecoverableBalance,
  type ArkadeVtxoLifecycleResult,
  type ArkadeDelegateResult,
  type ArkadeDelegateInfo,
} from './lib/arkade-vtxo-lifecycle'

// Manager
export {
  ProtocolManager,
  type ProtocolManagerConfig,
  type BalanceRefreshResult,
} from './manager/ProtocolManager'
export {
  evaluatePolicy,
  enforcePolicy,
  PolicyError,
  type SigningPolicy,
  type CapabilityGrant,
  type PolicyRequest,
  type PolicyOperation,
  type PolicyDecision,
} from './policy'

// Utilities
export { networkTypeToProtocol, protocolToNetworkType } from './utils'
