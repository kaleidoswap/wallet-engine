/**
 * The Lightning fee budget a Spark send may spend on top of the invoice
 * principal. Spark's SDK selects leaves for `principal + fee`, so the budget
 * is money the wallet can lose and the spend policy must authorise it with
 * the principal (security review 2026-10-28, finding 17). Both Spark adapters
 * and `ProtocolManager` resolve it here so they cannot disagree.
 */

import { ProtocolError } from '../types/base'
import { SPARK_LIGHTNING_FEE_BUDGET } from '../capabilities/index'

/** Fee ceiling applied when a caller gives none. */
export const DEFAULT_SPARK_MAX_FEE_SATS = SPARK_LIGHTNING_FEE_BUDGET.defaultMaxFeeSats

/**
 * Hard ceiling for an on-chain withdrawal fee: the protocol never
 * authorises more than 10% of the withdrawal amount plus 5000 sats
 * for the L1 broadcast component, regardless of what the gateway quotes.
 * A compromised or unit-confused source must not flow into an
 * authorised withdrawal.
 */
export function sparkOnchainFeeCap(amountSats: number): number {
  return Math.ceil(amountSats * 0.1) + 5000
}

/** Validate both medium-speed quote components before summing in sats. */
export function sparkWithdrawalFeeSats(amountSats: number, broadcast: unknown, user: unknown): number {
  if (!Number.isSafeInteger(amountSats) || amountSats <= 0 ||
      typeof broadcast !== 'number' || !Number.isSafeInteger(broadcast) || broadcast < 0 ||
      typeof user !== 'number' || !Number.isSafeInteger(user) || user < 0 ||
      broadcast > Number.MAX_SAFE_INTEGER - user) {
    throw new ProtocolError('Invalid on-chain withdrawal amount or fee', 'SPARK', 'INVALID_AMOUNT')
  }
  const total = broadcast + user
  if (total > sparkOnchainFeeCap(amountSats)) {
    throw new ProtocolError('On-chain withdrawal fee exceeds the cap', 'SPARK', 'FEE_TOO_HIGH')
  }
  return total
}

/** Hold a withdrawal fee to the caller's own limit, when there is one. */
export function assertWithinCallerFee(feeSats: number, request: SparkFeeBudgetRequest): void {
  if (request.maxFeeSats == null && request.maxFee == null) return
  const limit = resolveSparkMaxFeeSats(request)
  if (!(feeSats <= limit)) {
    throw new ProtocolError(
      `On-chain withdrawal fee ${feeSats} sats exceeds the limit of ${limit} sats`,
      'SPARK',
      'FEE_TOO_HIGH',
    )
  }
}

/** `PaymentRequest.maxFeeSats`, plus the legacy `maxFee` alias some hosts still send. */
export interface SparkFeeBudgetRequest {
  maxFeeSats?: unknown
  maxFee?: unknown
}

/**
 * Effective maximum fee for a Spark Lightning send: `maxFeeSats` (the
 * documented field), else the legacy `maxFee` alias, else the default budget.
 * A budget that is not a non-negative safe integer is refused rather than
 * coerced: an unparseable ceiling must never become "no ceiling".
 */
export function resolveSparkMaxFeeSats(request: SparkFeeBudgetRequest): number {
  const raw = request.maxFeeSats ?? request.maxFee
  if (raw == null) return DEFAULT_SPARK_MAX_FEE_SATS
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    throw new ProtocolError(
      `Invalid maxFeeSats: ${String(raw)} (must be a non-negative integer of sats)`,
      'SPARK',
      'INVALID_AMOUNT',
    )
  }
  return raw
}
