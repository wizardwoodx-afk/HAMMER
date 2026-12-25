/**
 * The default commerce check plan: the ordered ladder every checkout walks,
 * expressed as steps for the ordered checkout gate.
 *
 * Order is policy and is pinned by tests. Each row is independently
 * fail-closed - no row trusts an earlier row's verdict, every row re-derives
 * what it needs from the stores and the verified receipt prefix - and a row
 * that refuses ends the checkout: later rows never run.
 *
 *   1. merchant_allowlisted  host on the active allowlist
 *   2. payee_verified        pinned payee identity proven (or unpinned)
 *   3. currency_matched      intent currency equals the merchant's
 *   4. per_txn_limit         amount within the merchant's per-transaction cap
 *   5. category_limit        category rolling-window cap not exceeded
 *   6. merchant_daily_limit  merchant rolling-24h cap not exceeded
 *   7. velocity_limit        transaction-count caps for this host not exceeded
 *   8. spend_budget          the injected budget service admits the spend
 *   9. approval_required     at/above the merchant threshold -> hold for a human
 *  10. execute               clearance; the caller performs the purchase
 *
 * The gate never moves money. `execute` is authorization, not the effect.
 */
import type { CheckoutIntent } from './checkoutIntent'
import { DAY_MS, HOUR_MS, VELOCITY_1H_MAX, VELOCITY_24H_MAX, hostVelocity, normalizeCategory, computeSpendIn } from './spendLimits'
import { MerchantAllowlist, selectMerchantRule, type MerchantRule } from './merchantAllowlist'
import { CategoryCapStore } from './spendLimits'
import { normalizeCurrency } from './money'
import { canonicalJson, sha256Hex } from './receiptChain'
import { DENY_REASONS, HOLD_REASON } from './verdict'
import { TERMINAL_CHECKOUT_STEP, type GateStep, type GateStepOutcome } from './orderedCheckoutGate'
import type { CommerceApprovalPort, CommerceBudgetPort, CommerceClock } from './ports'

/** Default human-decision TTL for a commerce hold: one hour, then the garage. */
export const DEFAULT_COMMERCE_APPROVAL_TTL_MS = HOUR_MS

/** The default plan's step ids, in their pinned order. */
export const DEFAULT_COMMERCE_STEP_IDS = [
  'merchant_allowlisted',
  'payee_verified',
  'currency_matched',
  'per_txn_limit',
  'category_limit',
  'merchant_daily_limit',
  'velocity_limit',
  'spend_budget',
  'approval_required',
  TERMINAL_CHECKOUT_STEP
] as const

export interface CommerceCheckPlanOptions {
  readonly merchants: MerchantAllowlist
  readonly categoryCaps: CategoryCapStore
  readonly clock: CommerceClock
  /** Existing spend budget service; absent means positive amounts deny (fail closed). */
  readonly budget?: CommerceBudgetPort
  /** Existing human-decision inbox; absent means a needed hold denies (fail closed). */
  readonly approvals?: CommerceApprovalPort
  /** Hold TTL (default one hour). */
  readonly approvalTtlMs?: number
  /** Who the approval request says raised it. */
  readonly requestedBy?: string
}

const pass = (reason: string): GateStepOutcome => ({ outcome: 'pass', reason })

/**
 * The rule the intent resolves to right now, or undefined when the host has no
 * matching active rule. Every row re-derives through this same path.
 */
async function ruleFor(
  merchants: MerchantAllowlist,
  intent: CheckoutIntent
): Promise<MerchantRule | undefined> {
  const rules = await merchants.activeRulesForHost(intent.merchantHost)
  const selection = selectMerchantRule(rules, intent.payeeName)
  return selection !== undefined && 'rule' in selection ? selection.rule : undefined
}

const denyOutcome = (code: Extract<GateStepOutcome, { outcome: 'deny' }>['code'], reason: string): GateStepOutcome => ({
  outcome: 'deny',
  code,
  reason
})

/**
 * Build the default ordered plan over the injected services. The plan is a
 * pure value: every step is a closure over the options, so two gates with the
 * same options evaluate identically.
 */
export function createCommerceCheckPlan(opts: CommerceCheckPlanOptions): ReadonlyArray<GateStep> {
  const { merchants, categoryCaps } = opts
  const approvalTtlMs = opts.approvalTtlMs ?? DEFAULT_COMMERCE_APPROVAL_TTL_MS
  const requestedBy = opts.requestedBy ?? 'commerceGate'

  const ruleOrDeny = async (intent: CheckoutIntent): Promise<MerchantRule | GateStepOutcome> => {
    const rule = await ruleFor(merchants, intent)
    return rule ?? denyOutcome('merchant_not_allowed', DENY_REASONS.merchantNotAllowed)
  }

  return [
    {
      id: 'merchant_allowlisted',
      title: 'Merchant is on the active allowlist',
      check: async ({ intent }) => {
        const rules = await merchants.activeRulesForHost(intent.merchantHost)
        return rules.length === 0
          ? denyOutcome('merchant_not_allowed', DENY_REASONS.merchantNotAllowed)
          : pass('host-allowlisted')
      }
    },
    {
      id: 'payee_verified',
      title: 'Pinned payee identity is proven',
      check: async ({ intent }) => {
        const rules = await merchants.activeRulesForHost(intent.merchantHost)
        const selection = selectMerchantRule(rules, intent.payeeName)
        if (selection === undefined) {
          return denyOutcome('merchant_not_allowed', DENY_REASONS.merchantNotAllowed)
        }
        if ('payeeMismatch' in selection) {
          return denyOutcome('payee_mismatch', DENY_REASONS.payeeMismatch)
        }
        return pass(selection.rule.payeeNamePin === undefined ? 'payee-unpinned' : 'payee-pin-matched')
      }
    },
    {
      id: 'currency_matched',
      title: 'Currency equals the merchant rule currency',
      check: async ({ intent }) => {
        const rule = await ruleOrDeny(intent)
        if (!('host' in rule)) return rule
        return normalizeCurrency(intent.currency) === rule.currency
          ? pass('currency-matched')
          : denyOutcome('currency_mismatch', DENY_REASONS.currencyMismatch)
      }
    },
    {
      id: 'per_txn_limit',
      title: 'Amount is within the per-transaction cap',
      check: async ({ intent }) => {
        const rule = await ruleOrDeny(intent)
        if (!('host' in rule)) return rule
        return intent.amountMinor > rule.perTxnLimitMinor
          ? denyOutcome('amount_cap', DENY_REASONS.perTxn)
          : pass('within-per-txn')
      }
    },
    {
      id: 'category_limit',
      title: 'Category rolling-window cap is not exceeded',
      check: async ({ intent, nowMs, receipts }) => {
        if (intent.category === undefined) return pass('uncategorized')
        const cap = await categoryCaps.capFor(intent.category)
        if (cap === undefined) return pass('uncapped')
        const totals = computeSpendIn(receipts, nowMs - cap.windowMs, nowMs)
        const spent = totals.byCategory.get(normalizeCategory(intent.category)) ?? 0
        return spent + intent.amountMinor > cap.limitMinor
          ? denyOutcome('category_cap', DENY_REASONS.categoryCap)
          : pass('within-category-cap')
      }
    },
    {
      id: 'merchant_daily_limit',
      title: 'Merchant rolling-24h cap is not exceeded',
      check: async ({ intent, nowMs, receipts }) => {
        const rule = await ruleOrDeny(intent)
        if (!('host' in rule)) return rule
        const daily = computeSpendIn(receipts, nowMs - DAY_MS, nowMs)
        const spentToday = daily.byHost.get(rule.host) ?? 0
        return spentToday + intent.amountMinor > rule.dailyLimitMinor
          ? denyOutcome('amount_cap', DENY_REASONS.merchantDaily)
          : pass('within-merchant-daily')
      }
    },
    {
      id: 'velocity_limit',
      title: 'Host transaction-count caps are not exceeded',
      check: async ({ intent, nowMs, receipts }) => {
        const rule = await ruleOrDeny(intent)
        if (!('host' in rule)) return rule
        const velocity = hostVelocity(receipts, rule.host, nowMs)
        if (velocity.count1h + 1 > VELOCITY_1H_MAX) {
          return denyOutcome('velocity', DENY_REASONS.velocity1h)
        }
        if (velocity.count24h + 1 > VELOCITY_24H_MAX) {
          return denyOutcome('velocity', DENY_REASONS.velocity24h)
        }
        return pass('within-velocity')
      }
    },
    {
      id: 'spend_budget',
      title: 'Injected spend budget admits the amount',
      check: async ({ intent, nowMs }) => {
        // A free cart moves no money: the budget has nothing to refuse.
        if (intent.amountMinor === 0) return pass('zero-cost')
        if (opts.budget === undefined) {
          return denyOutcome('spend_budget_unavailable', DENY_REASONS.spendBudgetMissing)
        }
        const assessment = await opts.budget.assess({
          amountMinor: intent.amountMinor,
          currency: normalizeCurrency(intent.currency),
          merchantHost: intent.merchantHost,
          at: nowMs
        })
        if (assessment.state === 'paused') {
          return denyOutcome('amount_cap', assessment.reason ?? DENY_REASONS.spendBudget)
        }
        return pass(assessment.state === 'warning' ? 'budget-warning' : 'budget-ok')
      }
    },
    {
      id: 'approval_required',
      title: 'Amounts at/above the threshold wait for a human',
      check: async ({ intent, recheck }) => {
        const rule = await ruleOrDeny(intent)
        if (!('host' in rule)) return rule
        if (intent.amountMinor < rule.approvalThresholdMinor) return pass('below-threshold')
        if (recheck) {
          // Loop safety: the human approved ONE payload. A re-check that would
          // hold again is a deny, never a second approval.
          return denyOutcome('amount_cap', DENY_REASONS.approvalStillRequired)
        }
        if (opts.approvals === undefined) {
          return denyOutcome('approval_unavailable', DENY_REASONS.approvalMissing)
        }
        const ticket = await opts.approvals.request(
          {
            title: `Pay ${rule.host} ${intent.amountMinor}`,
            summary:
              `Checkout of ${intent.amountMinor} ${rule.currency} (minor units) at ${rule.host}` +
              `${intent.category === undefined ? '' : ` in category '${intent.category}'`}` +
              `, cart digest ${intent.cartDigest}.`,
            payloadHash: sha256Hex(canonicalJson(intent)),
            riskBand: 'critical',
            requestedBy,
            editable: [
              { path: 'amountMinor', label: 'Amount (minor units)', current: intent.amountMinor }
            ]
          },
          { ttlMs: approvalTtlMs }
        )
        if (typeof ticket.approvalId !== 'string' || ticket.approvalId.trim() === '') {
          return denyOutcome('approval_unavailable', DENY_REASONS.approvalMissing)
        }
        return {
          outcome: 'hold',
          approvalId: ticket.approvalId,
          expiresAt: ticket.expiresAt,
          reason: HOLD_REASON
        }
      }
    },
    {
      id: TERMINAL_CHECKOUT_STEP,
      title: 'Clearance to execute the purchase',
      // The gate authorizes; the caller performs the purchase after an allow.
      check: () => pass('checkout-cleared')
    }
  ]
}

/* ── Optional Policy Gateway clearance row ───────────────────────────────── */

/**
 * The structural slice of the product's Policy Gateway this step uses
 * (`PolicyGateway.evaluate` returns `{ verdict, reason, ... }`).
 */
export interface CommercePolicyCheckPort {
  evaluate(input: {
    tool: string
    args?: Record<string, unknown>
    agentId?: string
  }): { readonly verdict: 'allow' | 'deny' | 'require_approval'; readonly reason: string }
}

/**
 * Adapt the Policy Gateway into an extra ordered row. Insert it before
 * `execute` to require the gateway's clearance in addition to the ladder:
 *
 *   [...plan.slice(0, -1), policyClearanceStep(policyGateway), plan[plan.length - 1]!]
 *
 * A `require_approval` verdict is refused here (the ladder's own approval row
 * is the human gate; the policy row carries no approval id to hold on).
 */
export function policyClearanceStep(policy: CommercePolicyCheckPort, agentId?: string): GateStep {
  return {
    id: 'policy_cleared',
    title: 'Policy Gateway clears the checkout',
    check: async ({ intent }) => {
      const decision = policy.evaluate({
        tool: 'commerce_checkout',
        args: {
          merchantHost: intent.merchantHost,
          amountMinor: intent.amountMinor,
          currency: intent.currency,
          cartDigest: intent.cartDigest
        },
        ...(agentId !== undefined ? { agentId } : {})
      })
      if (decision.verdict === 'allow') return pass(`policy:${decision.reason}`)
      return denyOutcome(
        'policy_refused',
        decision.verdict === 'require_approval' ? DENY_REASONS.policyApprovalRequired : DENY_REASONS.policyDenied
      )
    }
  }
}
