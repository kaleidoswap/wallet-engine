import { bech32m } from '@scure/base'
import { bytesToHex } from '@noble/hashes/utils.js'

import { ProtocolError } from '../types/base'

/** SDK-free shape of decoded Spark payment terms. */
interface SparkPaymentTerms {
  sparkInvoiceFields?: {
    paymentType?: { type: string; amount?: unknown; tokenIdentifier?: string }
  }
}

/** The BTC payment path cannot settle or report token invoices. */
export function sparkInvoiceAmount(decoded: SparkPaymentTerms, callerAmount?: number): number | undefined {
  const fields = decoded.sparkInvoiceFields
  if (!fields) return undefined
  if (fields.paymentType?.type !== 'sats') {
    throw new ProtocolError('A BTC payment requires a sats invoice', 'SPARK', 'UNSUPPORTED_INVOICE')
  }
  const amount = fields.paymentType.amount
  if (amount === undefined) return undefined
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new ProtocolError('Spark invoice amount must be a positive safe integer', 'SPARK', 'BAD_AMOUNT')
  }
  if (callerAmount != null && callerAmount !== amount) {
    throw new ProtocolError('Spark invoice amount differs from the requested amount', 'SPARK', 'AMOUNT_MISMATCH')
  }
  return amount
}

/** Raw hex of a bech32m Spark token identifier (`btkn1…`), or null when it is not one. */
function tokenIdentifierHex(assetId: string): string | null {
  try {
    const { prefix, words } = bech32m.decode(assetId as `${string}1${string}`, 500)
    return prefix.startsWith('btkn') ? bytesToHex(bech32m.fromWords(words)) : null
  } catch {
    return null
  }
}

/**
 * spark-sdk pays the token and amount encoded in the invoice, not the caller's.
 * Refuse any invoice whose terms differ from what the caller approved.
 */
export function assertSparkTokenInvoiceTerms(
  decoded: SparkPaymentTerms,
  approved: { assetId: string; amount: number },
): void {
  const payment = decoded.sparkInvoiceFields?.paymentType
  if (payment?.type !== 'tokens') {
    throw new ProtocolError('A token payment requires a tokens invoice', 'SPARK', 'UNSUPPORTED_INVOICE')
  }
  const approvedToken = tokenIdentifierHex(approved.assetId)
  if (!approvedToken || payment.tokenIdentifier?.toLowerCase() !== approvedToken) {
    throw new ProtocolError('Spark invoice token differs from the requested token', 'SPARK', 'ASSET_MISMATCH')
  }
  if (!Number.isSafeInteger(approved.amount) || approved.amount <= 0) {
    throw new ProtocolError('Spark token amount must be a positive safe integer', 'SPARK', 'BAD_AMOUNT')
  }
  if (payment.amount !== undefined && payment.amount !== BigInt(approved.amount)) {
    throw new ProtocolError('Spark invoice amount differs from the requested amount', 'SPARK', 'AMOUNT_MISMATCH')
  }
}
