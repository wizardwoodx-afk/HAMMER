/**
 * Attention governor.
 *
 * The governor is the only component allowed to move an opportunity into the
 * user's attention inbox. It enforces, in order:
 *   1. score floor,
 *   2. quiet hours,
 *   3. rolling notification budget,
 *   4. dismissal cooldown per goal,
 *   5. duplicate suppression.
 *
 * Every hold/suppress decision is recorded, so the product can explain why the
 * user did not see something.
 */

import {
  workspaceId,
  type AttentionDecision,
  type AttentionPolicy,
  type Goal,
  type Opportunity,
} from "@co-think/contracts";
import type { AttentionRepository } from "@co-think/storage";

export interface AttentionContext {
  readonly now: string;
  readonly goal: Goal | null;
  /** Recently decided opportunity titles, used for duplicate suppression. */
  readonly recentTitles?: readonly string[];
}

export interface AttentionGovernorOptions {
  readonly repository: AttentionRepository;
  readonly policy: AttentionPolicy;
  /** Injected for tests; defaults to host local time. */
  readonly localMinuteOfDay?: (iso: string) => number;
}

export class AttentionGovernor {
  private readonly repository: AttentionRepository;
  private policy: AttentionPolicy;
  private readonly localMinuteOfDay: (iso: string) => number;

  constructor(options: AttentionGovernorOptions) {
    this.repository = options.repository;
    this.policy = options.policy;
    this.localMinuteOfDay = options.localMinuteOfDay ?? ((iso) => {
      const date = new Date(iso);
      return date.getHours() * 60 + date.getMinutes();
    });
  }

  getPolicy(): AttentionPolicy {
    return this.policy;
  }

  setPolicy(policy: AttentionPolicy): void {
    this.policy = policy;
  }

  /** Decide whether this opportunity may surface now. Always records. */
  decide(opportunity: Opportunity, context: AttentionContext): AttentionDecision {
    const windowStart = new Date(
      Date.parse(context.now) - this.policy.windowMinutes * 60_000,
    ).toISOString();
    const surfaced = this.repository.countSurfaced(windowStart);
    const budgetRemaining = Math.max(0, this.policy.maxSurfaced - surfaced);

    const base = {
      id: workspaceId("att"),
      opportunityId: opportunity.id,
      score: opportunity.score,
      budgetRemaining,
      decidedAt: context.now,
    };

    if (opportunity.score < this.policy.minScore) {
      return this.record({ ...base, decision: "suppress", reason: `score ${opportunity.score.toFixed(2)} below floor ${this.policy.minScore.toFixed(2)}` });
    }

    if (this.policy.quietHours.enabled && this.isQuiet(context.now)) {
      return this.record({ ...base, decision: "hold", reason: "quiet hours" });
    }

    if (!this.isBusyWindowAvailable(budgetRemaining)) {
      return this.record({ ...base, decision: "hold", reason: "notification budget exhausted" });
    }

    if (this.inDismissalCooldown(opportunity, context)) {
      return this.record({ ...base, decision: "suppress", reason: "goal dismissed repeatedly in cooldown window" });
    }

    const normalized = opportunity.title.trim().toLowerCase();
    if (
      context.recentTitles !== undefined &&
      context.recentTitles.some((title) => title.trim().toLowerCase() === normalized)
    ) {
      return this.record({ ...base, decision: "suppress", reason: "duplicate of a recently decided suggestion" });
    }

    return this.record({ ...base, decision: "surface", reason: "score, budget and quiet hours all clear" });
  }

  /** True when the given instant falls inside the configured quiet window. */
  isQuiet(iso: string): boolean {
    const { startMinute, endMinute, enabled } = this.policy.quietHours;
    if (!enabled) {
      return false;
    }
    if (startMinute === endMinute) {
      return false;
    }
    const minute = this.localMinuteOfDay(iso);
    if (startMinute < endMinute) {
      return minute >= startMinute && minute < endMinute;
    }
    return minute >= startMinute || minute < endMinute;
  }

  budgetRemaining(now: string): number {
    const windowStart = new Date(Date.parse(now) - this.policy.windowMinutes * 60_000).toISOString();
    return Math.max(0, this.policy.maxSurfaced - this.repository.countSurfaced(windowStart));
  }

  /** Feedback changes future scoring through the repository. */
  recordFeedback(goalId: string | null, kind: "dismissed" | "accepted" | "snoozed", now: string): void {
    const weight = kind === "dismissed" ? 1 : kind === "snoozed" ? 0.5 : 0.25;
    this.repository.addFeedback(goalId, kind, weight, now, workspaceId("fb"));
  }

  private isBusyWindowAvailable(budgetRemaining: number): boolean {
    return budgetRemaining > 0;
  }

  private inDismissalCooldown(opportunity: Opportunity, context: AttentionContext): boolean {
    if (opportunity.goalId === null) {
      return false;
    }
    const since = new Date(
      Date.parse(context.now) - this.policy.dismissalCooldownMinutes * 60_000,
    ).toISOString();
    const feedback = this.repository.feedbackFor(opportunity.goalId, since);
    let dismissals = 0;
    for (const entry of feedback) {
      if (entry.kind === "dismissed") {
        dismissals += entry.weight;
      }
    }
    return dismissals >= this.policy.dismissalThreshold;
  }

  private record(decision: AttentionDecision): AttentionDecision {
    this.repository.record(decision);
    return decision;
  }
}

/**
 * Budget-aware batch arbitration for a scan: surfaces at most the remaining
 * budget and holds the rest in score order. The governor itself still makes
 * the final per-item call.
 */
export function arbitrateBatch(
  governor: AttentionGovernor,
  opportunities: readonly Opportunity[],
  goals: readonly Goal[],
  now: string,
  recentTitles: readonly string[] = [],
): readonly AttentionDecision[] {
  const sorted = [...opportunities].sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  const decisions: AttentionDecision[] = [];
  const titles = [...recentTitles];
  for (const opportunity of sorted) {
    const goal = goals.find((entry) => entry.id === opportunity.goalId) ?? null;
    const decision = governor.decide(opportunity, { now, goal, recentTitles: titles });
    decisions.push(decision);
    titles.push(opportunity.title);
  }
  return decisions;
}
