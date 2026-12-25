/** Display name. */
export const frozenCurrentName: string = "Frozen Current";
/** What this policy governs. */
export const frozenCurrentPremise: string = "charts one topic region so future research starts from the map, not zero";
/** Area this policy belongs to. */
export const frozenCurrentArea: string = 'scout';

/** Policy tuning; deterministic per module id. */
export const frozenCurrentConstants = {
  strictness: 0.30,
  reviewCadenceDays: 47,
  budgetUnits: 10,
  escalateAfter: 3,
  confidence: 0.86,
} as const;

/** The operator checklist this policy ships with. */
export const frozenCurrentChecklist: readonly string[] = [
  "Write the stop rule before the first query runs.",
  "Cap the breadth pass at two rounds; depth earns its turn.",
  "Verify the load-bearing claims; commentary alone never carries them.",
  "Record the gaps; what you could not read is part of what you know.",
];

/** One governed evaluation. */
export interface FrozenCurrentRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface FrozenCurrentVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class FrozenCurrentPolicy {
  readonly id = 'frozen-current';
  readonly name = "Frozen Current";
  readonly premise = "charts one topic region so future research starts from the map, not zero";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: FrozenCurrentRequest, at: number): FrozenCurrentVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * frozenCurrentConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + frozenCurrentConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + frozenCurrentConstants.reviewCadenceDays * 86_400_000;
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

export function frozenCurrentDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'frozen-current',
    area: 'scout',
    strictness: frozenCurrentConstants.strictness,
    cadenceDays: frozenCurrentConstants.reviewCadenceDays,
    checklist: frozenCurrentChecklist.length,
    ready: frozenCurrentConstants.strictness > 0 && frozenCurrentChecklist.length > 0,
  };
}
