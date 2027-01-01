/**
 * Budget types: token/cost accounting shared by L2 rollouts, L3 distillation
 * and the CLI. Budgets are the primary cancellation source besides the user.
 */
import { z } from 'zod';

/** Declared budget for a run or job. */
export const BudgetSchema = z.object({
  /** Max input tokens. */
  maxInputTokens: z.number().int().nonnegative().default(1_000_000),
  /** Max output tokens. */
  maxOutputTokens: z.number().int().nonnegative().default(1_000_000),
  /** Max wall-clock duration in ms. */
  maxDurationMs: z.number().int().nonnegative().default(3_600_000),
  /** Max USD cost estimate (0 = unbounded). */
  maxCostUsd: z.number().nonnegative().default(0),
}).prefault({});
export type Budget = z.infer<typeof BudgetSchema>;

/** Running ledger against a budget. */
export class BudgetLedger {
  private readonly budget: Required<Budget>;
  private inputTokens = 0;
  private outputTokens = 0;
  private startedAt: number;
  private costUsd = 0;
  private readonly listeners: Array<(reason: string) => void> = [];
  private exhaustedReason: string | null = null;

  constructor(budget: Budget, now: number) {
    this.budget = {
      maxInputTokens: budget.maxInputTokens,
      maxOutputTokens: budget.maxOutputTokens,
      maxDurationMs: budget.maxDurationMs,
      maxCostUsd: budget.maxCostUsd,
    };
    this.startedAt = now;
  }

  /** Register a callback fired once when the budget is exhausted. */
  onExhausted(fn: (reason: string) => void): void {
    if (this.exhaustedReason) fn(this.exhaustedReason);
    else this.listeners.push(fn);
  }

  /** Record token usage; returns whether the budget remains available. */
  recordUsage(inputTokens: number, outputTokens: number, costUsd = 0, now: number): boolean {
    this.inputTokens += inputTokens;
    this.outputTokens += outputTokens;
    this.costUsd += costUsd;
    return !this.checkExhausted(now);
  }

  /** Re-check time-based exhaustion (call from timers). */
  checkExhausted(now: number): boolean {
    if (this.exhaustedReason) return true;
    let reason: string | null = null;
    if (this.inputTokens >= this.budget.maxInputTokens) reason = 'input-token-budget';
    else if (this.outputTokens >= this.budget.maxOutputTokens) reason = 'output-token-budget';
    else if (this.budget.maxCostUsd > 0 && this.costUsd >= this.budget.maxCostUsd) reason = 'cost-budget';
    else if (now - this.startedAt >= this.budget.maxDurationMs) reason = 'duration-budget';
    if (reason) {
      this.exhaustedReason = reason;
      for (const fn of this.listeners.splice(0)) fn(reason);
      return true;
    }
    return false;
  }

  get exhausted(): boolean {
    return this.exhaustedReason !== null;
  }

  /** The exhaustion reason, or null while budget remains. */
  get reason(): string | null {
    return this.exhaustedReason;
  }

  /** Remaining input tokens (0 when exhausted). */
  remainingInputTokens(): number {
    return Math.max(0, this.budget.maxInputTokens - this.inputTokens);
  }

  /** Snapshot for telemetry. */
  snapshot(now: number): Required<Budget> & { spentInputTokens: number; spentOutputTokens: number; spentCostUsd: number; elapsedMs: number; exhausted: boolean; reason: string | null } {
    return {
      ...this.budget,
      spentInputTokens: this.inputTokens,
      spentOutputTokens: this.outputTokens,
      spentCostUsd: this.costUsd,
      elapsedMs: now - this.startedAt,
      exhausted: this.exhausted,
      reason: this.exhaustedReason,
    };
  }
}
