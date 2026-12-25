/**
 * The commerce verdict vocabulary - the closed set of terminal answers the
 * ordered gate can produce for one checkout, and the exact reason strings
 * each check row maps to.
 *
 * A deny is a policy answer, not an error: the money may not move, the reason
 * says which row refused, and the receipt records it. The same `amount_cap`
 * code is shared by every cap that refuses (per-transaction, merchant-daily,
 * spend budget) with the reason disambiguating - a code names the class of
 * refusal, the reason names the row.
 */
import { CommerceGateError } from './errors'

/**
 * Deny codes. `amount_cap`, `category_cap`, `velocity`, `currency_mismatch`,
 * `payee_mismatch` and `merchant_not_allowed` are policy refusals;
 * `spend_budget_unavailable`, `approval_unavailable` and `policy_refused`
 * are fail-closed refusals of a missing or refusing infrastructure port (a
 * gate with no budget or no human inbox must never allow money through).
 */
export const COMMERCE_DENY_CODES = [
  'merchant_not_allowed',
  'payee_mismatch',
  'currency_mismatch',
  'amount_cap',
  'category_cap',
  'velocity',
  'spend_budget_unavailable',
  'approval_unavailable',
  'policy_refused'
] as const

export type CommerceDenyCode = (typeof COMMERCE_DENY_CODES)[number]

/** Terminal answer for one checkout. */
export type CommerceVerdict =
  | { readonly kind: 'allow'; readonly reason: string }
  | { readonly kind: 'hold-for-approval'; readonly approvalId: string; readonly reason: string }
  | { readonly kind: 'deny'; readonly code: CommerceDenyCode; readonly reason: string }

/** Exact reason strings per deny row (tests pin every entry). */
export const DENY_REASONS = {
  merchantNotAllowed: 'host-not-in-allowlist',
  payeeMismatch: 'payee-pin-mismatch',
  currencyMismatch: 'currency-not-matched',
  perTxn: 'per-txn',
  categoryCap: 'category-cap',
  merchantDaily: 'merchant-daily',
  velocity1h: 'velocity-1h',
  velocity24h: 'velocity-24h',
  spendBudget: 'spend-budget',
  spendBudgetMissing: 'spend-budget-port-missing',
  approvalMissing: 'approval-port-missing',
  approvalStillRequired: 'approval-still-required',
  rejectedByApprover: 'rejected-by-approver',
  policyDenied: 'policy-denied',
  policyApprovalRequired: 'policy-approval-required',
  stepError: 'step-error'
} as const

/** Reason carried by an allow (all required checks passed). */
export const ALLOW_REASON = 'within-limits'
/** Reason carried by a hold (the human inbox is deciding). */
export const HOLD_REASON = 'approval-required'
/** Reason carried by an allow resolved from a hold. */
export const APPROVAL_GRANTED_REASON = 'approval-granted'

const DENY_CODE_SET: ReadonlySet<string> = new Set(COMMERCE_DENY_CODES)

/** Structural guard for a verdict read back from a receipt. */
export function isCommerceVerdict(value: unknown): value is CommerceVerdict {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (typeof v.reason !== 'string' || v.reason.trim() === '') return false
  if (v.kind === 'allow') return true
  if (v.kind === 'hold-for-approval') {
    return typeof v.approvalId === 'string' && v.approvalId.trim() !== ''
  }
  if (v.kind === 'deny') {
    return typeof v.code === 'string' && DENY_CODE_SET.has(v.code)
  }
  return false
}

/** Assert a verdict is one of the three legal shapes (receipt input guard). */
export function assertCommerceVerdict(value: unknown): asserts value is CommerceVerdict {
  if (!isCommerceVerdict(value)) {
    throw new CommerceGateError('commerceGate.receipt_invalid', 'verdict is not a legal commerce verdict', {
      verdict: typeof value === 'object' && value !== null ? (value as Record<string, unknown>)['kind'] : typeof value
    })
  }
}
