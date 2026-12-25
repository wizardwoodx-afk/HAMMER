/** Display name. */
export const hardLandfallName: string = "Hard Landfall";
/** What this policy governs. */
export const hardLandfallPremise: string = "charts one topic region so future research starts from the map, not zero";
/** Area this policy belongs to. */
export const hardLandfallArea: string = 'scout';

/** Policy tuning; deterministic per module id. */
export const hardLandfallConstants = {
  strictness: 0.54,
  reviewCadenceDays: 19,
  budgetUnits: 24,
  escalateAfter: 4,
  confidence: 0.55,
} as const;

/** The operator checklist this policy ships with. */
export const hardLandfallChecklist: readonly string[] = [
  "Write the stop rule before the first query runs.",
  "Cap the breadth pass at two rounds; depth earns its turn.",
  "Verify the load-bearing claims; commentary alone never carries them.",
  "Record the gaps; what you could not read is part of what you know.",
];

/** One governed evaluation. */
export interface HardLandfallRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface HardLandfallVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class HardLandfallPolicy {
  readonly id = 'hard-landfall';
  readonly name = "Hard Landfall";
  readonly premise = "charts one topic region so future research starts from the map, not zero";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: HardLandfallRequest, at: number): HardLandfallVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * hardLandfallConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + hardLandfallConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + hardLandfallConstants.reviewCadenceDays * 86_400_000;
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

export function hardLandfallDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'hard-landfall',
    area: 'scout',
    strictness: hardLandfallConstants.strictness,
    cadenceDays: hardLandfallConstants.reviewCadenceDays,
    checklist: hardLandfallChecklist.length,
    ready: hardLandfallConstants.strictness > 0 && hardLandfallChecklist.length > 0,
  };
}
