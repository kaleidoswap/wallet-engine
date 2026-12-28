import { isBtcAssetId } from './asset-id'
import { normalizeAssetTerms, type AssetTermsInput } from '../policy'
import { ProtocolError, type DecodedInvoice, type PaymentRequest } from '../types/base'

function mismatch(message: string): ProtocolError {
  return new ProtocolError(message, 'RGB_LN', 'ASSET_MISMATCH')
}

/** A positive whole amount in base units; anything else would lose or change value on the wire. */
export function requireBaseUnits(value: unknown, field: string): number {
  const amount = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new ProtocolError(`${field} must be a positive safe integer`, 'RGB_LN', 'BAD_AMOUNT')
  }
  return amount
}

/**
 * The node body fields for the asset terms a caller attached to an invoice
 * payment. The node pays the terms an invoice encodes over the ones it is
 * passed, so a contradiction between the two is refused here.
 */
export async function resolveInvoiceAssetTerms(
  request: PaymentRequest,
  decode: () => Promise<DecodedInvoice>,
): Promise<{ asset_id?: string; asset_amount?: number }> {
  let caller: ReturnType<typeof normalizeAssetTerms>
  try {
    caller = normalizeAssetTerms(request as PaymentRequest & AssetTermsInput)
  } catch (error) {
    throw mismatch(error instanceof Error ? error.message : String(error))
  }
  // Normalisation drops a named BTC, which still rules out an asset invoice.
  const { assetId, asset_id } = request as PaymentRequest & AssetTermsInput
  if ([assetId, asset_id].some((id) => id != null && isBtcAssetId(String(id).trim()))) {
    const decoded = await decode()
    const encoded = normalizeAssetTerms({ assetId: decoded.asset_id, assetAmount: decoded.asset_amount })
    if (encoded.assetId != null || encoded.assetAmount != null) {
      throw mismatch('The invoice asks for another asset')
    }
    return {}
  }
  if (caller.assetId == null && caller.assetAmount == null) return {}
  const amount =
    caller.assetAmount == null ? undefined : requireBaseUnits(caller.assetAmount, 'assetAmount')

  const decoded = await decode()
  const encoded = normalizeAssetTerms({ assetId: decoded.asset_id, assetAmount: decoded.asset_amount })
  if (caller.assetId == null && encoded.assetId == null) {
    throw mismatch('assetAmount was given without an asset')
  }
  if (caller.assetId != null && encoded.assetId != null && caller.assetId !== encoded.assetId) {
    throw mismatch('The invoice asks for another asset')
  }
  if (amount != null && encoded.assetAmount != null && String(amount) !== encoded.assetAmount) {
    throw mismatch('The invoice asks for another asset amount')
  }
  return {
    ...(caller.assetId == null ? {} : { asset_id: caller.assetId }),
    ...(amount == null ? {} : { asset_amount: amount }),
  }
}
