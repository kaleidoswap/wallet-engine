/**
 * Arkade identity derivation — and the two incompatible paths in use.
 *
 * | adapter | path | coin type |
 * |---|---|---|
 * | `ArkadeAdapter` (via `arkade-client-manager`) | `m/86'/{coin}'/0'/0/0` | hardened |
 * | `ArkadeWdkAdapter` | `m/86'/{coin}/0'/0/{index}` | **not** hardened |
 *
 * `ArkadeWdkAdapter` opens the first wallet instead when its config says
 * `derivation: 'BIP86_HARDENED'`.
 *
 * Same mnemonic, two different wallets, no error to say so. Switching adapters
 * on one seed opens an empty wallet with the funds in the derivation it left,
 * so the choice is named by the caller and never defaulted.
 *
 * `WDK_COMPAT` reproduces `@arkade-os/wdk@0.1.4`, unhardened level included,
 * and is verified byte-identical against the live wallets.
 */

import { HDKey } from '@scure/bip32'
import { resolveWalletSeed } from './wallet-seed'

/** Which of the two incompatible derivations to use. Never defaulted. */
export type ArkadeDerivation = 'WDK_COMPAT' | 'BIP86_HARDENED'

/** Refuses an unknown name: falling through to either path opens a wrong, empty wallet. */
export function assertArkadeDerivation(value: unknown): asserts value is ArkadeDerivation {
  if (value !== 'WDK_COMPAT' && value !== 'BIP86_HARDENED') {
    throw new Error(`Unknown Arkade derivation: ${String(value)}`)
  }
}

/** Coin-type index: 0 for mainnet, 1 for every test network. */
function coinType(network: string | undefined): '0' | '1' {
  return ['bitcoin', 'mainnet'].includes(String(network)) ? '0' : '1'
}

/** The BIP-32 path. `WDK_COMPAT`'s unhardened coin type is deliberate. */
export function arkadeDerivationPath(
  derivation: ArkadeDerivation,
  network: string | undefined,
  index = 0,
): string {
  const coin = coinType(network)
  return derivation === 'WDK_COMPAT'
    ? `m/86'/${coin}/0'/0/${index}`
    : `m/86'/${coin}'/0'/0/${index}`
}

/**
 * Derive the 32-byte private key for an Arkade account.
 *
 * For an nsec or hex secret each derivation follows the adapter it names:
 * `WDK_COMPAT` HD-derives from it, `BIP86_HARDENED` uses it as the key itself,
 * which leaves no further accounts to index.
 */
export function deriveArkadeIdentityKey(
  secret: string,
  options: { derivation: ArkadeDerivation; network?: string; index?: number },
): Uint8Array {
  assertArkadeDerivation(options.derivation)
  const index = options.index ?? 0
  const seed = resolveWalletSeed(secret)
  // 32 bytes is an nsec or hex key; a BIP-39 seed is always 64.
  if (options.derivation === 'BIP86_HARDENED' && seed.length === 32) {
    if (index !== 0) throw new Error('An nsec or hex Arkade secret has a single account (index 0)')
    return seed
  }
  const path = arkadeDerivationPath(options.derivation, options.network, index)
  const master = HDKey.fromMasterSeed(seed)
  const hd = master.derive(path)
  if (!hd.privateKey) throw new Error(`Arkade identity derivation produced no private key at ${path}`)
  return hd.privateKey
}
