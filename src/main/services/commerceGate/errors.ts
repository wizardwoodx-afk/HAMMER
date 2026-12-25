/**
 * Typed refusals for the commerce gate.
 *
 * Every failure this service can produce is one closed code: callers branch
 * on `code`, never on message text. The codes fall into four families:
 *
 *  - input   : a caller handed us something malformed (intent, merchant cmd,
 *              cap, budget key, idempotency key, hold record, step plan).
 *  - ledger  : the receipt ledger could not be read/written, or it is
 *              quarantined (a chain break means the money memory is suspect -
 *              no new receipt may extend it).
 *  - approval: the hold lifecycle (`approval_unknown`, `approval_pending`,
 *              `approval_expired`, `approval_resolved`, `intent_mismatch`,
 *              `edit_unchanged`).
 *  - order   : the ordered gate's refusals (`step_unknown`,
 *              `step_out_of_order`, `step_already_executed`, `step_skipped`,
 *              `run_unknown`, `run_terminated`).
 *
 * A refusal is never a verdict: verdicts are data on a receipt, refusals are
 * thrown because the caller broke a contract.
 */
export const COMMERCE_GATE_ERROR_CODES = [
  'commerceGate.intent_invalid',
  'commerceGate.host_invalid',
  'commerceGate.currency_unsupported',
  'commerceGate.minor_units',
  'commerceGate.merchant_invalid',
  'commerceGate.merchant_duplicate',
  'commerceGate.merchant_unknown',
  'commerceGate.categories_invalid',
  'commerceGate.threshold_above_limit',
  'commerceGate.cap_invalid',
  'commerceGate.category_invalid',
  'commerceGate.window_out_of_bounds',
  'commerceGate.limit_invalid',
  'commerceGate.ledger_read_failed',
  'commerceGate.ledger_append_failed',
  'commerceGate.ledger_quarantined',
  'commerceGate.receipt_invalid',
  'commerceGate.idempotency_key_invalid',
  'commerceGate.hold_persist_failed',
  'commerceGate.hold_invalid',
  'commerceGate.approval_unknown',
  'commerceGate.approval_pending',
  'commerceGate.approval_expired',
  'commerceGate.approval_resolved',
  'commerceGate.intent_mismatch',
  'commerceGate.edit_unchanged',
  'commerceGate.run_unknown',
  'commerceGate.run_terminated',
  'commerceGate.step_unknown',
  'commerceGate.step_out_of_order',
  'commerceGate.step_already_executed',
  'commerceGate.step_skipped',
  'commerceGate.plan_invalid'
] as const

export type CommerceGateErrorCode = (typeof COMMERCE_GATE_ERROR_CODES)[number]

const ERROR_CODE_SET: ReadonlySet<string> = new Set(COMMERCE_GATE_ERROR_CODES)

/** True when `code` is one of the closed catalog entries. */
export function isCommerceGateErrorCode(code: unknown): code is CommerceGateErrorCode {
  return typeof code === 'string' && ERROR_CODE_SET.has(code)
}

/**
 * The one error class of this service. `details` is diagnostic metadata
 * (ids, field names, counts, the attempted vs expected step) - never money
 * secrets or raw credential material, and it is frozen so a handler cannot
 * mutate the refusal after it was thrown.
 */
export class CommerceGateError extends Error {
  override readonly name: string = 'CommerceGateError'
  readonly code: CommerceGateErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(
    code: CommerceGateErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {}
  ) {
    super(message)
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}

export function isCommerceGateError(value: unknown): value is CommerceGateError {
  return value instanceof CommerceGateError
}
