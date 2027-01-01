/** Display name. */
export const frozenButtressName: string = "Frozen Buttress";
/** What this policy governs. */
export const frozenButtressPremise: string = "lays one plinth of verified facts before any planning stands on them";
/** Area this policy belongs to. */
export const frozenButtressArea: string = 'campaign';

/** Policy tuning; deterministic per module id. */
export const frozenButtressConstants = {
  strictness: 0.46,
  reviewCadenceDays: 30,
  budgetUnits: 5,
  escalateAfter: 5,
  confidence: 0.73,
} as const;

/** The operator checklist this policy ships with. */
export const frozenButtressChecklist: readonly string[] = [
  "Verify the milestone is finishable alone before it enters the plan.",
  "Price the undo before the work starts; a bet without an exit is a trap.",
  "Check the plinth: facts first, plan second, hope never.",
  "Close the week with one decision; a review that changes nothing was a meeting.",
];

/** One governed evaluation. */
export interface FrozenButtressRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface FrozenButtressVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class FrozenButtressPolicy {
  readonly id = 'frozen-buttress';
  readonly name = "Frozen Buttress";
  readonly premise = "lays one plinth of verified facts before any planning stands on them";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: FrozenButtressRequest, at: number): FrozenButtressVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * frozenButtressConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + frozenButtressConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + frozenButtressConstants.reviewCadenceDays * 86_400_000;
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

export function frozenButtressDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'frozen-buttress',
    area: 'campaign',
    strictness: frozenButtressConstants.strictness,
    cadenceDays: frozenButtressConstants.reviewCadenceDays,
    checklist: frozenButtressChecklist.length,
    ready: frozenButtressConstants.strictness > 0 && frozenButtressChecklist.length > 0,
  };
}
