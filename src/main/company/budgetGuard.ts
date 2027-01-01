/**
 * Per-agent and per-project token & cost budget guard for SelfImpulse.
 *
 * Enforces soft warning thresholds and hard caps before agent turns execute.
 */

export interface BudgetPolicy {
  id: string
  maxTokens: number
  warnAtPercent?: number
}

export interface BudgetCheckResult {
  allowed: boolean
  usedTokens: number
  maxTokens: number
  warning: boolean
  reason?: string
}

export class BudgetGuard {
  private readonly policies = new Map<string, BudgetPolicy>()
  private readonly usage = new Map<string, number>()

  setPolicy(policy: BudgetPolicy): void {
    this.policies.set(policy.id, policy)
  }

  recordUsage(id: string, tokens: number): void {
    const prev = this.usage.get(id) ?? 0
    this.usage.set(id, prev + Math.max(0, tokens))
  }

  check(id: string, projectedTokens = 0): BudgetCheckResult {
    const policy = this.policies.get(id)
    const usedTokens = this.usage.get(id) ?? 0
    if (!policy) {
      return { allowed: true, usedTokens, maxTokens: Infinity, warning: false }
    }
    const nextTotal = usedTokens + Math.max(0, projectedTokens)
    const warnThreshold = (policy.warnAtPercent ?? 80) / 100
    const warning = nextTotal >= policy.maxTokens * warnThreshold
    if (nextTotal > policy.maxTokens) {
      return {
        allowed: false,
        usedTokens,
        maxTokens: policy.maxTokens,
        warning: true,
        reason: `Budget exceeded for ${id}: ${nextTotal} > ${policy.maxTokens}`
      }
    }
    return { allowed: true, usedTokens, maxTokens: policy.maxTokens, warning }
  }
}

export const budgetGuard = new BudgetGuard()
