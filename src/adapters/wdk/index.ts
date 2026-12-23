/**
 * WDK-backed adapters + the registry factory + module loader seam. Sub-path export
 * `@kaleidoswap/wallet-engine/adapters/wdk`. WDK modules are lazy-loaded, but these
 * adapters stay out of the main barrel so hosts supplying their own never reference
 * them.
 */
export { SparkWdkAdapter, type SparkAdapterConfig } from './SparkWdkAdapter'
export {
  LiquidWdkAdapter,
  type LiquidAdapterConfig,
  type LiquidSyncWarning,
  type LiquidSecretsStore,
  type LiquidOutputSecretsRecord,
  LIQUID_USDT_ASSET_ID,
  LIQUID_TESTNET_USDT_ASSET_ID,
} from './LiquidWdkAdapter'
export { RlnWdkAdapter, type RlnAdapterConfig } from './RlnWdkAdapter'
export { RgbLibWdkAdapter, type RgbLibAdapterConfig } from './RgbLibWdkAdapter'
export { RgbLibWasmAdapter, type RgbLibWasmAdapterConfig } from './RgbLibWasmAdapter'
export { ArkadeWdkAdapter, type ArkadeAdapterConfig } from './ArkadeWdkAdapter'
export type { ArkadeDerivation } from '../../lib/arkade-identity'
export type { SparkDerivation } from '../../lib/spark-identity'
export { createWdkRegistry, type WdkRegistryOptions } from '../../registry/createWdkRegistry'
export {
  registerWdkModule,
  hasWdkModule,
  sealWdkModuleRegistry,
  isWdkModuleRegistrySealed,
  type WdkModuleLoader,
} from './moduleLoader'
