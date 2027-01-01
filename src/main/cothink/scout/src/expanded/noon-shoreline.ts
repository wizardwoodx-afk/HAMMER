/** Display name. */
export const noonShorelineName: string = "Noon Shoreline";
/** What this policy governs. */
export const noonShorelinePremise: string = "reads one current class so trending sources are weighed against durable ones";
/** Area this policy belongs to. */
export const noonShorelineArea: string = 'scout';

/** Policy tuning; deterministic per module id. */
export const noonShorelineConstants = {
  strictness: 0.87,
  reviewCadenceDays: 58,
  budgetUnits: 13,
  escalateAfter: 2,
  confidence: 0.83,
} as const;

/** The operator checklist this policy ships with. */
export const noonShorelineChecklist: readonly string[] = [
  "Write the stop rule before the first query runs.",
  "Cap the breadth pass at two rounds; depth earns its turn.",
  "Verify the load-bearing claims; commentary alone never carries them.",
  "Record the gaps; what you could not read is part of what you know.",
];

/** One governed evaluation. */
export interface NoonShorelineRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface NoonShorelineVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class NoonShorelinePolicy {
  readonly id = 'noon-shoreline';
  readonly name = "Noon Shoreline";
  readonly premise = "reads one current class so trending sources are weighed against durable ones";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: NoonShorelineRequest, at: number): NoonShorelineVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * noonShorelineConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + noonShorelineConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + noonShorelineConstants.reviewCadenceDays * 86_400_000;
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

export function noonShorelineDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'noon-shoreline',
    area: 'scout',
    strictness: noonShorelineConstants.strictness,
    cadenceDays: noonShorelineConstants.reviewCadenceDays,
    checklist: noonShorelineChecklist.length,
    ready: noonShorelineConstants.strictness > 0 && noonShorelineChecklist.length > 0,
  };
}
