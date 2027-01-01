/** Display name. */
export const hardBlueprintName: string = "Hard Blueprint";
/** What this policy governs. */
export const hardBlueprintPremise: string = "carries one lintel rule: nothing loads onto the plan that the plinth cannot hold";
/** Area this policy belongs to. */
export const hardBlueprintArea: string = 'campaign';

/** Policy tuning; deterministic per module id. */
export const hardBlueprintConstants = {
  strictness: 0.26,
  reviewCadenceDays: 35,
  budgetUnits: 19,
  escalateAfter: 5,
  confidence: 0.57,
} as const;

/** The operator checklist this policy ships with. */
export const hardBlueprintChecklist: readonly string[] = [
  "Verify the milestone is finishable alone before it enters the plan.",
  "Price the undo before the work starts; a bet without an exit is a trap.",
  "Check the plinth: facts first, plan second, hope never.",
  "Close the week with one decision; a review that changes nothing was a meeting.",
];

/** One governed evaluation. */
export interface HardBlueprintRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface HardBlueprintVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class HardBlueprintPolicy {
  readonly id = 'hard-blueprint';
  readonly name = "Hard Blueprint";
  readonly premise = "carries one lintel rule: nothing loads onto the plan that the plinth cannot hold";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: HardBlueprintRequest, at: number): HardBlueprintVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * hardBlueprintConstants.strictness) * 100) / 100;
    const denyLine = 0.85;
    const reviewLine = 0.5;
    const allowed = score < denyLine;
    const requireReview = score >= reviewLine;
    if (!allowed) this.denied++;
    if (requireReview && allowed) this.reviews++;
    const reason = !allowed
      ? this.name + ' refuses: load ' + normalized.toFixed(2) + ' clears the deny line for this policy.'
      : requireReview
        ? this.name + ' allows with review: load ' + normalized.toFixed(2) + ' sits in the review band.'
        : this.name + ' allows: load ' + normalized.toFixed(2) + ' is inside routine range.';
    this.log.push(request.id + ':' + (allowed ? 'ok' : 'deny'));
    if (this.log.length > 50) this.log.shift();
    return { policyId: this.id, allowed, requireReview, score, reason, at };
  }

  /** Whether the periodic review is due. */
  reviewDue(at: number): boolean {
    if (this.nextReviewAt === 0) {
      this.nextReviewAt = at + hardBlueprintConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + hardBlueprintConstants.reviewCadenceDays * 86_400_000;
  }

  /** Lifetime counters. */
  stats(): { decisions: number; reviews: number; denied: number; denyRate: number } {
    return {
      decisions: this.decisions,
      reviews: this.reviews,
      denied: this.denied,
      denyRate: this.decisions === 0 ? 0 : Math.round((this.denied / this.decisions) * 1000) / 1000,
    };
  }

  /** Recent decision log (bounded). */
  recent(): readonly string[] {
    return [...this.log];
  }

  describe(): string {
    return this.name + ': ' + this.premise;
  }
}

export function hardBlueprintDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'hard-blueprint',
    area: 'campaign',
    strictness: hardBlueprintConstants.strictness,
    cadenceDays: hardBlueprintConstants.reviewCadenceDays,
    checklist: hardBlueprintChecklist.length,
    ready: hardBlueprintConstants.strictness > 0 && hardBlueprintChecklist.length > 0,
  };
}
