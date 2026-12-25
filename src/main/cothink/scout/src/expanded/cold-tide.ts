/** Display name. */
export const coldTideName: string = "Cold Tide";
/** What this policy governs. */
export const coldTidePremise: string = "tides one refresh class so re-verification follows the topic’s rhythm";
/** Area this policy belongs to. */
export const coldTideArea: string = 'scout';

/** Policy tuning; deterministic per module id. */
export const coldTideConstants = {
  strictness: 0.74,
  reviewCadenceDays: 23,
  budgetUnits: 8,
  escalateAfter: 4,
  confidence: 0.66,
} as const;

/** The operator checklist this policy ships with. */
export const coldTideChecklist: readonly string[] = [
  "Write the stop rule before the first query runs.",
  "Cap the breadth pass at two rounds; depth earns its turn.",
  "Verify the load-bearing claims; commentary alone never carries them.",
  "Record the gaps; what you could not read is part of what you know.",
];

/** One governed evaluation. */
export interface ColdTideRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface ColdTideVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class ColdTidePolicy {
  readonly id = 'cold-tide';
  readonly name = "Cold Tide";
  readonly premise = "tides one refresh class so re-verification follows the topic’s rhythm";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: ColdTideRequest, at: number): ColdTideVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * coldTideConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + coldTideConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + coldTideConstants.reviewCadenceDays * 86_400_000;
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

export function coldTideDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'cold-tide',
    area: 'scout',
    strictness: coldTideConstants.strictness,
    cadenceDays: coldTideConstants.reviewCadenceDays,
    checklist: coldTideChecklist.length,
    ready: coldTideConstants.strictness > 0 && coldTideChecklist.length > 0,
  };
}
