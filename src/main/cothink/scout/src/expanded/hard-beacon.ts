/** Display name. */
export const hardBeaconName: string = "Hard Beacon";
/** What this policy governs. */
export const hardBeaconPremise: string = "lights one beacon query so known-good sources answer first";
/** Area this policy belongs to. */
export const hardBeaconArea: string = 'scout';

/** Policy tuning; deterministic per module id. */
export const hardBeaconConstants = {
  strictness: 0.20,
  reviewCadenceDays: 59,
  budgetUnits: 22,
  escalateAfter: 6,
  confidence: 0.79,
} as const;

/** The operator checklist this policy ships with. */
export const hardBeaconChecklist: readonly string[] = [
  "Write the stop rule before the first query runs.",
  "Cap the breadth pass at two rounds; depth earns its turn.",
  "Verify the load-bearing claims; commentary alone never carries them.",
  "Record the gaps; what you could not read is part of what you know.",
];

/** One governed evaluation. */
export interface HardBeaconRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface HardBeaconVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class HardBeaconPolicy {
  readonly id = 'hard-beacon';
  readonly name = "Hard Beacon";
  readonly premise = "lights one beacon query so known-good sources answer first";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: HardBeaconRequest, at: number): HardBeaconVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * hardBeaconConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + hardBeaconConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + hardBeaconConstants.reviewCadenceDays * 86_400_000;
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

export function hardBeaconDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'hard-beacon',
    area: 'scout',
    strictness: hardBeaconConstants.strictness,
    cadenceDays: hardBeaconConstants.reviewCadenceDays,
    checklist: hardBeaconChecklist.length,
    ready: hardBeaconConstants.strictness > 0 && hardBeaconChecklist.length > 0,
  };
}
