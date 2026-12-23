/**
 * Spark key derivation — and the two incompatible schemes in use.
 *
 * | adapter | root |
 * |---|---|
 * | `SparkAdapter` (the SDK's own scheme) | `m/8797555'/{account}'` |
 * | `SparkWdkAdapter` | `m/44'/998'/{account}'/0/{index}` |
 *
 * `{account}` is the SDK's default: 0 on regtest, 1 everywhere else. Same
 * secret, two different wallets, no error to say so; the caller names one.
 *
 * `WDK_COMPAT` reproduces `@tetherto/wdk-wallet-spark`. Leaves and deposits are
 * held by the child keys, so all five must match, not just the identity.
 */

import { HDKey } from '@scure/bip32'

export type SparkDerivation = 'WDK_COMPAT' | 'SPARK_SDK'

/** Refuses an unknown name: falling through to either scheme opens a wrong, empty wallet. */
export function assertSparkDerivation(value: unknown): asserts value is SparkDerivation {
  if (value !== 'WDK_COMPAT' && value !== 'SPARK_SDK') {
    throw new Error(`Unknown Spark derivation: ${String(value)}`)
  }
}

interface SparkKeyPair {
  privateKey: Uint8Array
  publicKey: Uint8Array
}

interface SparkHdKey extends SparkKeyPair {
  hdKey: HDKey
}

/** The five keys `DefaultSparkSigner` asks a keys generator for. */
export interface SparkWalletKeys {
  identityKey: SparkKeyPair
  signingHDKey: SparkHdKey
  depositKey: SparkKeyPair
  staticDepositHDKey: SparkHdKey
  HTLCPreimageHDKey: SparkHdKey
}

/** `sparkKeysGenerator` for the SDK's signer, on the `WDK_COMPAT` paths. */
export function wdkCompatKeysGenerator(index: number): {
  deriveKeysFromSeed(seed: Uint8Array, accountNumber: number): Promise<SparkWalletKeys>
} {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error(`Invalid Spark account index: ${index}`)
  return {
    async deriveKeysFromSeed(seed, accountNumber) {
      const master = HDKey.fromMasterSeed(seed)
      const root = `m/44'/998'/${accountNumber}'/0/${index}`
      const derive = (path: string): SparkHdKey => {
        const hdKey = master.derive(path)
        if (!hdKey.privateKey || !hdKey.publicKey) throw new Error(`Spark derivation produced no key at ${path}`)
        return { hdKey, privateKey: hdKey.privateKey, publicKey: hdKey.publicKey }
      }
      const pair = ({ privateKey, publicKey }: SparkHdKey): SparkKeyPair => ({ privateKey, publicKey })
      return {
        identityKey: pair(derive(root)),
        signingHDKey: derive(`${root}/0'`),
        depositKey: pair(derive(`${root}/1'`)),
        staticDepositHDKey: derive(`${root}/2'`),
        HTLCPreimageHDKey: derive(`${root}/3'`),
      }
    },
  }
}
