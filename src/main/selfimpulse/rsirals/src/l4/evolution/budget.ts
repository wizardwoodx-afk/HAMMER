/**
 * Evolution budgets: token, cost and iteration accounting for the L4 loop
 * (ReHarness arXiv:2610.12668 cost-controls). Chargeable by any stage;
 * exhaustion is a cooperative-cancel condition surfaced to the loop.
 */
import { CancelledError } from '../../core/errors/index.js';
import { EvolutionLoopError } from '../errors.js';

export interface BudgetSnapshot {
  tokensSpent: number;
  costCents: number;
  iterationsUsed: number;
}

export interface BudgetLimits {
  maxTotalTokens: number;
  maxCostCents: number;
  maxIterations: number;
}

export class EvolutionBudget {
  private tokensSpent = 0;
  private costCents = 0;
  private iterationsUsed = 0;
  private readonly limits: BudgetLimits;
  /** Called whenever a charge is applied (telemetry hook). */
  onCharge?: (snapshot: BudgetSnapshot) => void;

  constructor(limits: BudgetLimits) {
    if (limits.maxIterations < 1 || limits.maxTotalTokens < 1 || limits.maxCostCents <= 0) {
      throw new EvolutionLoopError('budget limits must be positive', limits as unknown as Record<string, unknown>);
    }
    this.limits = { ...limits };
  }

  /** True when at least one more iteration / token charge fits. */
  get exhausted(): boolean {
    return (
      this.iterationsUsed >= this.limits.maxIterations ||
      this.tokensSpent >= this.limits.maxTotalTokens ||
      this.costCents >= this.limits.maxCostCents
    );
  }

  /** Which constraint is (first) exhausted; null when budget remains. */
  get exhaustionReason(): 'iterations' | 'tokens' | 'cost' | null {
    if (this.iterationsUsed >= this.limits.maxIterations) return 'iterations';
    if (this.tokensSpent >= this.limits.maxTotalTokens) return 'tokens';
    if (this.costCents >= this.limits.maxCostCents) return 'cost';
    return null;
  }

  /** Whether a proposed charge fits within the remaining budget. */
  canAfford(charge: { tokens?: number; costCents?: number; iterations?: number }): boolean {
    return (
      this.tokensSpent + (charge.tokens ?? 0) <= this.limits.maxTotalTokens &&
      this.costCents + (charge.costCents ?? 0) <= this.limits.maxCostCents &&
      this.iterationsUsed + (charge.iterations ?? 0) <= this.limits.maxIterations
    );
  }

  /** Apply a charge; throws CancelledError when the budget is exhausted. */
  charge(charge: { tokens?: number; costCents?: number; iterations?: number }): BudgetSnapshot {
    if (!this.canAfford(charge)) {
      throw new CancelledError(`evolution budget exhausted (${this.exhaustionReason})`, {
        ...this.snapshot(),
        requested: charge,
      });
    }
    this.tokensSpent += charge.tokens ?? 0;
    this.costCents += charge.costCents ?? 0;
    this.iterationsUsed += charge.iterations ?? 0;
    const snap = this.snapshot();
    this.onCharge?.(snap);
    return snap;
  }

  /** Record an iteration without a token charge. */
  recordIteration(): BudgetSnapshot {
    return this.charge({ iterations: 1 });
  }

  snapshot(): BudgetSnapshot {
    return {
      tokensSpent: this.tokensSpent,
      costCents: Math.round(this.costCents * 1000) / 1000,
      iterationsUsed: this.iterationsUsed,
    };
  }

  /** Restore from a checkpoint (resumability). */
  restore(snapshot: BudgetSnapshot): void {
    this.tokensSpent = snapshot.tokensSpent;
    this.costCents = snapshot.costCents;
    this.iterationsUsed = snapshot.iterationsUsed;
  }

  get limitsView(): Readonly<BudgetLimits> {
    return this.limits;
  }

  /** Remaining headroom per constraint (for loop dashboards). */
  remaining(): { tokens: number; costCents: number; iterations: number } {
    return {
      tokens: Math.max(0, this.limits.maxTotalTokens - this.tokensSpent),
      costCents: Math.max(0, this.limits.maxCostCents - this.costCents),
      iterations: Math.max(0, this.limits.maxIterations - this.iterationsUsed),
    };
  }
}
