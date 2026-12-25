/** Display name. */
export const burstEtchingName: string = "Burst Etching";
/** What this policy governs. */
export const burstEtchingPremise: string = "shutters one noisy channel so the weekly letter stays readable";
/** Area this policy belongs to. */
export const burstEtchingArea: string = 'insight';

/** Policy tuning; deterministic per module id. */
export const burstEtchingConstants = {
  strictness: 0.65,
  reviewCadenceDays: 39,
  budgetUnits: 6,
  escalateAfter: 6,
  confidence: 0.71,
} as const;

/** The operator checklist this policy ships with. */
export const burstEtchingChecklist: readonly string[] = [
  "Print the assumptions with the number, or do not print the number.",
  "Keep the digest short; three lines per section is the contract.",
  "Narrate shapes, not verdicts; the operator supplies the judgment.",
  "Audit one learning loop this period so lessons land where they should.",
];

/** One governed evaluation. */
export interface BurstEtchingRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface BurstEtchingVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class BurstEtchingPolicy {
  readonly id = 'burst-etching';
  readonly name = "Burst Etching";
  readonly premise = "shutters one noisy channel so the weekly letter stays readable";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: BurstEtchingRequest, at: number): BurstEtchingVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * burstEtchingConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + burstEtchingConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + burstEtchingConstants.reviewCadenceDays * 86_400_000;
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

export function burstEtchingDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'burst-etching',
    area: 'insight',
    strictness: burstEtchingConstants.strictness,
    cadenceDays: burstEtchingConstants.reviewCadenceDays,
    checklist: burstEtchingChecklist.length,
    ready: burstEtchingConstants.strictness > 0 && burstEtchingChecklist.length > 0,
  };
}
