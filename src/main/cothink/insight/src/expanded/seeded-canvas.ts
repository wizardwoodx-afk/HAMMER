/** Display name. */
export const seededCanvasName: string = "Seeded Canvas";
/** What this policy governs. */
export const seededCanvasPremise: string = "portraits one habit honestly: streaks, wobbles, and recoveries all shown";
/** Area this policy belongs to. */
export const seededCanvasArea: string = 'insight';

/** Policy tuning; deterministic per module id. */
export const seededCanvasConstants = {
  strictness: 0.74,
  reviewCadenceDays: 20,
  budgetUnits: 3,
  escalateAfter: 5,
  confidence: 0.57,
} as const;

/** The operator checklist this policy ships with. */
export const seededCanvasChecklist: readonly string[] = [
  "Print the assumptions with the number, or do not print the number.",
  "Keep the digest short; three lines per section is the contract.",
  "Narrate shapes, not verdicts; the operator supplies the judgment.",
  "Audit one learning loop this period so lessons land where they should.",
];

/** One governed evaluation. */
export interface SeededCanvasRequest {
  readonly id: string;
  readonly at: number;
  readonly subject: string;
  readonly load: number;
}

export interface SeededCanvasVerdict {
  readonly policyId: string;
  readonly allowed: boolean;
  readonly requireReview: boolean;
  readonly score: number;
  readonly reason: string;
  readonly at: number;
}

/** Stateful policy with counters and review scheduling. */
export class SeededCanvasPolicy {
  readonly id = 'seeded-canvas';
  readonly name = "Seeded Canvas";
  readonly premise = "portraits one habit honestly: streaks, wobbles, and recoveries all shown";

  private decisions = 0;
  private reviews = 0;
  private denied = 0;
  private nextReviewAt = 0;
  private log: string[] = [];

  /** Evaluate one request under this policy. */
  judge(request: SeededCanvasRequest, at: number): SeededCanvasVerdict {
    this.decisions++;
    const normalized = Math.min(1, Math.max(0, request.load));
    const score = Math.round((normalized * seededCanvasConstants.strictness) * 100) / 100;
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
      this.nextReviewAt = at + seededCanvasConstants.reviewCadenceDays * 86_400_000;
      return false;
    }
    return at >= this.nextReviewAt;
  }

  /** Complete the review cycle. */
  completeReview(at: number): void {
    this.nextReviewAt = at + seededCanvasConstants.reviewCadenceDays * 86_400_000;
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

export function seededCanvasDiagnostics(): { policy: string; area: string; strictness: number; cadenceDays: number; checklist: number; ready: boolean } {
  return {
    policy: 'seeded-canvas',
    area: 'insight',
    strictness: seededCanvasConstants.strictness,
    cadenceDays: seededCanvasConstants.reviewCadenceDays,
    checklist: seededCanvasChecklist.length,
    ready: seededCanvasConstants.strictness > 0 && seededCanvasChecklist.length > 0,
  };
}
