import { describe, it, expect } from 'vitest'
import { base64, hex } from '@scure/base'
import { Transaction, OutScript, p2wpkh, Address } from '@scure/btc-signer'
import { RgbLibWasmAdapter } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { asRgbHtlcOperations } from '../src/adapters/IProtocolAdapter'

const TEST_NETWORK_REGTEST = { bech32: 'bcrt', pubKeyHash: 0x6f, scriptHash: 0xc4, wif: 0xef }
const ASSET = 'rgb:2dkSTbr-jFhznbPmo-TQafzswCN-av4gTsJjX-ttx6CNou5-M98k8Zd'
const LOCK_TXID = 'aa'.repeat(32)
const PUBKEY = hex.decode('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798')

function connected(account: Record<string, any>, extra: Record<string, any> = {}) {
  const adapter = new RgbLibWasmAdapter()
  Object.assign(adapter as any, {
    connected: true,
    account,
    online: { _online: true },
    network: 'regtest',
    rgbNetwork: 'Regtest',
    transportEndpoints: ['rpcs://proxy.example/json-rpc'],
    wasmModule: {},
    ...extra,
  })
  return adapter
}

function coloredPsbt(): { psbt: string; txid: string } {
  const tx = new Transaction({ allowUnknownOutputs: true })
  tx.addInput({ txid: LOCK_TXID, index: 0, witnessUtxo: { script: p2wpkh(PUBKEY).script, amount: 2000n } })
  tx.addOutput({ script: OutScript.encode({ type: 'unknown', script: hex.decode('6a') }), amount: 0n })
  tx.addOutput({ script: p2wpkh(PUBKEY).script, amount: 1500n })
  return { psbt: base64.encode(tx.toPSBT()), txid: tx.id }
}

const LOCK = {
  recipientId: 'wvout:abc',
  consignment: 'YmFzZTY0LWNvbnNpZ25tZW50',
  blinding: '12345678901234567890',
  minConfirmations: 1,
  assetId: ASSET,
  amount: 5_000_000,
  lockTxid: LOCK_TXID,
  lockVout: 0,
}

const LEGACY_LOCK = {
  recipientId: 'wvout:abc',
  consignmentEndpoint: 'rpcs://proxy.example/json-rpc',
  blinding: '12345678901234567890',
  minConfirmations: 1,
  assetId: ASSET,
  amount: 5_000_000,
  lockTxid: LOCK_TXID,
}

describe('RgbLibWasmAdapter HTLC operations', () => {
  it('is reachable through asRgbHtlcOperations', () => {
    expect(asRgbHtlcOperations(new RgbLibWasmAdapter())).not.toBeNull()
  })

  it('refuses every HTLC step on a build without the PSBT-operation bindings', async () => {
    const adapter = connected({})
    const notSupported = { code: 'NOT_SUPPORTED' }
    await expect(adapter.acceptRgbHtlcLock(LOCK)).rejects.toMatchObject(notSupported)
    await expect(adapter.rgbHtlcPayoutAddress()).rejects.toMatchObject(notSupported)
    await expect(
      adapter.prepareRgbHtlcSpend({ psbt: '', assetId: ASSET, outputIndex: 1, amount: 1, inputOutpoints: [`${LOCK_TXID}:0`] }),
    ).rejects.toMatchObject(notSupported)
    await expect(adapter.getRgbHtlcOperation(LOCK_TXID)).rejects.toMatchObject(notSupported)
    await expect(adapter.applyRgbHtlcOperation('op')).rejects.toMatchObject(notSupported)
    await expect(adapter.abortRgbHtlcOperation('op')).rejects.toMatchObject(notSupported)
    await expect(
      adapter.fundRgbHtlcLock({ assetId: ASSET, amount: 1, recipientId: 'wvout:x', blinding: '1', htlcSat: 1000 }),
    ).rejects.toMatchObject(notSupported)
  })

  it('accepts a lock consignment via acceptHtlcConsignment, which registers the asset itself', async () => {
    const calls: any[] = []
    const adapter = connected({
      acceptHtlcConsignment: async (...args: any[]) => {
        calls.push(['accept', ...args])
        return { consignment: 'c0ffee', assignments: [{ Fungible: 5_000_000 }] }
      },
      saveNewAsset: async (...args: any[]) => calls.push(['save', ...args]),
    })
    expect(await adapter.acceptRgbHtlcLock(LOCK)).toEqual({ status: 'accepted' })
    expect(calls[0]).toEqual([
      'accept',
      { _online: true },
      LOCK.consignment,
      LOCK_TXID,
      0,
      'wvout:abc',
      LOCK.blinding,
      1,
      { assetId: ASSET, assetSchema: 'Nia', assignment: { Fungible: 5_000_000 } },
    ])
    // saveNewAsset refuses an asset the wallet already holds
    expect(calls).toHaveLength(1)
  })

  it.each([
    ['no lock output', undefined],
    ['a negative lock output', -1],
    ['a fractional lock output', 1.5],
  ])('refuses a consignment with %s before calling rgb-lib', async (_label, lockVout) => {
    let called = false
    const adapter = connected({
      acceptHtlcConsignment: async () => {
        called = true
        return { assignments: [{ Fungible: 5_000_000 }] }
      },
    })
    await expect(adapter.acceptRgbHtlcLock({ ...LOCK, lockVout })).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    expect(called).toBe(false)
  })

  it('accepts a legacy proxy lock with fetchAndAcceptTransferByRecipientId', async () => {
    const calls: any[] = []
    const adapter = connected({
      fetchAndAcceptTransferByRecipientId: async (...args: any[]) => {
        calls.push(['fetch', ...args])
        return { consignment: 'c0ffee', assignments: [{ Fungible: 5_000_000 }] }
      },
      saveNewAsset: async (...args: any[]) => calls.push(['save', ...args]),
    })
    expect(await adapter.acceptRgbHtlcLock(LEGACY_LOCK)).toEqual({ status: 'accepted' })
    expect(calls[0]).toEqual([
      'fetch',
      { _online: true },
      'wvout:abc',
      'wvout:abc',
      LEGACY_LOCK.consignmentEndpoint,
      LEGACY_LOCK.blinding,
      1,
      { assetId: ASSET, assetSchema: 'Nia', assignment: { Fungible: 5_000_000 } },
    ])
    expect(calls[1]).toEqual(['save', { _online: true }, hex.decode('c0ffee'), LOCK_TXID])
  })

  it('checks a lock against the schema the caller names', async () => {
    const calls: any[] = []
    const adapter = connected({
      acceptHtlcConsignment: async (...args: any[]) => {
        calls.push(args)
        return { consignment: 'c0ffee', assignments: [{ Fungible: 5_000_000 }] }
      },
    })
    await adapter.acceptRgbHtlcLock({ ...LOCK, assetSchema: 'Bfa' })
    expect(calls[0][7]).toEqual({ assetId: ASSET, assetSchema: 'Bfa', assignment: { Fungible: 5_000_000 } })
  })

  it('refuses a non-fungible schema for a lock', async () => {
    const adapter = connected({ acceptHtlcConsignment: async () => ({ assignments: [] }) })
    await expect(adapter.acceptRgbHtlcLock({ ...LOCK, assetSchema: 'Uda' as any })).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
    })
  })

  it('reports a lock without enough confirmations as awaiting', async () => {
    let saved = false
    const adapter = connected({
      acceptHtlcConsignment: async () => {
        throw 'Insufficient confirmations: needed 1, got 0'
      },
      saveNewAsset: async () => {
        saved = true
      },
    })
    expect(await adapter.acceptRgbHtlcLock(LOCK)).toEqual({ status: 'awaitingConfirmations' })
    expect(saved).toBe(false)
  })

  it('refuses a lock that assigns a different amount', async () => {
    const adapter = connected({
      acceptHtlcConsignment: async () => ({ consignment: 'c0', assignments: [{ Fungible: 1 }] }),
      saveNewAsset: async () => {
        throw new Error('must not save')
      },
    })
    await expect(adapter.acceptRgbHtlcLock(LOCK)).rejects.toThrow(/expected 5000000/)
  })

  it('refuses a lock with neither consignment nor consignmentEndpoint', async () => {
    const adapter = connected({})
    await expect(
      adapter.acceptRgbHtlcLock({ ...LOCK, consignment: undefined }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
  })

  it('turns a witness receive into a payout address on the wallet network', async () => {
    const script = p2wpkh(PUBKEY).script
    const adapter = connected(
      {
        witnessReceive: async () => ({ invoice: 'rgb:inv', recipientId: 'bcrt:utxob:x', batchTransferIdx: 3 }),
      },
      { wasmModule: { scriptBufFromRecipientId: () => hex.encode(script) } },
    )
    const out = await adapter.rgbHtlcPayoutAddress({ assetId: ASSET })
    expect(out.recipientId).toBe('bcrt:utxob:x')
    expect(out.address.startsWith('bcrt1q')).toBe(true)
  })

  it('needs a transport endpoint for the payout receive', async () => {
    const adapter = connected({}, { transportEndpoints: [], wasmModule: { scriptBufFromRecipientId: () => '' } })
    await expect(adapter.rgbHtlcPayoutAddress()).rejects.toThrow(/transport endpoint/)
  })

  it('colors the spend with the whole amount on the payout output and never expires it', async () => {
    const { psbt, txid } = coloredPsbt()
    const calls: any[] = []
    const adapter = connected({
      psbtOpPrepare: async (...args: any[]) => {
        calls.push(args)
        return {
          operationId: 'op1',
          coloredPsbt: psbt,
          allocations: [{ assetId: ASSET, vout: 1, assignment: { Fungible: 5_000_000 } }],
        }
      },
      psbtOpsSpending: async (outpoint: any) =>
        outpoint.txid === LOCK_TXID
          ? [{ operationId: 'other', txid: 'ee'.repeat(32) }, { operationId: 'op1', txid }]
          : [],
    })
    const op = await adapter.prepareRgbHtlcSpend({
      psbt: 'cHNidP8=',
      assetId: ASSET,
      outputIndex: 0,
      amount: 5_000_000,
      inputOutpoints: [`${LOCK_TXID}:0`],
    })
    expect(calls[0]).toEqual([
      'cHNidP8=',
      { assetInfoMap: { [ASSET]: { outputMap: { 0: 5_000_000 } } } },
      [{ txid: LOCK_TXID, vout: 0 }],
      1,
      'never',
    ])
    expect(op).toEqual({
      operationId: 'op1',
      coloredPsbt: psbt,
      txid,
      status: 'prepared',
      broadcast: 'not_attempted',
      allocations: [{ assetId: ASSET, vout: 1, amount: 5_000_000 }],
    })
  })

  it('rejects malformed outpoints before calling rgb-lib', async () => {
    const adapter = connected({
      psbtOpPrepare: async () => {
        throw new Error('must not be called')
      },
    })
    await expect(
      adapter.prepareRgbHtlcSpend({ psbt: 'x', assetId: ASSET, outputIndex: 0, amount: 1, inputOutpoints: ['nope'] }),
    ).rejects.toThrow(/Invalid outpoint/)
  })

  it('looks operations up by txid and by spent outpoint', async () => {
    const raw = { operationId: 'op1', coloredPsbt: 'p', txid: 'bb'.repeat(32), status: 'Applied', broadcast: 'Observed', allocations: [] }
    const adapter = connected({
      psbtOpByTxid: async (txid: string) => {
        if (txid === raw.txid) return raw
        throw 'HTLC operation not found: no operation'
      },
      psbtOpsSpending: async (outpoint: any) => (outpoint.txid === LOCK_TXID && outpoint.vout === 0 ? [raw] : []),
    })
    expect((await adapter.getRgbHtlcOperation(raw.txid))?.status).toBe('applied')
    expect(await adapter.getRgbHtlcOperation('cc'.repeat(32))).toBeNull()
    const spending = await adapter.listRgbHtlcOperationsSpending(`${LOCK_TXID}:0`)
    expect(spending.map((o) => [o.operationId, o.broadcast])).toEqual([['op1', 'observed']])
  })

  it('treats a repeated handover as done once the payout receive moved on', async () => {
    const adapter = connected({
      psbtOpProvideReceiveConsignment: async () => {
        throw 'Cannot provide out-of-band consignment: already provided'
      },
      listTransfers: async () => [{ txid: 'dd'.repeat(32), kind: 'ReceiveWitness', status: 'WaitingConfirmations' }],
    })
    expect(
      await adapter.provideRgbHtlcReceive({ operationId: 'op1', assetId: ASSET, txid: 'dd'.repeat(32) }),
    ).toEqual({ status: 'alreadyProvided' })
    await expect(
      adapter.provideRgbHtlcReceive({ operationId: 'op1', assetId: ASSET, txid: 'ee'.repeat(32) }),
    ).rejects.toMatch(/Cannot provide/)
  })

  it('passes the online handle to apply and abort', async () => {
    const calls: any[] = []
    const adapter = connected({
      psbtOpMarkBroadcast: async (id: string) => calls.push(['mark', id]),
      psbtOpApply: async (online: any, id: string) => calls.push(['apply', online, id]),
      psbtOpAbort: async (online: any, id: string) => calls.push(['abort', online, id]),
    })
    await adapter.markRgbHtlcBroadcast('op1')
    await adapter.applyRgbHtlcOperation('op1')
    await adapter.abortRgbHtlcOperation('op2')
    expect(calls).toEqual([
      ['mark', 'op1'],
      ['apply', { _online: true }, 'op1'],
      ['abort', { _online: true }, 'op2'],
    ])
  })
})

describe('RgbLibWasmAdapter.fundRgbHtlcLock', () => {
  const FUND = {
    assetId: ASSET,
    amount: 5_000_000,
    recipientId: 'wvout:maker',
    blinding: '18446744073709551557',
    htlcSat: 1_000,
    transportEndpoints: ['rpcs://maker.example/json-rpc'],
    minConfirmations: 1,
  }

  function sender(seen: any[], sendResult: Record<string, unknown> = { txid: 'lock-txid' }) {
    return connected({
      sync: async () => {},
      refresh: async () => ({}),
      // a build that ships the PSBT-operation bindings
      psbtOpPrepare: async () => ({}),
      sendBegin: async (_o: any, map: any, donation: any, feeRate: any, minConf: any) => {
        seen.push({ map, donation, feeRate, minConf })
        return { psbt: 'unsigned' }
      },
      signPsbt: (p: string) => `signed:${p}`,
      sendEnd: async () => sendResult,
    })
  }

  it('passes the u64 blinding to rgb-lib unrounded and returns txid, vout and consignment', async () => {
    const seen: any[] = []
    expect(
      await sender(seen, { txid: 'lock-txid', vout: 1, consignment: 'YmFzZTY0' }).fundRgbHtlcLock(FUND),
    ).toEqual({ txid: 'lock-txid', vout: 1, consignment: 'YmFzZTY0' })
    const recipient = seen[0].map[ASSET][0]
    expect(recipient.recipientId).toBe('wvout:maker')
    expect(recipient.assignment).toEqual({ Fungible: 5_000_000 })
    expect(recipient.witnessData).toEqual({ amountSat: 1000, blinding: 18446744073709551557n })
    expect(recipient.encryption).toBe('Required')
    expect(recipient.transportEndpoints).toEqual(['rpcs://maker.example/json-rpc'])
    // a proxy recipient ACKs through the proxy before the lock is broadcast
    expect(seen[0].donation).toBe(false)
    expect(seen[0].minConf).toBe(1)
  })

  it('sends with no transport endpoints by default (kaleidoswap 0.18+ maker consignment handover)', async () => {
    const seen: any[] = []
    await sender(seen).fundRgbHtlcLock({ ...FUND, transportEndpoints: undefined })
    expect(seen[0].map[ASSET][0].transportEndpoints).toEqual([])
    expect(seen[0].map[ASSET][0].encryption).toBe('Unsupported')
    // no proxy to ACK through: broadcast at send end, as the maker's own lock does
    expect(seen[0].donation).toBe(true)
  })

  it.each([
    ['a non-decimal blinding', { blinding: '0x10' }],
    ['a blinding above u64', { blinding: '18446744073709551616' }],
    ['a fractional amount', { amount: 1.5 }],
    ['zero HTLC sats', { htlcSat: 0 }],
    ['no recipient', { recipientId: '' }],
  ])('refuses %s before sending', async (_label, patch) => {
    const seen: any[] = []
    await expect(sender(seen).fundRgbHtlcLock({ ...FUND, ...patch })).rejects.toMatchObject({ code: 'INVALID_PARAMS' })
    expect(seen).toHaveLength(0)
  })

  it('fails when the send returns no txid', async () => {
    await expect(sender([], { txid: null }).fundRgbHtlcLock(FUND)).rejects.toMatchObject({ code: 'SEND_ERROR' })
  })
})

describe('RgbLibWasmAdapter.rgbHtlcLockConsignment', () => {
  const HTLC_SCRIPT = OutScript.encode({ type: 'tr', pubkey: PUBKEY.subarray(1) })
  const CONSIGNMENT = new Uint8Array([1, 2, 3, 250, 251])

  function lockPsbt(): Uint8Array {
    const tx = new Transaction({ allowUnknownOutputs: true })
    tx.addInput({ txid: 'bb'.repeat(32), index: 0, witnessUtxo: { script: p2wpkh(PUBKEY).script, amount: 9000n } })
    tx.addOutput({ script: OutScript.encode({ type: 'unknown', script: hex.decode('6a') }), amount: 0n })
    tx.addOutput({ script: p2wpkh(PUBKEY).script, amount: 7000n })
    tx.addOutput({ script: HTLC_SCRIPT, amount: 1000n })
    return tx.toPSBT()
  }

  function wallet(rows: any[], consignments: Record<number, Uint8Array | null> = { 7: CONSIGNMENT }) {
    const seen: any[] = []
    const adapter = connected(
      {
        listTransfers: async (filter: unknown, scope: unknown) => {
          seen.push([filter, scope])
          return rows
        },
        getConsignment: (idx: number) => consignments[idx] ?? null,
      },
      { wasmModule: { scriptBufFromRecipientId: (id: string) => (id === 'wvout:maker' ? hex.encode(HTLC_SCRIPT) : null) } },
    )
    return { adapter, seen }
  }

  const send = { idx: 7, txid: LOCK_TXID, kind: 'Send', recipientId: 'wvout:maker', psbt: lockPsbt() }

  it("reads the lock's consignment and HTLC output from the send record", async () => {
    const { adapter, seen } = wallet([{ ...send, idx: 3, kind: 'ReceiveWitness' }, send])
    expect(await adapter.rgbHtlcLockConsignment({ assetId: ASSET, lockTxid: LOCK_TXID })).toEqual({
      consignment: base64.encode(CONSIGNMENT),
      vout: 2,
    })
    expect(seen).toEqual([[{ Id: ASSET }, 'All']])
  })

  it.each([
    ['no send for the txid', [{ ...send, txid: 'cc'.repeat(32) }], undefined],
    ['a send with no PSBT', [{ ...send, psbt: null }], undefined],
    ['a PSBT that pays nothing to the recipient', [{ ...send, recipientId: 'wvout:other' }], undefined],
    ['no stored consignment', [send], { 7: null }],
  ])('returns null for %s', async (_label, rows, consignments) => {
    const { adapter } = wallet(rows as any[], consignments as any)
    expect(await adapter.rgbHtlcLockConsignment({ assetId: ASSET, lockTxid: LOCK_TXID })).toBeNull()
  })

  it('refuses a read-back without an asset id or txid', async () => {
    const { adapter } = wallet([send])
    await expect(adapter.rgbHtlcLockConsignment({ assetId: ASSET, lockTxid: '' })).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
    })
  })

  it('fills a funding answer that lacks the consignment from the send record', async () => {
    const adapter = connected(
      {
        sync: async () => {},
        refresh: async () => ({}),
        psbtOpPrepare: async () => ({}),
        sendBegin: async () => ({ psbt: 'unsigned' }),
        signPsbt: (p: string) => `signed:${p}`,
        sendEnd: async () => ({ txid: LOCK_TXID }),
        listTransfers: async () => [send],
        getConsignment: (idx: number) => (idx === 7 ? CONSIGNMENT : null),
      },
      { wasmModule: { scriptBufFromRecipientId: () => hex.encode(HTLC_SCRIPT) } },
    )
    expect(
      await adapter.fundRgbHtlcLock({
        assetId: ASSET,
        amount: 5_000_000,
        recipientId: 'wvout:maker',
        blinding: '42',
        htlcSat: 1_000,
      }),
    ).toEqual({ txid: LOCK_TXID, vout: 2, consignment: base64.encode(CONSIGNMENT) })
  })
})

describe('RgbLibWasmAdapter HTLC on a build with out-of-band locks and colored payouts', () => {
  const OOB = { consignment: 'Y29uc2lnbm1lbnQ=', txid: LOCK_TXID, recipients: [{ recipientId: 'wvout:maker', vout: 2 }] }

  it('reads a lock back from the out-of-band send record', async () => {
    const seen: any[] = []
    const adapter = connected({
      getOutOfBandTransfer: async (...args: any[]) => {
        seen.push(args)
        return OOB
      },
    })
    expect(await adapter.rgbHtlcLockConsignment({ assetId: ASSET, lockTxid: LOCK_TXID })).toEqual({
      consignment: OOB.consignment,
      vout: 2,
    })
    expect(seen).toEqual([[LOCK_TXID, ASSET]])
  })

  it('picks the HTLC recipient of the funding send among several', async () => {
    const adapter = connected(
      {
        sync: async () => {},
        refresh: async () => ({}),
        psbtOpPrepare: async () => ({}),
        sendBegin: async () => ({ psbt: 'unsigned' }),
        signPsbt: (p: string) => `signed:${p}`,
        sendEnd: async () => ({ txid: LOCK_TXID }),
        getOutOfBandTransfer: async () => ({
          ...OOB,
          recipients: [
            { recipientId: 'wvout:other', vout: 0 },
            { recipientId: 'wvout:maker', vout: 3 },
          ],
        }),
      },
    )
    expect(
      await adapter.fundRgbHtlcLock({ assetId: ASSET, amount: 5_000_000, recipientId: 'wvout:maker', blinding: '42', htlcSat: 1_000 }),
    ).toEqual({ txid: LOCK_TXID, vout: 3, consignment: OOB.consignment })
  })

  it.each([
    ['an unknown send', async () => { throw 'Not found' }],
    ['no consignment', async () => ({ ...OOB, consignment: '' })],
    ['several recipients and none named', async () => ({ ...OOB, recipients: [...OOB.recipients, { recipientId: 'wvout:x', vout: 0 }] })],
  ])('returns null for %s', async (_label, getOutOfBandTransfer) => {
    const adapter = connected({ getOutOfBandTransfer })
    expect(await adapter.rgbHtlcLockConsignment({ assetId: ASSET, lockTxid: LOCK_TXID })).toBeNull()
  })

  it('pays a claim to a colored address and needs no receive handover', async () => {
    const script = OutScript.encode({ type: 'tr', pubkey: PUBKEY.subarray(1) })
    const address = Address(TEST_NETWORK_REGTEST).encode(OutScript.decode(script))
    let provided = false
    const adapter = connected(
      {
        getColoredAddress: async () => address,
        psbtOpProvideReceiveConsignment: async () => {
          provided = true
        },
      },
      { wasmModule: { recipientIdFromScriptBuf: (s: string, n: string) => `rid:${n}:${s}` } },
    )
    expect(await adapter.rgbHtlcPayoutAddress({ assetId: ASSET })).toEqual({
      address,
      recipientId: `rid:Regtest:${hex.encode(script)}`,
    })
    expect(await adapter.provideRgbHtlcReceive({ operationId: 'op1', assetId: ASSET, txid: LOCK_TXID })).toEqual({
      status: 'alreadyProvided',
    })
    expect(provided).toBe(false)
  })
})

describe('RgbLibWasmAdapter HTLC capability after connect', () => {
  async function connectWith(wallet: Record<string, unknown>) {
    const { registerWdkModule } = await import('../src/adapters/wdk/moduleLoader')
    registerWdkModule('@utexo/rgb-lib-wasm', () => ({
      init: () => {},
      restoreKeys: () => ({ mnemonic: 'm', masterFingerprint: 'aa', accountXpubVanilla: 'x1', accountXpubColored: 'x2' }),
      Wallet: { create: async () => ({ goOnline: async () => ({}), ...wallet }) },
    }))
    const adapter = new RgbLibWasmAdapter()
    await adapter.connect({
      protocol: 'RGB_L1',
      network: 'regtest',
      mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
      indexerUrl: 'http://indexer',
    } as any)
    return adapter
  }

  it('is not reported on a build without the PSBT-operation bindings', async () => {
    const adapter = await connectWith({})
    expect(asRgbHtlcOperations(adapter)).toBeNull()
    expect(typeof (adapter as any).fundRgbHtlcLock).toBe('undefined')
  })

  it('is reported on a build that ships them', async () => {
    const adapter = await connectWith({ psbtOpPrepare: async () => ({}) })
    expect(asRgbHtlcOperations(adapter)).not.toBeNull()
  })

  it('offers the lock read-back with the out-of-band transfer binding', async () => {
    const adapter = await connectWith({ psbtOpPrepare: async () => ({}), getOutOfBandTransfer: () => null })
    expect(typeof (adapter as any).rgbHtlcLockConsignment).toBe('function')
  })

  it('offers the lock read-back only with the consignment and script bindings', async () => {
    const without = await connectWith({ psbtOpPrepare: async () => ({}), listTransfers: () => [] })
    expect(typeof (without as any).rgbHtlcLockConsignment).toBe('undefined')

    const { registerWdkModule } = await import('../src/adapters/wdk/moduleLoader')
    registerWdkModule('@utexo/rgb-lib-wasm', () => ({
      init: () => {},
      restoreKeys: () => ({ mnemonic: 'm', masterFingerprint: 'aa', accountXpubVanilla: 'x1', accountXpubColored: 'x2' }),
      scriptBufFromRecipientId: () => null,
      Wallet: {
        create: async () => ({
          goOnline: async () => ({}),
          psbtOpPrepare: async () => ({}),
          listTransfers: () => [],
          getConsignment: () => null,
        }),
      },
    }))
    const adapter = new RgbLibWasmAdapter()
    await adapter.connect({
      protocol: 'RGB_L1',
      network: 'regtest',
      mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
      indexerUrl: 'http://indexer',
    } as any)
    expect(typeof (adapter as any).rgbHtlcLockConsignment).toBe('function')
  })
})
