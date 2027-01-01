/**
 * Token accounting + rollout budgets for the RolloutEngine.
 * SAGE (arXiv:2512.17102): rollout campaigns must respect explicit
 * trajectory/token/wall-clock budgets; overspend aborts with salvage.
 */
import { RolloutBudgetExceededError } from '../errors.js';
import type { RolloutBudget, TokenAccounting, RolloutTrajectory } from '../types.js';

/** Mutable accumulator shared across a rollout campaign. */
export class TokenAccountant {
  private _promptTokens = 0;
  private _completionTokens = 0;
  private readonly budget?: RolloutBudget;
  private _abortedReason: string | undefined;

  constructor(budget?: RolloutBudget) {
    this.budget = budget;
  }

  get promptTokens(): number {
    return this._promptTokens;
  }

  get completionTokens(): number {
    return this._completionTokens;
  }

  get totalTokens(): number {
    return this._promptTokens + this._completionTokens;
  }

  get abortReason(): string | undefined {
    return this._abortedReason;
  }

  get aborted(): boolean {
    return this._abortedReason !== undefined;
  }

  record(promptTokens: number, completionTokens: number): void {
    this._promptTokens += Math.max(0, Math.floor(promptTokens));
    this._completionTokens += Math.max(0, Math.floor(completionTokens));
    this.checkBudget();
  }

  recordTrajectory(t: RolloutTrajectory): void {
    this.record(t.promptTokens, t.completionTokens);
  }

  /**
   * Throws when a hard budget is crossed. The engine catches this, marks the
   * campaign aborted and salvages in-flight trajectories.
   */
  checkBudget(): void {
    if (!this.budget || this._abortedReason) return;
    if (this.totalTokens > this.budget.maxTokens) {
      this._abortedReason = `token budget exceeded: ${this.totalTokens} > ${this.budget.maxTokens}`;
      throw new RolloutBudgetExceededError(this._abortedReason, {
        totalTokens: this.totalTokens,
        maxTokens: this.budget.maxTokens,
      });
    }
  }

  /** Non-throwing probe used before starting a new trajectory. */
  wouldExceedTokenBudget(estimateTokens: number): boolean {
    if (!this.budget) return false;
    return this.totalTokens + estimateTokens > this.budget.maxTokens;
  }

  /**
   * Latches a campaign abort with a reason (e.g. a trajectory that can never
   * fit the remaining budget). Optionally charges an estimated token cost so
   * budget telemetry reflects the drop.
   */
  abort(reason: string, estimatedTokens = 0): void {
    if (estimatedTokens > 0) {
      this._promptTokens += Math.max(0, Math.floor(estimatedTokens));
    }
    if (!this._abortedReason) this._abortedReason = reason;
  }

  snapshot(): TokenAccounting {
    const remaining =
      this.budget !== undefined ? this.budget.maxTokens - this.totalTokens : undefined;
    return {
      promptTokens: this._promptTokens,
      completionTokens: this._completionTokens,
      totalTokens: this.totalTokens,
      budgetRemaining: remaining,
    };
  }
}

/** Cooperative wall-clock budget for a whole campaign. */
export class WallClockBudget {
  private readonly deadline: number | undefined;

  constructor(maxWallClockMs?: number) {
    this.deadline = maxWallClockMs === undefined ? undefined : Date.now() + maxWallClockMs;
  }

  get expired(): boolean {
    return this.deadline !== undefined && Date.now() > this.deadline;
  }

  get remainingMs(): number | undefined {
    return this.deadline === undefined ? undefined : Math.max(0, this.deadline - Date.now());
  }
}

export function emptyAccounting(): TokenAccounting {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export function estimateTrajectoryTokens(
  turns: readonly { tokenCount: number }[],
): number {
  return turns.reduce((acc, t) => acc + t.tokenCount, 0);
}
