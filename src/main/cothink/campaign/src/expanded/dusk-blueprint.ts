/** Display name. */
export const duskBlueprintName: string = "Dusk Blueprint";
/** What this policy governs. */
export const duskBlueprintPremise: string = "pairs one arch pattern with its undo so every span can come back down";
/** Area this policy belongs to. */
export const duskBlueprintArea: string = 'campaign';

/** Policy tuning; deterministic per module id. */
export const duskBlueprintConstants = {
  strictness: 0.26,
  reviewCadenceDays: 28,
  budgetUnits: 5,
  escalateAfter: 4,
  confidence: 0.58,
} as const;

/** The operator checklist this policy ships with. */
export const duskBlueprintChecklist: readonly string[] = [
  "Verify the milestone is finishable alone before it enters the plan.",
  "Price the undo before the work starts; a bet without an exit is a trap.",
  "Check the plinth: facts first, plan second, hope never.",
  "Close the week with one decision; a review that changes nothing was a meeting.",
];

/** One governed evaluation. */
export interface DuskBlueprintRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface DuskBlueprintVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class DuskBlueprintPolicy {
  readonly id = 'dusk-blueprint';
  readonly name = "Dusk Blueprint";
  readonly premise = "pairs one arch pattern with its undo so every span can come back down";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: DuskBlueprintRequest, at: number): DuskBlueprintVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * duskBlueprintConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + duskBlueprintConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + duskBlueprintConstants.reviewCadenceDays * 86_400_000;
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

export function duskBlueprintDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'dusk-blueprint',
    area: 'campaign',
    strictness: duskBlueprintConstants.strictness,
    cadenceDays: duskBlueprintConstants.reviewCadenceDays,
    checklist: duskBlueprintChecklist.length,
    ready: duskBlueprintConstants.strictness > 0 && duskBlueprintChecklist.length > 0,
  };
}
