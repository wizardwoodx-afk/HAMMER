/** Display name. */
export const midnightScaffoldName: string = "Midnight Scaffold";
/** What this policy governs. */
export const midnightScaffoldPremise: string = "beams one progress shape to stakeholders weekly so surprise never compounds";
/** Area this policy belongs to. */
export const midnightScaffoldArea: string = 'campaign';

/** Policy tuning; deterministic per module id. */
export const midnightScaffoldConstants = {
  strictness: 0.78,
  reviewCadenceDays: 36,
  budgetUnits: 3,
  escalateAfter: 6,
  confidence: 0.78,
} as const;

/** The operator checklist this policy ships with. */
export const midnightScaffoldChecklist: readonly string[] = [
  "Verify the milestone is finishable alone before it enters the plan.",
  "Price the undo before the work starts; a bet without an exit is a trap.",
  "Check the plinth: facts first, plan second, hope never.",
  "Close the week with one decision; a review that changes nothing was a meeting.",
];

/** One governed evaluation. */
export interface MidnightScaffoldRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface MidnightScaffoldVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class MidnightScaffoldPolicy {
  readonly id = 'midnight-scaffold';
  readonly name = "Midnight Scaffold";
  readonly premise = "beams one progress shape to stakeholders weekly so surprise never compounds";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: MidnightScaffoldRequest, at: number): MidnightScaffoldVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * midnightScaffoldConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + midnightScaffoldConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + midnightScaffoldConstants.reviewCadenceDays * 86_400_000;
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

export function midnightScaffoldDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'midnight-scaffold',
    area: 'campaign',
    strictness: midnightScaffoldConstants.strictness,
    cadenceDays: midnightScaffoldConstants.reviewCadenceDays,
    checklist: midnightScaffoldChecklist.length,
    ready: midnightScaffoldConstants.strictness > 0 && midnightScaffoldChecklist.length > 0,
  };
}
