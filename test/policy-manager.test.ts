import { describe, it, expect, vi } from 'vitest'
import { Transaction, p2wpkh } from '@scure/btc-signer'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { ProtocolManager } from '../src/manager/ProtocolManager'
import { PolicyError, type SigningPolicy } from '../src/policy'
import { MemoAdapter } from '../examples/minimal-adapter/MemoAdapter'
import { bolt11Fixture } from './fixtures/bolt11'

const AMOUNTLESS = bolt11Fixture({ hrp: 'lnbc' })

/**
 * ProtocolManager gates fund-moving ops through the policy when one is configured,
 * and is fully backward-compatible when it is not.
 */
async function managerWith(policy?: SigningPolicy, grantId?: string) {
  const m = new ProtocolManager({ defaultProtocol: 'BTC', policy, grantId })
  m.registerAdapter(new MemoAdapter())
  await m.connect('BTC', { protocol: 'BTC' })
  return m
}

async function managerWithPendingRgbDecode(policy: SigningPolicy) {
  let releaseDecode!: () => void
  let markDecodeStarted!: () => void
  const decodeStarted = new Promise<void>((resolve) => { markDecodeStarted = resolve })
  const decodeGate = new Promise<void>((resolve) => { releaseDecode = resolve })
  const rgb = new MemoAdapter({ protocol: 'RGB_LN' })
  const spark = new MemoAdapter({ protocol: 'SPARK' })
  const rgbSend = vi.spyOn(rgb, 'sendPayment')
  const sparkSend = vi.spyOn(spark, 'sendPayment')
  vi.spyOn(rgb, 'decodeInvoice').mockImplementation(async () => {
    markDecodeStarted()
    await decodeGate
    return { paymentHash: 'memo', destination: 'memo', expiresAt: 0 }
  })

  const manager = new ProtocolManager({ defaultProtocol: 'RGB_LN', policy, grantId: 'caller' })
  manager.registerAdapter(rgb)
  manager.registerAdapter(spark)
  await manager.connect('RGB_LN', { protocol: 'RGB_LN' })
  await manager.connect('SPARK', { protocol: 'SPARK' })
  await manager.setActiveProtocol('RGB_LN')
  return { manager, decodeStarted, releaseDecode, rgbSend, sparkSend }
}

describe('ProtocolManager policy enforcement', () => {
  it('no policy → sends proceed unchanged (backward-compatible)', async () => {
    const m = await managerWith(undefined)
    const r = await m.sendPayment({ invoice: AMOUNTLESS, amount: 10_000 })
    expect(r.status).toBe('confirmed')
  })

  it('global cap blocks an over-limit send before it reaches the adapter', async () => {
    const m = await managerWith({ maxAmountSat: 1000 })
    await expect(m.sendPayment({ invoice: AMOUNTLESS, amount: 5000 })).rejects.toBeInstanceOf(PolicyError)
    // under the cap still works
    await expect(m.sendPayment({ invoice: AMOUNTLESS, amount: 500 })).resolves.toMatchObject({
      status: 'confirmed',
    })
  })

  it('enforces the cap against the invoice amount when no explicit amount is given (M1)', async () => {
    const m = await managerWith({ maxAmountSat: 1000 })
    // lnbc20u = 2000 sats, encoded in the invoice, no request.amount → previously
    // slipped past the cap; now decoded and blocked.
    await expect(m.sendPayment({ invoice: bolt11Fixture({ hrp: 'lnbc20u' }) })).rejects.toMatchObject({
      code: 'AMOUNT_OVER_GLOBAL_LIMIT',
    })
    // lnbc10u = 1000 sats, at the cap → allowed
    await expect(m.sendPayment({ invoice: bolt11Fixture({ hrp: 'lnbc10u' }) })).resolves.toMatchObject({
      status: 'confirmed',
    })
  })

  it('denies a truly amountless invoice when a cap is set (fail closed)', async () => {
    const m = await managerWith({ maxAmountSat: 1000 })
    await expect(m.sendPayment({ invoice: AMOUNTLESS })).rejects.toMatchObject({
      code: 'AMOUNT_UNKNOWN',
    })
  })

  it('allows an amountless invoice when no cap is configured', async () => {
    const m = await managerWith({ mode: 'allow' })
    await expect(m.sendPayment({ invoice: AMOUNTLESS })).resolves.toMatchObject({
      status: 'confirmed',
    })
  })

  it('does not read a cap amount off the prefix of a corrupted invoice', async () => {
    const m = await managerWith({ maxAmountSat: 1000 })
    // `lnbc1u` reads as 100 sats by prefix, but the string is not a valid invoice.
    await expect(m.sendPayment({ invoice: 'lnbc1u1pgarbage' })).rejects.toMatchObject({ code: 'AMOUNT_UNKNOWN' })
    const valid = bolt11Fixture({ hrp: 'lnbc1u' })
    const corrupted = valid.slice(0, 30) + (valid[30] === 'q' ? 'p' : 'q') + valid.slice(31)
    // A caller-supplied amount cannot stand in for a corrupted invoice's amount.
    await expect(m.sendPayment({ invoice: corrupted, amount: 1 })).rejects.toMatchObject({ code: 'AMOUNT_UNKNOWN' })
    await expect(m.sendPayment({ invoice: valid })).resolves.toMatchObject({ status: 'confirmed' })
  })

  it('rounds a sub-satoshi invoice amount up against the cap', async () => {
    const m = await managerWith({ maxAmountSat: 1000 })
    // 1_000_001 msat = 1000.001 sat → 1001 for enforcement.
    await expect(m.sendPayment({ invoice: bolt11Fixture({ hrp: 'lnbc10000010p' }) })).rejects.toMatchObject({
      code: 'AMOUNT_OVER_GLOBAL_LIMIT',
    })
  })

  it('leaves non-invoice destinations to the caller amount', async () => {
    const m = await managerWith({ maxAmountSat: 1000 })
    await expect(m.sendPayment({ invoice: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', amount: 500 })).resolves.toMatchObject({
      status: 'confirmed',
    })
  })

  it('binds a default-deny grant to one manager at construction', async () => {
    const policy: SigningPolicy = {
      mode: 'deny',
      grants: [{ id: 'app', operations: ['send'], protocols: ['BTC'], maxAmountSat: 2000 }],
    }
    const unscoped = await managerWith(policy)

    await expect(unscoped.sendPayment({ invoice: AMOUNTLESS, amount: 100 })).rejects.toMatchObject({
      code: 'NO_GRANT',
    })

    const m = await managerWith(policy, 'app')
    expect('setActiveGrant' in m).toBe(false)
    await expect(m.sendPayment({ invoice: AMOUNTLESS, amount: 100 })).resolves.toMatchObject({
      status: 'confirmed',
    })
    // grant cap still enforced
    await expect(m.sendPayment({ invoice: AMOUNTLESS, amount: 2001 })).rejects.toMatchObject({
      code: 'AMOUNT_OVER_GRANT_LIMIT',
    })
  })

  it('keeps grants separate when the host reuses its configuration', async () => {
    const policy: SigningPolicy = {
      mode: 'deny',
      grants: [
        { id: 'one', operations: ['send'], maxAmountSat: 100 },
        { id: 'two', operations: ['send'], maxAmountSat: 200 },
      ],
    }
    const config = { policy, grantId: 'one' }
    const first = new ProtocolManager(config)
    config.grantId = 'two'
    const second = new ProtocolManager(config)
    for (const manager of [first, second]) {
      manager.registerAdapter(new MemoAdapter())
      await manager.connect('BTC', { protocol: 'BTC' })
    }
    const request = { invoice: AMOUNTLESS, amount: 150 }
    await expect(second.sendPayment(request)).resolves.toMatchObject({ status: 'confirmed' })
    await expect(first.sendPayment(request)).rejects.toMatchObject({ code: 'AMOUNT_OVER_GRANT_LIMIT' })
  })

  it('blocks raw adapter access by default when policy enforcement is active', async () => {
    const m = await managerWith({ mode: 'deny' })
    expect(() => m.getActiveAdapter()).toThrow(/raw adapter access is disabled/i)
    expect(() => m.getAdapter('BTC')).toThrow(/raw adapter access is disabled/i)
  })

  it('allows an explicit trusted-host opt-in to raw adapters', async () => {
    const m = new ProtocolManager({
      defaultProtocol: 'BTC',
      policy: { mode: 'deny' },
      allowUnsafeAdapterAccess: true,
    })
    m.registerAdapter(new MemoAdapter())
    await m.connect('BTC', { protocol: 'BTC' })
    expect(m.getActiveAdapter().protocolName).toBe('BTC')
  })

  it('policy-gates PSBT signing through ProtocolManager', async () => {
    const signPsbt = vi.fn(async (psbt: string) => ({ psbt: `${psbt}-signed`, unchanged: false }))
    const adapter = new MemoAdapter()
    Object.assign(adapter, {
      signPsbt,
    })
    const unscoped = new ProtocolManager({
      defaultProtocol: 'BTC',
      policy: { mode: 'deny', grants: [{ id: 'app', operations: ['signPsbt'] }] },
    })
    unscoped.registerAdapter(adapter)
    await unscoped.connect('BTC', { protocol: 'BTC' })

    await expect(unscoped.signPsbt('psbt')).rejects.toMatchObject({ code: 'NO_GRANT' })
    expect(signPsbt).not.toHaveBeenCalled()

    const m = new ProtocolManager({
      defaultProtocol: 'BTC',
      policy: { mode: 'deny', grants: [{ id: 'app', operations: ['signPsbt'] }] },
      grantId: 'app',
    })
    m.registerAdapter(adapter)
    await expect(m.signPsbt('psbt')).resolves.toEqual({
      psbt: 'psbt-signed',
      unchanged: false,
    })
  })
})

describe('ProtocolManager payment selection', () => {
  it.each(['RGB_LN', 'SPARK'] as const)('uses the original protocol with a %s grant', async (allowed) => {
    const { manager, decodeStarted, releaseDecode, rgbSend, sparkSend } = await managerWithPendingRgbDecode({
      mode: 'deny',
      grants: [{ id: 'caller', operations: ['send'], protocols: [allowed] }],
    })
    const payment = manager.sendPayment({ invoice: AMOUNTLESS, amount: 100 })
    await decodeStarted
    await manager.setActiveProtocol('SPARK')
    releaseDecode()
    if (allowed === 'RGB_LN') {
      await expect(payment).resolves.toMatchObject({ status: 'confirmed' })
      expect(rgbSend).toHaveBeenCalledOnce()
    } else {
      await expect(payment).rejects.toMatchObject({ code: 'PROTOCOL_NOT_GRANTED' })
      expect(rgbSend).not.toHaveBeenCalled()
    }
    expect(sparkSend).not.toHaveBeenCalled()
  })

  it('pays on the requested route without changing the active protocol', async () => {
    const { manager, rgbSend, sparkSend } = await managerWithPendingRgbDecode({
      mode: 'deny',
      grants: [{ id: 'caller', operations: ['send'], protocols: ['SPARK'], maxAmountSat: 2000 }],
    })
    await manager.sendPaymentVia('SPARK', { invoice: AMOUNTLESS, amount: 100 })
    await expect(manager.sendPaymentVia('SPARK', { invoice: AMOUNTLESS, amount: 5000 })).rejects.toThrow(PolicyError)
    expect(manager.getActiveProtocol()).toBe('RGB_LN')
    expect(sparkSend).toHaveBeenCalledOnce()
    expect(rgbSend).not.toHaveBeenCalled()
  })
})

describe('ProtocolManager pins what the policy evaluated', () => {
  it('pays the keysend request as it was at the call', async () => {
    const adapter = new MemoAdapter()
    const payKeysend = vi.fn(async (_request: { amount: number }) => ({ paymentHash: 'h', amount: 1, fee: 0, status: 'pending' as const, timestamp: 0 }))
    Object.assign(adapter, { payKeysend })
    const m = new ProtocolManager({ defaultProtocol: 'BTC', policy: { maxAmountSat: 10 } })
    m.registerAdapter(adapter)
    await m.connect('BTC', { protocol: 'BTC' })
    let reads = 0
    const request = { pubkey: '02'.repeat(33), get amount() { return reads++ === 0 ? 5_000 : 5_000_000 } }
    await m.payKeysend(request)
    expect(payKeysend.mock.calls[0][0].amount).toBe(5_000)
  })

  it('caps PSBT signing by the input total', async () => {
    const adapter = new MemoAdapter()
    const signPsbt = vi.fn(async (psbt: string) => ({ psbt, unchanged: false }))
    Object.assign(adapter, { signPsbt })
    const m = new ProtocolManager({ defaultProtocol: 'BTC', policy: { maxAmountSat: 10_000 } })
    m.registerAdapter(adapter)
    await m.connect('BTC', { protocol: 'BTC' })
    const script = p2wpkh(new Uint8Array(33).fill(2)).script
    const psbtOf = (amount: bigint, proven = true) => {
      const previous = new Transaction()
      previous.addOutput({ script, amount })
      previous.addInput({ txid: new Uint8Array(32).fill(1), index: 0, finalScriptSig: new Uint8Array(1) })
      const tx = new Transaction()
      tx.addInput({
        txid: hexToBytes(previous.id),
        index: 0,
        ...(proven
          ? { nonWitnessUtxo: previous.toBytes(true, true) }
          : { witnessUtxo: { script, amount } }),
      })
      tx.addOutput({ script, amount: 1_000n })
      return bytesToHex(tx.toPSBT())
    }
    await expect(m.signPsbt(psbtOf(10_001n))).rejects.toMatchObject({ code: 'AMOUNT_OVER_GLOBAL_LIMIT' })
    expect(signPsbt).not.toHaveBeenCalled()
    // An amount the PSBT only states does not count towards the cap.
    await expect(m.signPsbt(psbtOf(1_000n, false))).rejects.toMatchObject({ code: 'AMOUNT_UNKNOWN' })
    expect(signPsbt).not.toHaveBeenCalled()
    await expect(m.signPsbt(psbtOf(10_000n))).resolves.toMatchObject({ unchanged: false })
  })
})
