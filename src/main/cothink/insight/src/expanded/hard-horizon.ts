/** Display name. */
export const hardHorizonName: string = "Hard Horizon";
/** What this policy governs. */
export const hardHorizonPremise: string = "portraits one habit honestly: streaks, wobbles, and recoveries all shown";
/** Area this policy belongs to. */
export const hardHorizonArea: string = 'insight';

/** Policy tuning; deterministic per module id. */
export const hardHorizonConstants = {
  strictness: 0.22,
  reviewCadenceDays: 21,
  budgetUnits: 14,
  escalateAfter: 2,
  confidence: 0.89,
} as const;

/** The operator checklist this policy ships with. */
export const hardHorizonChecklist: readonly string[] = [
  "Print the assumptions with the number, or do not print the number.",
  "Keep the digest short; three lines per section is the contract.",
  "Narrate shapes, not verdicts; the operator supplies the judgment.",
  "Audit one learning loop this period so lessons land where they should.",
];

/** One governed evaluation. */
export interface HardHorizonRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface HardHorizonVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class HardHorizonPolicy {
  readonly id = 'hard-horizon';
  readonly name = "Hard Horizon";
  readonly premise = "portraits one habit honestly: streaks, wobbles, and recoveries all shown";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: HardHorizonRequest, at: number): HardHorizonVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * hardHorizonConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + hardHorizonConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + hardHorizonConstants.reviewCadenceDays * 86_400_000;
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

export function hardHorizonDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'hard-horizon',
    area: 'insight',
    strictness: hardHorizonConstants.strictness,
    cadenceDays: hardHorizonConstants.reviewCadenceDays,
    checklist: hardHorizonChecklist.length,
    ready: hardHorizonConstants.strictness > 0 && hardHorizonChecklist.length > 0,
  };
}
