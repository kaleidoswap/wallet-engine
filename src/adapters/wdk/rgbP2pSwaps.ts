/**
 * Interactive RGB ↔ BTC swaps (UniSat's "pure P2P" flow, Masked's `p2p*` calls):
 * the mapping between rgb-lib-wasm's swap objects and the wallet-engine contract.
 * PSBTs leave as hex, the shape markets relay between wallets.
 */

import { base64, hex } from '@scure/base'
import { ProtocolError } from '../../types/base'
import type { RgbP2pBuy, RgbP2pSale, RgbP2pSaleStage } from '../IProtocolAdapter'

/** The IRgbP2pSwapOperations methods, hidden when the wasm build lacks the bindings. */
export const P2P_SWAP_METHODS = [
  'p2pListable',
  'beginP2pSale',
  'publishP2pSale',
  'commitP2pSale',
  'finishP2pSale',
  'cancelP2pSale',
  'listP2pSales',
  'beginP2pBuy',
  'signP2pBuy',
  'acceptP2pBuy',
  'cancelP2pBuy',
  'listP2pBuys',
] as const

/** Sats the buyer pays back to the seller's seal script for the rest of a partial fill (rgbp2p.trade's value). */
export const P2P_PARTIAL_CHANGE_SATS = 600

/** How long the buyer's invoice, and so the seller's operation, stays open. */
export const P2P_INVOICE_DURATION_SECS = 2 * 60 * 60

export function p2pSwapsUnsupported(): ProtocolError {
  return new ProtocolError('Interactive swaps are not available in this rgb-lib-wasm build', 'RGB_L1', 'NOT_SUPPORTED')
}

export function swapInvalid(message: string): ProtocolError {
  return new ProtocolError(message, 'RGB_L1', 'SWAP_MISMATCH')
}

/** rgb-lib's "Swap refused: …" errors are check failures the caller can show. */
export function p2pSwapError(e: unknown): unknown {
  const message = e instanceof Error ? e.message : String(e)
  if (/Swap refused:/.test(message)) return swapInvalid(message.replace(/^.*Swap refused:\s*/, ''))
  return e
}

/** A PSBT as hex, from base64 or hex. */
export function psbtHex(psbt: string): string {
  const s = psbt.trim()
  if (/^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0) return s.toLowerCase()
  return hex.encode(base64.decode(s))
}

export const bigintString = (v: unknown): string => (typeof v === 'bigint' ? v.toString() : String(v ?? '0'))

const SALE_STAGES: Record<string, RgbP2pSaleStage> = {
  Coloured: 'coloured',
  Published: 'signed',
  Committed: 'committed',
  Done: 'done',
  Cancelling: 'cancelling',
  Cancelled: 'cancelled',
}

export function toP2pSale(raw: any): RgbP2pSale {
  return {
    txid: String(raw?.txid ?? ''),
    stage: SALE_STAGES[String(raw?.stage)] ?? 'cancelled',
    assetId: String(raw?.assetId ?? ''),
    amount: bigintString(raw?.amount),
    sealAmount: bigintString(raw?.sealAmount),
    priceSats: bigintString(raw?.priceSats),
    sealOutpoint: String(raw?.sealOutpoint ?? ''),
    payoutScript: String(raw?.payoutScript ?? ''),
    changeVout: raw?.changeVout == null ? undefined : Number(raw.changeVout),
    recipientId: String(raw?.recipientId ?? ''),
    colouredPsbtHex: raw?.colouredPsbt ? psbtHex(String(raw.colouredPsbt)) : '',
    makerSignedPsbtHex: raw?.makerSignedPsbt ? psbtHex(String(raw.makerSignedPsbt)) : undefined,
    commitment: raw?.commitment ?? undefined,
    createdAt: Number(raw?.createdAt ?? 0),
  }
}

export function toP2pBuy(raw: any): RgbP2pBuy {
  return {
    recipientId: String(raw?.recipientId ?? ''),
    assetId: raw?.assetId ?? undefined,
    amount: raw?.amount == null ? undefined : bigintString(raw.amount),
    priceSats: raw?.priceSats == null ? undefined : bigintString(raw.priceSats),
    txid: raw?.txid ?? undefined,
    signed: raw?.buyerPsbtHash != null,
    accepted: Boolean(raw?.accepted),
    received:
      raw?.received == null
        ? undefined
        : {
            txid: String(raw.received.txid),
            assetId: String(raw.received.assetId),
            amount: bigintString(raw.received.amount),
          },
    createdAt: Number(raw?.createdAt ?? 0),
  }
}
