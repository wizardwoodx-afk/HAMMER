/** Display name. */
export const idleMasonryName: string = "Idle Masonry";
/** What this policy governs. */
export const idleMasonryPremise: string = "sets one cornerstone ritual so every campaign week opens with a decided priority";
/** Area this policy belongs to. */
export const idleMasonryArea: string = 'campaign';

/** Policy tuning; deterministic per module id. */
export const idleMasonryConstants = {
  strictness: 0.54,
  reviewCadenceDays: 26,
  budgetUnits: 13,
  escalateAfter: 2,
  confidence: 0.90,
} as const;

/** The operator checklist this policy ships with. */
export const idleMasonryChecklist: readonly string[] = [
  "Verify the milestone is finishable alone before it enters the plan.",
  "Price the undo before the work starts; a bet without an exit is a trap.",
  "Check the plinth: facts first, plan second, hope never.",
  "Close the week with one decision; a review that changes nothing was a meeting.",
];

/** One governed evaluation. */
export interface IdleMasonryRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface IdleMasonryVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class IdleMasonryPolicy {
  readonly id = 'idle-masonry';
  readonly name = "Idle Masonry";
  readonly premise = "sets one cornerstone ritual so every campaign week opens with a decided priority";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: IdleMasonryRequest, at: number): IdleMasonryVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * idleMasonryConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + idleMasonryConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + idleMasonryConstants.reviewCadenceDays * 86_400_000;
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

export function idleMasonryDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'idle-masonry',
    area: 'campaign',
    strictness: idleMasonryConstants.strictness,
    cadenceDays: idleMasonryConstants.reviewCadenceDays,
    checklist: idleMasonryChecklist.length,
    ready: idleMasonryConstants.strictness > 0 && idleMasonryChecklist.length > 0,
  };
}
