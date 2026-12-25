// Curation budget planner: splits a global token budget across SFT / DPO /
// guidance outputs with constraints, and validates selection feasibility.

export interface BudgetPlan {
  readonly total: number;
  readonly sft: number;
  readonly dpo: number;
  readonly guidance: number;
  readonly reserve: number; // headroom for re-evaluation
}

export interface BudgetPlannerOptions {
  readonly totalTokens: number;
  readonly reserveRatio?: number; // default 0.15
  readonly sftRatio?: number; // default 0.5 of non-reserved
  readonly dpoRatio?: number; // default 0.3
  /** guidance gets the remainder of non-reserved. */
  readonly minSft?: number;
  readonly minDpo?: number;
}

export class BudgetPlanner {
  private readonly options: Required<BudgetPlannerOptions>;

  constructor(options: BudgetPlannerOptions) {
    if (options.totalTokens <= 0) throw new RangeError('totalTokens must be positive');
    this.options = {
      totalTokens: options.totalTokens,
      reserveRatio: options.reserveRatio ?? 0.15,
      sftRatio: options.sftRatio ?? 0.5,
      dpoRatio: options.dpoRatio ?? 0.3,
      minSft: options.minSft ?? 0,
      minDpo: options.minDpo ?? 0,
    };
  }

  plan(): BudgetPlan {
    const reserve = Math.floor(this.options.totalTokens * this.options.reserveRatio);
    const allocatable = this.options.totalTokens - reserve;
    let sft = Math.floor(allocatable * this.options.sftRatio);
    let dpo = Math.floor(allocatable * this.options.dpoRatio);
    let guidance = allocatable - sft - dpo;
    if (guidance < 0) {
      // Ratios over-committed: shrink proportionally.
      const scale = allocatable / (sft + dpo);
      sft = Math.floor(sft * scale);
      dpo = Math.floor(dpo * scale);
      guidance = allocatable - sft - dpo;
    }
    // Floors: move tokens from guidance first, then from the larger pool.
    if (sft < this.options.minSft) {
      const deficit = this.options.minSft - sft;
      const move = Math.min(deficit, Math.max(0, guidance));
      sft += move;
      guidance -= move;
    }
    if (dpo < this.options.minDpo) {
      const deficit = this.options.minDpo - dpo;
      const move = Math.min(deficit, Math.max(0, guidance - this.options.minDpo));
      dpo += move;
      guidance -= move;
    }
    return { total: this.options.totalTokens, sft, dpo, guidance, reserve };
  }

  /** Validate that a candidate selection fits its slice. */
  feasible(plan: BudgetPlan, costs: { readonly sft: number; readonly dpo: number; readonly guidance: number }): { feasible: boolean; overruns: readonly string[] } {
    const overruns: string[] = [];
    if (costs.sft > plan.sft) overruns.push(`sft:${costs.sft}>${plan.sft}`);
    if (costs.dpo > plan.dpo) overruns.push(`dpo:${costs.dpo}>${plan.dpo}`);
    if (costs.guidance > plan.guidance) overruns.push(`guidance:${costs.guidance}>${plan.guidance}`);
    if (costs.sft + costs.dpo + costs.guidance > plan.total - plan.reserve) {
      overruns.push(`total:${costs.sft + costs.dpo + costs.guidance}>${plan.total - plan.reserve}`);
    }
    return { feasible: overruns.length === 0, overruns };
  }

  /** Suggest how many items fit a slice given a mean per-item cost. */
  itemsThatFit(sliceTokens: number, meanItemTokens: number): number {
    return meanItemTokens <= 0 ? 0 : Math.max(0, Math.floor(sliceTokens / meanItemTokens));
  }
}
