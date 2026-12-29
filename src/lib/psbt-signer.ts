/**
 * PSBT signing helper: parses a PSBT, derives the keys matching the BIP32
 * derivation paths in its input entries, and signs every signable input.
 *
 * Invariants:
 *  - Never fabricates a signature — returns { unchanged: true } when nothing can
 *    be signed.
 *  - Signs only inputs whose PSBT carries explicit BIP32 metadata; scanning paths
 *    would be O(accounts × gap) and too slow for the background worker.
 *  - Throws on malformed input so the caller can surface an error to the dApp.
 */

import { Address, NETWORK, OutScript, RawTx, SigHash, TEST_NETWORK, Transaction } from '@scure/btc-signer'
import { base64 } from '@scure/base'
import { HDKey } from '@scure/bip32'
import { resolveWalletSeed } from './wallet-seed'
import { hexToBytes, bytesToHex } from '@noble/hashes/utils.js'

// PSBT magic bytes: 0x70736274ff ("psbt" + separator 0xff)
const PSBT_MAGIC = new Uint8Array([0x70, 0x73, 0x62, 0x74, 0xff])

/** The magic bytes as base64, the encoding rgb-lib wallets use. Never valid hex. */
const PSBT_BASE64_PREFIX = 'cHNidP'

function assertPsbtMagic(bytes: Uint8Array): void {
  for (let i = 0; i < PSBT_MAGIC.length; i++) {
    if (bytes[i] !== PSBT_MAGIC[i]) {
      throw new Error('Input is not a valid PSBT (magic bytes mismatch)')
    }
  }
}

/**
 * Convert a raw BIP32 path array (as stored in PSBT key-value pairs) to canonical
 * string form. Each element ≥ 0x80000000 is a hardened step.
 */
function pathToString(pathArr: readonly number[]): string {
  return 'm/' + pathArr.map((n) => (n >= 0x80000000 ? `${n - 0x80000000}'` : String(n))).join('/')
}

export interface PsbtSignResult {
  /** Signed PSBT hex (or the original hex if unchanged). */
  psbt: string
  /** True when no input could be signed (no owned inputs). */
  unchanged: boolean
  /** Number of inputs that were signed. */
  signedCount: number
}

/**
 * Sign a PSBT from its BIP32 paths using an nsec, raw key, or mnemonic root.
 * Invalid secret shapes fail rather than deriving a different wallet.
 */
export function signPsbt(psbtHex: string, secret: string): PsbtSignResult {
  const bytes = hexToBytes(psbtHex)
  assertPsbtMagic(bytes)

  let tx: Transaction
  try {
    tx = Transaction.fromPSBT(bytes)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to parse PSBT: ${msg}`)
  }

  const seed = resolveWalletSeed(secret)
  const root = HDKey.fromMasterSeed(seed)

  let signedCount = 0

  for (let idx = 0; idx < tx.inputsLength; idx++) {
    const input = tx.getInput(idx)

    // Skip finalized inputs. An empty Uint8Array is truthy, so check length.
    const hasFinalSig = Array.isArray(input.finalScriptSig)
      ? (input.finalScriptSig as unknown[]).length > 0
      : (input.finalScriptSig?.length ?? 0) > 0
    const hasFinalWitness =
      Array.isArray(input.finalScriptWitness) && input.finalScriptWitness.length > 0
    if (hasFinalSig || hasFinalWitness) continue

    // Collect derivation paths from this input. An input may have multiple
    // BIP32_DERIVATION entries (one per required signer in multisig scripts).
    const derivations = input.bip32Derivation ?? []
    const taprootDerivations = input.tapBip32Derivation ?? []

    const allPaths: string[] = [
      ...derivations.map(([, { path }]) => pathToString(path)),
      ...taprootDerivations.map(
        ([
          ,
          {
            der: { path },
          },
        ]) => pathToString(path),
      ),
    ]

    if (allPaths.length === 0) continue

    for (const path of allPaths) {
      let child: HDKey
      try {
        child = root.derive(path)
      } catch {
        continue
      }
      if (!child.privateKey) continue

      try {
        // No `allowedSighash` on purpose: @scure/btc-signer then restricts signing
        // to each input's DEFAULT sighash and throws on anything else, so a
        // dApp-supplied PSBT setting SIGHASH_NONE/SINGLE/ANYONECANPAY on an owned
        // input — which would let the counterparty rewrite outputs — is refused
        // rather than blindly signed. An explicit `[SigHash.ALL]` would be WRONG:
        // it would reject legitimate taproot inputs (default = 0, not ALL).
        tx.signIdx(child.privateKey, idx)
        signedCount++
        break // one signature per input is enough
      } catch {
        // Key didn't match this input (or its sighash is disallowed) — try the
        // next derivation path.
      }
    }
  }

  const unchanged = signedCount === 0
  const resultBytes = tx.toPSBT()
  return {
    psbt: bytesToHex(resultBytes),
    unchanged,
    signedCount,
  }
}

/**
 * Finalize a fully-signed PSBT and extract the raw network transaction, for
 * `webbtc.finalizePsbt`. Throws when the PSBT is malformed or not fully signed, so
 * the dApp gets a clean error rather than a half-finalized transaction.
 */
export function finalizePsbt(psbtHex: string): { txHex: string; txid: string } {
  const bytes = hexToBytes(psbtHex)
  assertPsbtMagic(bytes)

  let tx: Transaction
  try {
    tx = Transaction.fromPSBT(bytes)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to parse PSBT: ${msg}`)
  }

  try {
    tx.finalize()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`PSBT is not fully signed / could not be finalized: ${msg}`)
  }

  // `extract()` returns the raw network transaction bytes once every input is
  // finalized. `tx.id` is the (witness-excluded) txid in display byte order.
  const rawTx = tx.extract()
  return { txHex: bytesToHex(rawTx), txid: tx.id }
}

export interface PsbtOutputMeta {
  amountSat: number
  /** scriptPubKey hex. */
  scriptPubKey: string
  /** Present when `network` was given and the script has an address form. */
  address?: string
}

export interface PsbtMeta {
  inputCount: number
  outputCount: number
  isValid: boolean
  /** Every output, in order, without telling payments and change apart. */
  outputs?: PsbtOutputMeta[]
  totalOutputSat?: number
  /** Total of the inputs, as the PSBT states it. Absent when any input does not carry its amount. */
  totalInputSat?: number
  /**
   * True when a signature over this PSBT cannot be valid for other input amounts
   * than the ones counted in `totalInputSat`. Treat the total and the fee as
   * unknown otherwise.
   */
  inputAmountsVerified?: boolean
  feeSat?: number
}

/** Amount of input `idx`, preferring the full previous transaction over the witness copy. */
function inputAmountSat(tx: Transaction, idx: number): bigint | undefined {
  const input = tx.getInput(idx)
  if (input.nonWitnessUtxo && input.index != null) {
    return input.nonWitnessUtxo.outputs[input.index]?.amount
  }
  return input.witnessUtxo?.amount
}

/**
 * True when input `idx` proves its amount: the full previous transaction hashes
 * to the outpoint's txid, or it is a taproot input whose sighash commits to every
 * prevout. A witness copy alone proves nothing for the other script types.
 */
function isInputAmountVerified(tx: Transaction, idx: number): boolean {
  const input = tx.getInput(idx)
  if (input.nonWitnessUtxo) {
    if (!input.txid || input.index == null || !input.nonWitnessUtxo.outputs[input.index]) return false
    const previous = Transaction.fromRaw(RawTx.encode(input.nonWitnessUtxo), {
      allowUnknownInputs: true,
      allowUnknownOutputs: true,
      allowUnknownVersion: true,
      disableScriptCheck: true,
    })
    return previous.id === bytesToHex(input.txid)
  }
  if (!input.witnessUtxo) return false
  // ANYONECANPAY leaves the other inputs out of the signature.
  const sighash = input.sighashType ?? SigHash.DEFAULT
  if (sighash !== SigHash.DEFAULT && sighash !== SigHash.ALL) return false
  try {
    return OutScript.decode(input.witnessUtxo.script).type === 'tr'
  } catch {
    return false
  }
}

function toSafeSats(value: bigint): number | undefined {
  return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : undefined
}

const ADDRESS_NETWORKS: Record<string, typeof NETWORK> = {
  mainnet: NETWORK,
  testnet: TEST_NETWORK,
  signet: TEST_NETWORK,
  regtest: { ...TEST_NETWORK, bech32: 'bcrt' },
}

function outputAddress(script: Uint8Array, network?: string): string | undefined {
  const params = network ? ADDRESS_NETWORKS[network] : undefined
  if (!params) return undefined
  try {
    return Address(params).encode(OutScript.decode(script))
  } catch {
    return undefined
  }
}

/**
 * Decode a PSBT (hex or base64) into the data a confirmation popup needs: counts, every output's
 * amount and destination, and the input total and fee when the inputs carry their
 * amounts (`inputAmountsVerified` tells whether they are proven). `network` (mainnet, testnet, signet, regtest) enables addresses.
 * Never throws.
 */
export function decodePsbtMeta(psbt: string, network?: string): PsbtMeta {
  try {
    const bytes = psbt.startsWith(PSBT_BASE64_PREFIX) ? base64.decode(psbt) : hexToBytes(psbt)
    assertPsbtMagic(bytes)
    const tx = Transaction.fromPSBT(bytes)
    const outputs: PsbtOutputMeta[] = []
    let totalOut = 0n
    for (let i = 0; i < tx.outputsLength; i++) {
      const { amount, script } = tx.getOutput(i)
      const amountSat = amount == null ? undefined : toSafeSats(amount)
      if (amount == null || amountSat == null || !script) throw new Error('Incomplete PSBT output')
      totalOut += amount
      const address = outputAddress(script, network)
      outputs.push({ amountSat, scriptPubKey: bytesToHex(script), ...(address ? { address } : {}) })
    }
    let totalIn: bigint | undefined = tx.inputsLength > 0 ? 0n : undefined
    let inputAmountsVerified = tx.inputsLength > 0
    for (let i = 0; i < tx.inputsLength && totalIn != null; i++) {
      const amount = inputAmountSat(tx, i)
      totalIn = amount == null ? undefined : totalIn + amount
      inputAmountsVerified &&= amount != null && isInputAmountVerified(tx, i)
    }
    const totalOutputSat = toSafeSats(totalOut)
    const totalInputSat = totalIn == null ? undefined : toSafeSats(totalIn)
    const feeSat = totalIn == null ? undefined : toSafeSats(totalIn - totalOut)
    return {
      inputCount: tx.inputsLength,
      outputCount: tx.outputsLength,
      isValid: true,
      outputs,
      ...(totalOutputSat == null ? {} : { totalOutputSat }),
      ...(totalInputSat == null ? {} : { totalInputSat, inputAmountsVerified }),
      ...(feeSat == null ? {} : { feeSat }),
    }
  } catch {
    return { inputCount: 0, outputCount: 0, isValid: false }
  }
}
