/**
 * Swap venues — sub-path export `@kaleidoswap/wallet-engine/swap`, kept out of the
 * adapter-free main barrel.
 *
 *  - `BoltzChainSwap`   — BTC <-> L-BTC chain swaps (maker `/v2`, Boltz protocol).
 */

export {
  KaleidoswapSwapStore,
  type KaleidoswapSwapRecord,
  type KaleidoswapSwapState,
} from './kaleidoswap-swap-store'

export {
  BoltzChainSwap,
  nextPhase,
  type BoltzChainSwapConfig,
  type CreateChainSwapParams,
} from './BoltzChainSwap'

export {
  EsploraChainDataProvider,
  EsploraChainDataError,
  type EsploraChainDataOptions,
} from '../lib/esplora-chain-data'

export {
  BoltzChainSwapStore,
  type BoltzChainAsset,
  type BoltzChainSwapPhase,
  type BoltzChainSwapRecord,
} from './boltz-swap-store'

export {
  ArkadeIntentsStore,
  type ArkadeIntentsFundingMarker,
  type ArkadeIntentsRecord,
  type ArkadeIntentsStoreScope,
} from './arkade-intents-store'

export {
  boltzSwapClientManager,
  resolveBoltzBaseUrl,
  type BoltzClientConfig,
  type BoltzNetwork,
} from '../lib/boltz-swap-client-manager'
