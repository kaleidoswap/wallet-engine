import { describe, it, expect, vi } from 'vitest'
import { RgbLibWasmAdapter, serializeWasmAccount } from '../src/adapters/wdk/RgbLibWasmAdapter'
import { createWdkRegistry } from '../src/registry/createWdkRegistry'

/**
 * Fast unit tests for the WASM RGB-L1 backing. They inject a fake `WasmWallet`
 * account directly (bypassing connect()) so the 13 MB wasm never loads in CI. The
 * goal is to pin the translation + begin/sign/end orchestration, not rgb-lib.
 */
describe('RgbLibWasmAdapter', () => {
  const INVOICE_EXPIRATION = Math.floor(Date.now() / 1000) + 86_400
  /** Invoices the fake WasmInvoice decodes, as rgb-lib-wasm's invoiceData() shapes them. */
  const INVOICES: Record<string, Record<string, unknown>> = {
    'rgb:USDT/blinded': {
      recipientId: 'utxob:x',
      assetId: 'rgb:USDT',
      transportEndpoints: ['rpc://recipient.proxy'],
      publicKey: 'aa'.repeat(32),
      encryption: 'Required',
      expirationTimestamp: BigInt(INVOICE_EXPIRATION),
    },
    'rgb:USDT/witness': {
      recipientId: 'bcrt:wvout:w',
      assetId: null,
      transportEndpoints: ['rpc://recipient.proxy'],
      publicKey: 'bb'.repeat(32),
      encryption: 'Optional',
      expirationTimestamp: BigInt(INVOICE_EXPIRATION),
    },
  }
  const wasmModule = {
    Invoice: class {
      constructor(private readonly invoice: string) {
        if (!INVOICES[invoice]) throw 'Invalid invoice'
      }
      invoiceData() {
        return INVOICES[this.invoice]
      }
    },
  }

  function connected(account: Record<string, any>, online: any = { _online: true }) {
    const adapter = new RgbLibWasmAdapter()
    Object.assign(adapter as any, {
      connected: true,
      account: { sync: async () => {}, refresh: async () => new Map(), ...account },
      online,
      network: 'regtest',
      transportEndpoints: ['rpc://proxy.example'],
      wasmModule,
    })
    return adapter
  }

  it('reports the RGB_L1 protocol with the wasm version tag', () => {
    const adapter = new RgbLibWasmAdapter()
    expect(adapter.protocolName).toBe('RGB_L1')
    expect(adapter.version).toBe('0.1.0-wasm')
    expect(adapter.supportsSwaps()).toBe(false)
  })

  it('lists assets with the RGB_L1 profile, merging the {nia, ifa} buckets', async () => {
    const adapter = connected({
      getBtcBalance: () => ({ vanilla: { settled: 1000, spendable: 1000 } }),
      listAssets: (_schemas: unknown) => ({
        nia: [{ assetId: 'rgb:USDT', ticker: 'USDT', precision: 2, balance: { spendable: 500 } }],
        ifa: [{ assetId: 'rgb:IFA', ticker: 'IFA', precision: 0, balance: { spendable: 7 } }],
      }),
    })
    const assets = await adapter.listAssets()
    expect(assets.map((a) => a.protocol)).toEqual(['RGB_L1', 'RGB_L1', 'RGB_L1'])
    expect(assets[0]).toMatchObject({ id: 'BTC', layer: 'BTC_L1' })
    expect(assets[0].balance.total).toBe(1000)
    expect(assets.find((a) => a.id === 'rgb:USDT')!.balance.total).toBe(500)
    expect(assets.find((a) => a.id === 'rgb:IFA')!.balance.total).toBe(7)
  })

  it('reads the vanilla BTC balance split', async () => {
    const adapter = connected({
      getBtcBalance: () => ({ vanilla: { settled: 2500, spendable: 2500, future: 2700 } }),
    })
    expect(await adapter.getBtcBalance()).toMatchObject({ confirmed: 2500, unconfirmed: 200, total: 2500 })
  })

  it('excludes colored sats from spendable BTC', async () => {
    const adapter = connected({
      getBtcBalance: () => ({
        vanilla: { settled: 2500, spendable: 2400, future: 2700 },
        colored: { settled: 800, spendable: 700, future: 900 },
      }),
    })
    expect(await adapter.getBtcBalance()).toMatchObject({ confirmed: 2500, unconfirmed: 200, total: 2400 })
  })

  it('reads flat BTC balance aliases from rgb-lib', async () => {
    const adapter = connected({
      getBtcBalance: () => ({ confirmed: '12000', available: 11000n, unconfirmed: 12500 }),
    })
    expect(await adapter.getBtcBalance()).toMatchObject({ confirmed: 12000, unconfirmed: 500, total: 11000 })
  })

  it('refuses BTC Lightning invoices, LN sends, and invoice decoding (on-chain only)', async () => {
    const adapter = connected({})
    await expect(adapter.createInvoice({ asset: 'BTC' } as any)).rejects.toThrow(/no Lightning/i)
    await expect(adapter.sendPayment({ invoice: 'lnbc1' } as any)).rejects.toThrow(/no Lightning/i)
    await expect(adapter.decodeInvoice('rgb:any')).rejects.toThrow(/does not decode/i)
  })

  it('generates a blinded RGB invoice (Fungible assignment from the amount)', async () => {
    const calls: any[] = []
    const adapter = connected({
      blindReceive: async (
        online: any,
        assetId: any,
        assignment: any,
        policy: any,
        expiration: any,
        eps: any,
        minConf: any,
        enc: any,
      ) => {
        calls.push({ online, assetId, assignment, policy, expiration, eps, minConf, enc })
        return { invoice: `rgb:inv:${assetId}`, recipientId: 'rid', publicKey: 'pk' }
      },
    })
    const before = Math.floor(Date.now() / 1000)
    const inv = await adapter.createInvoice({ asset: 'rgb:USDT', assetAmount: 10, expirySeconds: 600 } as any)
    expect(inv.invoice).toBe('rgb:inv:rgb:USDT')
    expect(inv.paymentHash).toBe('rid')
    expect(calls[0].online).toEqual({ _online: true })
    expect(calls[0].assignment).toEqual({ Fungible: 10 })
    // the requested amount stays a hint
    expect(calls[0].policy).toBe('Whatever')
    expect(calls[0].eps).toEqual(['rpc://proxy.example'])
    // rgb-lib takes an absolute expiration, not a duration.
    expect(calls[0].expiration).toBeGreaterThanOrEqual(before + 600)
    expect(calls[0].expiration).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 600)
    expect(calls[0].enc).toBeNull()
  })

  it('createRgbInvoice converts the host assignment + honors witness vs blinded', async () => {
    const blind: any[] = []
    const witness: any[] = []
    const adapter = connected({
      blindReceive: async (_online: any, assetId: any, assignment: any) => {
        blind.push({ assetId, assignment })
        return { invoice: 'blinded', recipientId: 'b' }
      },
      witnessReceive: async (_online: any, assetId: any, assignment: any) => {
        witness.push({ assetId, assignment })
        return { invoice: 'witness', recipientId: 'w' }
      },
    })

    // Blinded (default) with a host { type: 'Fungible', value } assignment.
    await adapter.createRgbInvoice({ assetId: 'rgb:X', assignment: { type: 'Fungible', value: 5 } })
    expect(blind[0]).toEqual({ assetId: 'rgb:X', assignment: { Fungible: 5 } })

    // No amount → the unit "Any" assignment (NOT null).
    await adapter.createRgbInvoice({ assetId: 'rgb:X' })
    expect(blind[1].assignment).toBe('Any')

    // witness:true routes to witnessReceive.
    await adapter.createRgbInvoice({ assetId: 'rgb:X', witness: true })
    expect(witness[0]).toEqual({ assetId: 'rgb:X', assignment: 'Any' })
  })

  it.each([false, true])('createRgbInvoice forwards the receive terms (witness: %s)', async (witness) => {
    const receive = vi.fn(async (..._args: any[]) => ({ invoice: 'inv', recipientId: 'r' }))
    const adapter = connected(witness ? { witnessReceive: receive } : { blindReceive: receive })
    const assignment = { type: 'Fungible', value: 5 }

    await adapter.createRgbInvoice({
      assetId: 'rgb:X', witness, assignment, quota: 3, receiveAmountPolicy: 'Exact', encryption: 'Optional',
    })
    expect(receive.mock.calls[0]![3]).toBe('Exact')
    expect(receive.mock.calls[0]!.slice(7)).toEqual(['Optional', 3])

    await adapter.createRgbInvoice({ assetId: 'rgb:X', witness, assignment })
    expect(receive.mock.calls[1]![3]).toBe('Whatever')
    expect(receive.mock.calls[1]!.slice(7)).toEqual([null, null])
  })

  it.each([
    ['Exact without an amount', { receiveAmountPolicy: 'Exact' }],
    ['AtLeast with a zero amount', { receiveAmountPolicy: 'AtLeast', amount: 0 }],
    ['Exact for a non-fungible asset', { receiveAmountPolicy: 'Exact', amount: 1, assignment: { type: 'NonFungible' } }],
    ['an unknown policy', { receiveAmountPolicy: 'AtMost', amount: 5 }],
    ['a zero quota', { quota: 0 }],
    ['a fractional quota', { quota: 1.5 }],
    ['a quota above 32 bits', { quota: 2 ** 32 }],
    ['an unknown encryption', { encryption: 'None' }],
  ])('createRgbInvoice refuses %s', async (_name, terms) => {
    const blindReceive = vi.fn()
    const adapter = connected({ blindReceive })
    await expect(adapter.createRgbInvoice({ assetId: 'rgb:X', ...terms } as any)).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    })
    expect(blindReceive).not.toHaveBeenCalled()
  })

  it('sends an asset to an invoice via begin → signPsbt → end', async () => {
    const seen: any = {}
    const adapter = connected({
      sendBegin: async (
        online: any,
        map: any,
        donation: any,
        feeRate: any,
        minConf: any,
        expiration: any,
        senderEndpoint: any,
        lockTime: any,
        dryRun: any,
      ) => {
        Object.assign(seen, { online, map, donation, feeRate, minConf, expiration, senderEndpoint, lockTime, dryRun })
        return { psbt: 'unsigned-psbt', batchTransferIdx: 4 }
      },
      signPsbt: (p: string) => `signed:${p}`,
      sendEnd: async (_online: any, signed: string) => {
        seen.signed = signed
        return { txid: 'sent', batchTransferIdx: 4, entropy: 18446744073709551557n }
      },
    })
    const res = await adapter.sendAsset({ token: 'rgb:USDT', recipient: 'rgb:USDT/blinded', amount: 42, feeRate: 3 })
    // plain values only: a host passes this through structured clone or JSON
    expect(res).toEqual({ txid: 'sent', batchTransferIdx: 4, entropy: '18446744073709551557' })
    expect(JSON.parse(JSON.stringify(res))).toEqual(res)
    expect(seen.signed).toBe('signed:unsigned-psbt')
    expect(seen.online).toEqual({ _online: true })
    expect(seen.feeRate).toBe(3n)
    expect(seen.senderEndpoint).toBe('rpc://proxy.example')
    expect(seen.dryRun).toBe(false)
    expect(seen.map['rgb:USDT'][0]).toEqual({
      recipientId: 'utxob:x',
      assignment: { Fungible: 42 },
      transportEndpoints: ['rpc://recipient.proxy'],
      publicKey: 'aa'.repeat(32),
      encryption: 'Required',
      expirationTimestamp: INVOICE_EXPIRATION,
    })
    // An hour at most, and never within rgb-lib's margin of the invoice expiration.
    expect(seen.expiration).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 3600)
    expect(seen.expiration).toBeLessThanOrEqual(INVOICE_EXPIRATION - 600)
  })

  it('requires asset send amounts to be positive safe integers', async () => {
    const sendBegin = vi.fn()
    const adapter = connected({ sendBegin })
    const invalid = [
      { amount: 1.5 },
      { amount: 2, assignment: { type: 'Fungible', value: 3 } },
      { amount: Number.MAX_SAFE_INTEGER + 1 },
      { amount: '2' },
      { assignment: { type: 'Fungible', value: 1.5 } },
    ]
    for (const params of invalid) {
      await expect(
        adapter.sendAsset({ token: 'rgb:USDT', recipient: 'rgb:USDT/blinded', ...params } as any),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    }
    expect(sendBegin).not.toHaveBeenCalled()
  })

  it('refuses a send to a bare recipient id: protocol 1.0 needs the invoice', async () => {
    const sendBegin = vi.fn()
    const adapter = connected({ sendBegin })
    await expect(
      adapter.sendAsset({ token: 'rgb:USDT', recipient: 'utxob:x', amount: 1 }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(sendBegin).not.toHaveBeenCalled()
  })

  it('refuses an invoice that pays another recipient than the one named', async () => {
    const sendBegin = vi.fn()
    const adapter = connected({ sendBegin })
    await expect(
      adapter.sendAsset({ token: 'rgb:USDT', recipient: 'utxob:other', invoice: 'rgb:USDT/blinded', amount: 1 }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(sendBegin).not.toHaveBeenCalled()
  })

  it('refuses an invoice for another asset', async () => {
    const sendBegin = vi.fn()
    const adapter = connected({ sendBegin })
    await expect(
      adapter.sendAsset({ token: 'rgb:OTHER', recipient: 'utxob:x', invoice: 'rgb:USDT/blinded', amount: 1 }),
    ).rejects.toThrow(/rgb:USDT/)
    expect(sendBegin).not.toHaveBeenCalled()
  })

  it('refuses an invoice that expires within the operation margin', async () => {
    INVOICES['rgb:USDT/soon'] = { ...INVOICES['rgb:USDT/blinded'], expirationTimestamp: BigInt(Math.floor(Date.now() / 1000) + 300) }
    const sendBegin = vi.fn()
    const adapter = connected({ sendBegin })
    await expect(
      adapter.sendAsset({ token: 'rgb:USDT', recipient: 'rgb:USDT/soon', amount: 1 }),
    ).rejects.toMatchObject({ code: 'INVOICE_EXPIRED' })
    expect(sendBegin).not.toHaveBeenCalled()
  })

  it('lets the caller override the invoice transport endpoints', async () => {
    const seen: any = {}
    const adapter = connected({
      sendBegin: async (_o: any, map: any) => {
        seen.map = map
        return { psbt: 'unsigned' }
      },
      signPsbt: (p: string) => `signed:${p}`,
      sendEnd: async () => ({ txid: 'sent' }),
    })
    await adapter.sendAsset({
      assetId: 'rgb:USDT',
      recipientId: 'rgb:USDT/blinded',
      amount: 1,
      assignment: { type: 'Fungible', value: 1 },
      transportEndpoints: ['rpc://override.proxy'],
    } as any)
    expect(seen.map['rgb:USDT'][0].transportEndpoints).toEqual(['rpc://override.proxy'])
  })

  it('sends witness data with a decimal amount and no blinding', async () => {
    const seen: any = {}
    const adapter = connected({
      sendBegin: async (_o: any, map: any) => {
        seen.map = map
        return { psbt: 'unsigned' }
      },
      signPsbt: (p: string) => `signed:${p}`,
      sendEnd: async () => ({ txid: 'sent' }),
    })
    await adapter.sendAsset({
      token: 'rgb:USDT',
      recipient: 'rgb:USDT/witness',
      amount: 7,
      witness_data: { amount_sat: 1200 },
    })
    expect(seen.map['rgb:USDT'][0]).toMatchObject({
      recipientId: 'bcrt:wvout:w',
      encryption: 'Optional',
      witnessData: { amountSat: 1200, blinding: null },
    })
  })

  it('refuses a witness send that picks its own blinding', async () => {
    const sendBegin = vi.fn()
    const adapter = connected({ sendBegin })
    await expect(
      adapter.sendAsset({
        token: 'rgb:USDT',
        recipient: 'rgb:USDT/witness',
        amount: 7,
        witness_data: { amount_sat: 1200, blinding: 5 },
      }),
    ).rejects.toThrow(/blinding/)
    expect(sendBegin).not.toHaveBeenCalled()
  })

  it('normalizes the rgb-lib transaction type (deposit/send → User, machinery kept)', async () => {
    const adapter = connected({
      listTransactions: () => [
        // External deposit — confirmed, received only.
        { txid: 'dep', received: 53000, sent: 0, transactionType: 'User', confirmationTime: { timestamp: 100 } },
        // Plain BTC send — unrecognized/odd casing must still surface as User.
        { txid: 'wd', received: 0, sent: 21000, transactionType: 'whatever' },
        // RGB machinery — keeps its identity so a host can hide it.
        { txid: 'utxos', received: 0, sent: 600, transactionType: 'CreateUtxos' },
      ],
    })
    const txs = await adapter.listTransactions()
    const byId = Object.fromEntries(txs.map((t) => [t.id, t]))
    expect((byId.dep.protocolData as any).transactionType).toBe('User')
    expect(byId.dep.type).toBe('receive')
    expect((byId.wd.protocolData as any).transactionType).toBe('User')
    expect(byId.wd.type).toBe('send')
    expect((byId.utxos.protocolData as any).transactionType).toBe('CreateUtxos')
  })

  it('normalizes BTC transaction amount aliases and signed amounts', async () => {
    const adapter = connected({
      listTransactions: () => [
        { txid: 'dep', amountSat: 12000, direction: 'Incoming', confirmationTime: 101 },
        { txid: 'wd', amount: -7000, confirmation_time: { timestamp: 102 } },
      ],
    })
    const txs = await adapter.listTransactions()
    expect(txs[0]).toMatchObject({ id: 'wd', type: 'send', amount: 7000, timestamp: 102000 })
    expect(txs[1]).toMatchObject({ id: 'dep', type: 'receive', amount: 12000, timestamp: 101000 })
  })

  it('sends BTC on-chain via sendBtcBegin → signPsbt → sendBtcEnd', async () => {
    const seen: any = {}
    const adapter = connected({
      sendBtcBegin: async (_o: any, address: string, amount: any, feeRate: any) => {
        Object.assign(seen, { address, amount, feeRate })
        return 'unsigned'
      },
      signPsbt: (p: string) => `signed:${p}`,
      sendBtcEnd: async () => 'btctxid',
    })
    const res = await adapter.sendBtcOnchain({ address: 'bcrt1qdest', amount: 1000, feeRate: 2 })
    expect(res).toMatchObject({ ok: true, txid: 'btctxid' })
    expect(seen).toMatchObject({ address: 'bcrt1qdest', amount: 1000n, feeRate: 2n })
  })

  it('creates RGB UTXOs via begin → sign → end', async () => {
    const order: string[] = []
    const adapter = connected({
      createUtxosBegin: async () => {
        order.push('begin')
        return 'unsigned'
      },
      signPsbt: (p: string) => {
        order.push('sign')
        return `signed:${p}`
      },
      createUtxosEnd: async () => {
        order.push('end')
        return 3
      },
    })
    expect(await adapter.createRgbUtxos({ num: 3 })).toEqual({ success: true })
    expect(order).toEqual(['begin', 'sign', 'end'])
  })

  describe('releasing inputs of a failed vanilla operation', () => {
    function vanilla(endError: Error | null, signError: Error | null = null) {
      const pending = new Set(['older'])
      const aborted: string[] = []
      const adapter = connected({
        listPendingVanillaTxs: () => [...pending].map((txid) => ({ txid })),
        abortPendingVanillaTx: (txid: string) => {
          aborted.push(txid)
          pending.delete(txid)
        },
        sendBtcBegin: async () => {
          pending.add('mine')
          return 'unsigned'
        },
        signPsbt: (p: string) => {
          if (signError) throw signError
          return `signed:${p}`
        },
        sendBtcEnd: async () => {
          if (endError) throw endError
          return 'btctxid'
        },
      })
      return { adapter, aborted }
    }
    const send = (adapter: RgbLibWasmAdapter) =>
      adapter.sendBtcOnchain({ address: 'bcrt1qdest', amount: 1000, feeRate: 2 })

    it('releases only its own operation when signing fails', async () => {
      const { adapter, aborted } = vanilla(null, new Error('cannot sign'))
      await expect(send(adapter)).rejects.toThrow('cannot sign')
      expect(aborted).toEqual(['mine'])
    })

    it('releases it when the network rejected the broadcast', async () => {
      const { adapter, aborted } = vanilla(new Error('Failed broadcast: min relay fee not met'))
      await expect(send(adapter)).rejects.toThrow('Failed broadcast')
      expect(aborted).toEqual(['mine'])
    })

    it('keeps it when the transaction may already be on the network', async () => {
      for (const message of [
        'Failed broadcast: txn-already-known',
        'Failed broadcast: bad-txns-inputs-missingorspent',
        'Indexer timeout',
      ]) {
        const { adapter, aborted } = vanilla(new Error(message))
        await expect(send(adapter)).rejects.toThrow()
        expect(aborted).toEqual([])
      }
    })
  })

  it('returns a BTC address from getAddress when no assetId is given', async () => {
    const adapter = connected({ getAddress: () => 'bcrt1qbtc' })
    expect(await adapter.getReceiveAddress()).toMatchObject({ address: 'bcrt1qbtc', format: 'BTC_ADDRESS' })
  })

  it('returns the BTC on-chain address for the "BTC" asset id (not a blinded invoice)', async () => {
    let blindCalled = false
    const adapter = connected({
      getAddress: () => 'bcrt1qbtc',
      blindReceive: async () => {
        blindCalled = true
        return { invoice: 'rgb:should-not-happen' }
      },
    })
    expect(await adapter.getReceiveAddress('BTC')).toMatchObject({
      address: 'bcrt1qbtc',
      format: 'BTC_ADDRESS',
    })
    expect(blindCalled).toBe(false)
  })

  it('normalizes the receive result to a structured-clone-safe object (no BigInt)', async () => {
    const adapter = connected({
      witnessReceive: async () => ({
        invoice: 'witinv',
        recipientId: 'wid',
        // rgb-lib can hand back BigInt — must not leak to the message layer.
        expirationTimestamp: 1700000000n as unknown as number,
        batchTransferIdx: 3n as unknown as number,
      }),
    })
    const inv: any = await adapter.createRgbInvoice({ assetId: 'rgb:X', witness: true })
    expect(typeof inv.expirationTimestamp).toBe('number')
    expect(typeof inv.batchTransferIdx).toBe('number')
    expect(inv.recipient_id).toBe('wid')
    expect(() => structuredClone(inv)).not.toThrow()
  })

  it('clears the online handle on disconnect', async () => {
    const adapter = connected({ dispose: async () => {} })
    await adapter.disconnect()
    expect((adapter as any).online).toBeNull()
    expect(adapter.isConnected()).toBe(false)
  })

  it('frees the wasm wallet on disconnect, after calls already queued', async () => {
    const order: string[] = []
    let finishSync!: () => void
    const adapter = connected({
      sync: () =>
        new Promise<void>((resolve) => {
          finishSync = () => {
            order.push('sync')
            resolve()
          }
        }),
      free: () => {
        order.push('free')
      },
    })
    ;(adapter as any).account = serializeWasmAccount((adapter as any).account)
    const pending = (adapter as any).account.sync()
    const done = adapter.disconnect()
    await vi.waitFor(() => expect(finishSync).toBeTypeOf('function'))
    expect(order).toEqual([])
    finishSync()
    await Promise.all([pending, done])
    expect(order).toEqual(['sync', 'free'])
  })

  it('still disconnects when the wasm wallet was already freed', async () => {
    const adapter = connected({
      free: () => {
        throw new Error('null pointer passed to rust')
      },
    })
    await expect(adapter.disconnect()).resolves.toBeUndefined()
    expect(adapter.isConnected()).toBe(false)
  })

  // ---- Backup / VSS ------------------------------------------------------
  it('backup returns the encrypted bytes from rgb-lib', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const adapter = connected({ backup: (pw: string) => (pw === 'pw' ? bytes : new Uint8Array()) })
    expect(await adapter.backup('pw')).toBe(bytes)
  })

  it('restoreBackup restores into the open wallet, forwarding bytes + password', async () => {
    const seen: any = {}
    const bytes = new Uint8Array([9, 9])
    const adapter = connected({
      restoreBackupInto: async (b: Uint8Array, pw: string) => {
        seen.b = b
        seen.pw = pw
      },
    })
    await adapter.restoreBackup({ backupBytes: bytes, password: 'secret' })
    expect(seen.b).toBe(bytes)
    expect(seen.pw).toBe('secret')
  })

  it('backupInfo coerces the rgb-lib boolean to { required }', async () => {
    const adapter = connected({ backupInfo: () => 1 as any })
    expect(await adapter.backupInfo()).toEqual({ required: true })
  })

  it('configureVssBackup forwards (serverUrl, storeId, signing key bytes) positionally', async () => {
    const seen: any = {}
    const adapter = connected({
      configureVssBackup: (url: string, store: string, key: Uint8Array) => {
        seen.url = url
        seen.store = store
        seen.key = key
      },
    })
    await adapter.configureVssBackup({
      serverUrl: 'https://vss.kaleidoswap.com/vss',
      storeId: 'wallet-abc',
      signingKeyHex: 'ab'.repeat(32),
    })
    expect(seen).toEqual({
      url: 'https://vss.kaleidoswap.com/vss',
      store: 'wallet-abc',
      key: new Uint8Array(32).fill(0xab),
    })
  })

  it('vssBackup normalizes a BigInt server version to a plain number', async () => {
    const adapter = connected({ backupToStore: async () => 7n })
    expect(await adapter.vssBackup()).toEqual({ serverVersion: 7 })
  })

  it('vssBackupInfo drops the BigInt of the server version', async () => {
    const adapter = connected({
      backupStoreInfo: async () => ({ backupExists: true, serverVersion: 12n, backupRequired: false }),
    })
    const info = await adapter.vssBackupInfo()
    expect(info).toEqual({ backupExists: true, serverVersion: 12, backupRequired: false })
    expect(typeof info.serverVersion).toBe('number')
  })

  it('vssBackupInfo tolerates a missing server_version (null)', async () => {
    const adapter = connected({
      backupStoreInfo: async () => ({ backupExists: false, serverVersion: null, backupRequired: true }),
    })
    expect(await adapter.vssBackupInfo()).toEqual({
      backupExists: false,
      serverVersion: null,
      backupRequired: true,
    })
  })

  it('vssRestoreBackup and disableVssBackup forward to the account', async () => {
    const seen: any = {}
    const adapter = connected({
      restoreFromStore: async () => {
        seen.restored = true
      },
      disableBackupStore: () => {
        seen.disabled = true
      },
    })
    await adapter.vssRestoreBackup()
    await adapter.disableVssBackup()
    expect(seen).toEqual({ restored: true, disabled: true })
  })

  describe('issueAssetNia', () => {
    it('normalizes a freshly issued asset into the RGB_L1 profile', async () => {
      let flushed = false
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: { settled: 1000, spendable: 1000 } }),
        issueAssetNia: () => ({
          assetId: 'rgb:NEW',
          ticker: 'NEW',
          name: 'New Asset',
          precision: 2,
          balance: { settled: 500, spendable: 500 },
        }),
        flush: async () => {
          flushed = true
        },
      })
      const asset = await adapter.issueAssetNia({ ticker: 'NEW', name: 'New Asset', precision: 2, amounts: [500] })
      expect(asset).toMatchObject({ id: 'rgb:NEW', ticker: 'NEW', precision: 2, protocol: 'RGB_L1' })
      expect(asset.balance.total).toBe(500)
      // Issuance mutates RGB state, which cannot be rebuilt from the seed.
      expect(flushed).toBe(true)
    })

    it('reads through the prototype getters of a wasm-bindgen instance', async () => {
      // Current builds return plain serde objects; keep the getter walk so a
      // build that hands back a class instance (no enumerable own properties,
      // so `{ ...raw }` is `{}`) still normalizes.
      class WasmAssetNia {
        get assetId() {
          return 'rgb:WASM'
        }
        get ticker() {
          return 'WASM'
        }
        get precision() {
          return 0
        }
      }
      const raw = new WasmAssetNia()
      expect({ ...raw }).toEqual({})

      const adapter = connected({
        getBtcBalance: () => ({ vanilla: { settled: 0, spendable: 0 } }),
        issueAssetNia: () => raw,
      })
      const asset = await adapter.issueAssetNia({ ticker: 'WASM', name: 'Wasm', amounts: [1] })
      expect(asset).toMatchObject({ id: 'rgb:WASM', ticker: 'WASM', protocol: 'RGB_L1' })
    })

    it('prefers toJSON when the binding provides one', async () => {
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: { settled: 0, spendable: 0 } }),
        issueAssetNia: () => ({ toJSON: () => ({ asset_id: 'rgb:JSON', ticker: 'JSN' }) }),
      })
      expect(await adapter.issueAssetNia({ ticker: 'JSN', name: 'Json', amounts: [1] })).toMatchObject({
        id: 'rgb:JSON',
      })
    })

    it('throws instead of reporting a hollow success when no asset id comes back', async () => {
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: { settled: 0, spendable: 0 } }),
        issueAssetNia: () => ({}),
      })
      await expect(
        adapter.issueAssetNia({ ticker: 'NIL', name: 'Nil', amounts: [1] })
      ).rejects.toThrow(/no asset id/i)
    })

    it('fails closed when the rgb-lib build ships no issuance binding', async () => {
      const adapter = connected({ getBtcBalance: () => ({ vanilla: {} }) })
      await expect(
        adapter.issueAssetNia({ ticker: 'X', name: 'X', amounts: [1] })
      ).rejects.toThrow(/not available/i)
    })

    it('rejects an empty amounts list', async () => {
      const adapter = connected({ getBtcBalance: () => ({ vanilla: {} }), issueAssetNia: () => ({}) })
      await expect(adapter.issueAssetNia({ ticker: 'X', name: 'X', amounts: [] })).rejects.toThrow(
        /at least one issuance amount/i
      )
    })

    it('carries the issuance fields into metadata (camelCase)', async () => {
      const media = { filePath: '/tmp/logo.png', mime: 'image/png' }
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: {} }),
        issueAssetNia: () => ({
          assetId: 'rgb:META',
          ticker: 'META',
          name: 'Meta',
          precision: 0,
          issuedSupply: 1500,
          timestamp: 1_700_000_000,
          addedAt: 1_700_000_001,
          media,
          balance: { settled: 1500, spendable: 1500 },
        }),
      })
      const asset = await adapter.issueAssetNia({ ticker: 'META', name: 'Meta', amounts: [1000, 500] })
      expect(asset.metadata).toEqual({
        issued_supply: 1500,
        timestamp: 1_700_000_000,
        added_at: 1_700_000_001,
        media,
      })
    })

    it('carries the issuance fields into metadata (snake_case, no media)', async () => {
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: {} }),
        issueAssetNia: () => ({
          asset_id: 'rgb:SNAKE',
          ticker: 'SNK',
          issued_supply: '42',
          timestamp: 1_700_000_000,
          added_at: 1_700_000_002,
          media: null,
        }),
      })
      const asset = await adapter.issueAssetNia({ ticker: 'SNK', name: 'Snake', amounts: [42] })
      expect(asset.metadata).toEqual({ issued_supply: 42, timestamp: 1_700_000_000, added_at: 1_700_000_002 })
    })

    it('leaves metadata unset when the binding reports no issuance fields', async () => {
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: {} }),
        issueAssetNia: () => ({ assetId: 'rgb:BARE', ticker: 'BARE' }),
      })
      const asset = await adapter.issueAssetNia({ ticker: 'BARE', name: 'Bare', amounts: [1] })
      expect(asset.metadata).toBeUndefined()
    })

    it('wraps a wasm throw (a bare string) into a ProtocolError with a stable code', async () => {
      let flushed = false
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: {} }),
        issueAssetNia: () => {
          throw 'InsufficientAllocationSlots'
        },
        flush: async () => {
          flushed = true
        },
      })
      const err = await adapter.issueAssetNia({ ticker: 'X', name: 'X', amounts: [1] }).catch((e) => e)
      expect(err).toMatchObject({
        name: 'ProtocolError',
        protocol: 'RGB_L1',
        code: 'ISSUANCE_FAILED',
        details: { message: 'InsufficientAllocationSlots' },
      })
      expect(err.message).toMatch(/NIA issuance failed: InsufficientAllocationSlots/)
      // Nothing was issued, so there is no state worth flushing.
      expect(flushed).toBe(false)
    })

    it('wraps an Error thrown by the binding the same way', async () => {
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: {} }),
        issueAssetNia: () => {
          throw new Error('wallet is offline')
        },
      })
      const err = await adapter.issueAssetNia({ ticker: 'X', name: 'X', amounts: [1] }).catch((e) => e)
      expect(err).toMatchObject({ code: 'ISSUANCE_FAILED', details: { message: 'wallet is offline' } })
    })

    it.each([[0], [-1], [1.5], [Number.NaN], [Number.MAX_SAFE_INTEGER + 1], [10, 0]])(
      'rejects amounts %j before calling into wasm',
      async (...amounts) => {
        let called = false
        const adapter = connected({
          getBtcBalance: () => ({ vanilla: {} }),
          issueAssetNia: () => {
            called = true
            return { assetId: 'rgb:NO' }
          },
        })
        const err = await adapter.issueAssetNia({ ticker: 'X', name: 'X', amounts }).catch((e) => e)
        expect(err).toMatchObject({ name: 'ProtocolError', protocol: 'RGB_L1', code: 'BAD_REQUEST' })
        expect(err.message).toMatch(/positive safe integers/i)
        expect(called).toBe(false)
      }
    )

    it('accepts amounts up to MAX_SAFE_INTEGER', async () => {
      const adapter = connected({
        getBtcBalance: () => ({ vanilla: {} }),
        issueAssetNia: (_t: string, _n: string, _p: number, amounts: number[]) => ({
          assetId: 'rgb:MAX',
          issuedSupply: amounts.reduce((a, b) => a + b, 0),
        }),
      })
      const asset = await adapter.issueAssetNia({ ticker: 'MAX', name: 'Max', amounts: [Number.MAX_SAFE_INTEGER] })
      expect(asset.metadata?.issued_supply).toBe(Number.MAX_SAFE_INTEGER)
    })
  })

  /**
   * #107: rgb-lib's `listTransfers(null)` returns only transfers with no asset.
   * The fake below applies that filter, as rgb-lib does, to a blank-invoice
   * receive whose consignment has validated and so gained an asset id.
   */
  describe('transfers across assets (#107)', () => {
    const invoice = 'rgb:~/~/~/bc:utxob:recv-1'
    const db = [
      { assetId: 'rgb:NIA', idx: 1, status: 2, recipientId: 'utxob:recv-1', invoiceString: invoice },
      { assetId: 'rgb:NIA', idx: 2, status: 2, recipientId: 'utxob:other' },
      { assetId: null, idx: 3, status: 0, recipientId: 'utxob:blank' },
    ]
    const account = () => {
      const calls: unknown[] = []
      return {
        calls,
        listAssets: () => ({ nia: [{ assetId: 'rgb:NIA', precision: 0 }], ifa: [] }),
        listTransfers: (filter: { Id: string } | 'None', scope: string) => {
          calls.push(filter, scope)
          const assetId = filter === 'None' ? null : filter.Id
          return db.filter((t) => t.assetId === assetId).map(({ assetId: _a, ...row }) => row)
        },
      }
    }

    it('getInvoiceStatus still finds a blank-invoice receive once it has an asset id', async () => {
      const adapter = connected(account())
      const res: any = await adapter.getInvoiceStatus({ invoice })
      expect(res.status).toBe(2)
      expect(res.transfer.idx).toBe(1)
    })

    it('listTransfers() with no asset returns every asset and asset-less transfer, tagged', async () => {
      const acc = account()
      const rows: any = await connected(acc).listTransfers()
      expect(rows.map((t: any) => t.idx).sort()).toEqual([1, 2, 3])
      expect(rows.find((t: any) => t.idx === 1).assetId).toBe('rgb:NIA')
      expect(acc.calls).toEqual([{ Id: 'rgb:NIA' }, 'All', 'None', 'All'])
    })

    it('listTransfers({ asset_id }) stays a single filtered call', async () => {
      const acc = account()
      const rows: any = await connected(acc).listTransfers({ asset_id: 'rgb:NIA' })
      expect(rows.map((t: any) => t.idx)).toEqual([1, 2])
      expect(acc.calls).toEqual([{ Id: 'rgb:NIA' }, 'All'])
    })
  })

  // #108: a transfer rgb-lib cannot advance comes back as a failure, not a throw.
  it('refreshBalances logs per-transfer refresh failures instead of dropping them', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const adapter = connected({
        sync: async () => {},
        refresh: async () =>
          new Map([
            [4, { updatedStatus: null, failure: { Internal: { details: 'consignment not found in memory' } } }],
            [5, { updatedStatus: 2, failure: null }],
          ]),
      })
      await adapter.refreshBalances()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('batch 4')
      expect(String(warn.mock.calls[0][1])).toContain('consignment not found in memory')
    } finally {
      warn.mockRestore()
    }
  })
})

describe('createWdkRegistry rgbL1Backing', () => {
  it('registers the native backing by default and the wasm backing when asked', () => {
    const nativeReg = createWdkRegistry({ enabled: ['RGB_L1'] })
    expect(nativeReg.get('RGB_L1')?.version).toBe('0.1.0-wdk')

    const wasmReg = createWdkRegistry({ enabled: ['RGB_L1'], rgbL1Backing: 'wasm' })
    expect(wasmReg.get('RGB_L1')?.version).toBe('0.1.0-wasm')
  })
})
