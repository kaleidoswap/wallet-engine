/** decodePsbtMeta carries what a confirmation popup must show. */
import { describe, expect, it } from 'vitest'
import { Transaction, p2wpkh } from '@scure/btc-signer'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'
import { hexToBytes, bytesToHex } from '@noble/hashes/utils.js'
import { decodePsbtMeta } from '../../src/lib/psbt-signer'
import { BIP39_TEST_VECTOR_MNEMONIC } from '../fixtures/mnemonics'

describe('decodePsbtMeta confirmation surface', () => {
  it('returns every output with its amount and destination, the input total and the fee', () => {
    const root = HDKey.fromMasterSeed(
      mnemonicToSeedSync(
        BIP39_TEST_VECTOR_MNEMONIC,
      ),
    )
    const own = p2wpkh(root.derive("m/84'/0'/0'/0/0").publicKey!).script
    const recipient = p2wpkh(new Uint8Array(33).fill(2))

    const tx = new Transaction()
    tx.addInput({
      txid: hexToBytes('33'.repeat(32)),
      index: 0,
      witnessUtxo: { script: own, amount: 100_000n },
    })
    tx.addOutput({ script: recipient.script, amount: 95_000n })

    expect(decodePsbtMeta(bytesToHex(tx.toPSBT()), 'mainnet')).toEqual({
      inputCount: 1,
      outputCount: 1,
      isValid: true,
      outputs: [{ amountSat: 95_000, scriptPubKey: bytesToHex(recipient.script), address: recipient.address }],
      totalInputSat: 100_000,
      totalOutputSat: 95_000,
      feeSat: 5_000,
    })
  })

  it('leaves the input total and fee out when an input carries no amount', () => {
    const tx = new Transaction()
    tx.addInput({ txid: hexToBytes('33'.repeat(32)), index: 0 })
    tx.addOutput({ script: p2wpkh(new Uint8Array(33).fill(2)).script, amount: 1_000n })
    const meta = decodePsbtMeta(bytesToHex(tx.toPSBT()))
    expect(meta).toMatchObject({ isValid: true, totalOutputSat: 1_000 })
    expect(meta).not.toHaveProperty('totalInputSat')
    expect(meta).not.toHaveProperty('feeSat')
  })
})
