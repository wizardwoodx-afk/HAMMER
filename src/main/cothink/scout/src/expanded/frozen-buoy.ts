/** Display name. */
export const frozenBuoyName: string = "Frozen Buoy";
/** What this policy governs. */
export const frozenBuoyPremise: string = "sounds one depth layer so the obvious layer is never mistaken for the whole";
/** Area this policy belongs to. */
export const frozenBuoyArea: string = 'scout';

/** Policy tuning; deterministic per module id. */
export const frozenBuoyConstants = {
  strictness: 0.77,
  reviewCadenceDays: 16,
  budgetUnits: 15,
  escalateAfter: 4,
  confidence: 0.94,
} as const;

/** The operator checklist this policy ships with. */
export const frozenBuoyChecklist: readonly string[] = [
  "Write the stop rule before the first query runs.",
  "Cap the breadth pass at two rounds; depth earns its turn.",
  "Verify the load-bearing claims; commentary alone never carries them.",
  "Record the gaps; what you could not read is part of what you know.",
];

/** One governed evaluation. */
export interface FrozenBuoyRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface FrozenBuoyVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class FrozenBuoyPolicy {
  readonly id = 'frozen-buoy';
  readonly name = "Frozen Buoy";
  readonly premise = "sounds one depth layer so the obvious layer is never mistaken for the whole";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: FrozenBuoyRequest, at: number): FrozenBuoyVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * frozenBuoyConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + frozenBuoyConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + frozenBuoyConstants.reviewCadenceDays * 86_400_000;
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

export function frozenBuoyDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'frozen-buoy',
    area: 'scout',
    strictness: frozenBuoyConstants.strictness,
    cadenceDays: frozenBuoyConstants.reviewCadenceDays,
    checklist: frozenBuoyChecklist.length,
    ready: frozenBuoyConstants.strictness > 0 && frozenBuoyChecklist.length > 0,
  };
}
