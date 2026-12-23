/**
 * A Spark account on `@buildonspark/spark-sdk` directly.
 *
 * Keeps the method names of the `@tetherto/wdk-wallet-spark` account it
 * replaces, `_wallet` included: hosts subclass `SparkWdkAdapter` and call them.
 */

import { assertSparkDerivation, wdkCompatKeysGenerator, type SparkDerivation } from './spark-identity'

/** Longest wait for the SDK's leaf optimisation after a sync. */
const OPTIMIZATION_WAIT_MS = 10_000

export interface SparkSdkAccountOptions {
  /** Seed bytes, from `resolveWalletSeed`. */
  seed: Uint8Array
  /** SDK network name, e.g. `MAINNET`. */
  network: string
  derivation: SparkDerivation
  /** Account under the derivation. `SPARK_SDK` has only account 0. */
  index?: number
}

/** Open the wallet the seed, derivation and index name. */
export async function openSparkSdkAccount(sdk: any, options: SparkSdkAccountOptions): Promise<SparkSdkAccount> {
  const { seed, network, derivation, index = 0 } = options
  assertSparkDerivation(derivation)
  if (derivation === 'SPARK_SDK' && index !== 0) {
    throw new Error('The SPARK_SDK derivation has a single account (index 0)')
  }
  const signer =
    derivation === 'WDK_COMPAT'
      ? new sdk.DefaultSparkSigner({ sparkKeysGenerator: wdkCompatKeysGenerator(index) })
      : new sdk.DefaultSparkSigner()
  // Not getOrCreateWallet(): that shares one wallet between every caller with
  // the same identity, so one adapter disconnecting would close another's.
  const { wallet } = await sdk.SparkWallet.initialize({ mnemonicOrSeed: seed, signer, options: { network } })
  // Authenticated as the wallet itself. An anonymous reader is refused the
  // history of a wallet in privacy mode, which `SparkAdapter` turns on.
  const reader = sdk.SparkReadonlyClient.createWithSigner({ network }, signer)
  return new SparkSdkAccount(wallet, signer, reader)
}

export class SparkSdkAccount {
  constructor(
    /** The SDK wallet, for what this surface does not cover. */
    readonly _wallet: any,
    private readonly signer: any,
    private readonly reader: any,
  ) {}

  getAddress(): Promise<string> {
    return this._wallet.getSparkAddress()
  }

  getIdentityKey(): Promise<string> {
    return this._wallet.getIdentityPublicKey()
  }

  getStaticDepositAddress(): Promise<string> {
    return this._wallet.getStaticDepositAddress()
  }

  async sendTransaction({ to, value }: { to: string; value: number | bigint }): Promise<{ hash: string; fee: bigint }> {
    const { id } = await this._wallet.transfer({ receiverSparkAddress: to, amountSats: Number(value) })
    return { hash: id, fee: 0n }
  }

  /** Spark transfers are free. */
  async quoteSendTransaction(_tx: { to: string; value: number | bigint }): Promise<{ fee: bigint }> {
    return { fee: 0n }
  }

  createLightningInvoice(params: any): Promise<any> {
    return this._wallet.createLightningInvoice(params)
  }

  payLightningInvoice(params: any): Promise<any> {
    return this._wallet.payLightningInvoice(params)
  }

  async quotePayLightningInvoice(params: any): Promise<bigint> {
    return BigInt(await this._wallet.getLightningSendFeeEstimate(params))
  }

  quoteWithdraw(params: any): Promise<any> {
    return this._wallet.getWithdrawalFeeQuote(params)
  }

  createSparkSatsInvoice(params: any): Promise<string> {
    return this._wallet.createSatsInvoice(params)
  }

  createSparkTokensInvoice(params: any): Promise<string> {
    return this._wallet.createTokensInvoice(params)
  }

  paySparkInvoice(invoices: any[]): Promise<any> {
    return this._wallet.fulfillSparkInvoice(invoices)
  }

  async getTransactionReceipt(id: string): Promise<any | null> {
    const transfers = await this.reader.getTransfersByIds([id])
    return transfers[0] ?? null
  }

  /** Newest first. Pages until `limit` rows or the end of the history. */
  async getTransfers({ limit = 10, skip = 0 }: { limit?: number; skip?: number } = {}): Promise<any[]> {
    const wanted = limit + skip
    if (wanted <= 0) return []
    const sparkAddress = await this.getAddress()
    const rows: any[] = []
    while (rows.length < wanted) {
      const { transfers } = await this.reader.getTransfers({ sparkAddress, limit: wanted, offset: rows.length })
      if (!transfers.length) break
      rows.push(...transfers)
    }
    return rows.slice(skip, wanted)
  }

  async syncWalletBalance(): Promise<void> {
    await this._wallet.experimental_syncWallet()
    const deadline = Date.now() + OPTIMIZATION_WAIT_MS
    while ((await this._wallet.isOptimizationInProgress()) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }

  /** Close the connections and wipe the keys, without waiting for the first to do the second. */
  async dispose(): Promise<void> {
    const closing = Promise.allSettled([
      this._wallet.cleanup(),
      Promise.resolve(this.reader.connectionManager?.closeConnections?.()),
    ])
    this.wipeKeys()
    const [wallet] = await closing
    if (wallet.status === 'rejected') throw wallet.reason
  }

  private wipeKeys(): void {
    for (const name of ['identityKey', 'depositKey']) {
      this.signer[name]?.privateKey?.fill(0)
      this.signer[name] = null
    }
    for (const name of ['signingKey', 'staticDepositKey', 'htlcPreimageKey']) {
      this.signer[name]?.wipePrivateData?.()
      this.signer[name] = null
    }
  }
}
