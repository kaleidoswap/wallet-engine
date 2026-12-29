/** decodePsbtMeta carries what a confirmation popup must show. */
import { describe, expect, it } from 'vitest'
import { SigHash, Transaction, p2tr, p2wpkh } from '@scure/btc-signer'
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
      inputAmountsVerified: false,
      totalOutputSat: 95_000,
      feeSat: 5_000,
    })
  })

  it('reports input amounts as verified only when the PSBT proves them', () => {
    const wpkh = p2wpkh(new Uint8Array(33).fill(2)).script
    const taproot = p2tr(new Uint8Array(32).fill(1), undefined, undefined, true).script
    const previous = new Transaction()
    previous.addOutput({ script: wpkh, amount: 100_000n })
    previous.addInput({ txid: hexToBytes('11'.repeat(32)), index: 0, finalScriptSig: new Uint8Array(1) })
    const nonWitnessUtxo = previous.toBytes(true, true)
    const previousTxid = hexToBytes(previous.id)
    const other = hexToBytes('33'.repeat(32))
    const verified = (...inputs: Array<Parameters<Transaction['addInput']>[0]>) => {
      const tx = new Transaction()
      for (const input of inputs) tx.addInput(input)
      tx.addOutput({ script: wpkh, amount: 1_000n })
      return decodePsbtMeta(bytesToHex(tx.toPSBT())).inputAmountsVerified
    }
    const psbt = new Transaction()
    psbt.addInput({ txid: previousTxid, index: 0, nonWitnessUtxo })
    psbt.addOutput({ script: wpkh, amount: 1_000n })
    expect(decodePsbtMeta(Buffer.from(psbt.toPSBT()).toString('base64'))).toEqual(
      decodePsbtMeta(bytesToHex(psbt.toPSBT())),
    )
    const backed = { txid: previousTxid, index: 0, nonWitnessUtxo }
    const stated = { txid: other, index: 0, witnessUtxo: { script: wpkh, amount: 100n } }
    const tap = { txid: other, index: 1, witnessUtxo: { script: taproot, amount: 100n } }

    expect(verified(backed)).toBe(true)
    expect(verified(tap)).toBe(true)
    expect(verified(backed, tap)).toBe(true)
    expect(verified(stated)).toBe(false)
    expect(verified(backed, stated)).toBe(false)
    expect(verified(tap, stated)).toBe(false)
    expect(verified({ ...tap, sighashType: SigHash.ALL_ANYONECANPAY })).toBe(false)
  })

  it('does not verify amounts from a previous transaction of another outpoint', () => {
    const script = p2wpkh(new Uint8Array(33).fill(2)).script
    const previous = new Transaction()
    previous.addOutput({ script, amount: 100_000n })
    previous.addInput({ txid: hexToBytes('11'.repeat(32)), index: 0, finalScriptSig: new Uint8Array(1) })
    const tx = new Transaction()
    tx.addInput({ txid: hexToBytes(previous.id), index: 0, nonWitnessUtxo: previous.toBytes(true, true) })
    tx.addOutput({ script, amount: 1_000n })
    const wire = (id: string) => bytesToHex(hexToBytes(id).reverse())
    const psbt = bytesToHex(tx.toPSBT())
    expect(decodePsbtMeta(psbt).inputAmountsVerified).toBe(true)
    const swapped = psbt.replace(wire(previous.id), '33'.repeat(32))
    expect(swapped).not.toBe(psbt)
    expect(decodePsbtMeta(swapped).inputAmountsVerified).not.toBe(true)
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
