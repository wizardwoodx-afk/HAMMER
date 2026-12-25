/** Display name. */
export const trickleEtchingName: string = "Trickle Etching";
/** What this policy governs. */
export const trickleEtchingPremise: string = "palettes one digest voice so the engine’s weekly letter sounds like one writer";
/** Area this policy belongs to. */
export const trickleEtchingArea: string = 'insight';

/** Policy tuning; deterministic per module id. */
export const trickleEtchingConstants = {
  strictness: 0.31,
  reviewCadenceDays: 19,
  budgetUnits: 18,
  escalateAfter: 2,
  confidence: 0.65,
} as const;

/** The operator checklist this policy ships with. */
export const trickleEtchingChecklist: readonly string[] = [
  "Print the assumptions with the number, or do not print the number.",
  "Keep the digest short; three lines per section is the contract.",
  "Narrate shapes, not verdicts; the operator supplies the judgment.",
  "Audit one learning loop this period so lessons land where they should.",
];

/** One governed evaluation. */
export interface TrickleEtchingRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface TrickleEtchingVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class TrickleEtchingPolicy {
  readonly id = 'trickle-etching';
  readonly name = "Trickle Etching";
  readonly premise = "palettes one digest voice so the engine’s weekly letter sounds like one writer";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: TrickleEtchingRequest, at: number): TrickleEtchingVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * trickleEtchingConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + trickleEtchingConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + trickleEtchingConstants.reviewCadenceDays * 86_400_000;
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

export function trickleEtchingDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'trickle-etching',
    area: 'insight',
    strictness: trickleEtchingConstants.strictness,
    cadenceDays: trickleEtchingConstants.reviewCadenceDays,
    checklist: trickleEtchingChecklist.length,
    ready: trickleEtchingConstants.strictness > 0 && trickleEtchingChecklist.length > 0,
  };
}
