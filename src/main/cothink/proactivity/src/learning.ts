/**
 * Receptivity learning from dismissal reasons (blueprint §11.6).
 *
 * Every dismissal records why: not useful, wrong time, wrong topic, too
 * frequent, or other. The reasons change future behavior through explicit,
 * inspectable adjustments — never silent engagement optimization:
 * - "wrong-time" raises the defer bias for that goal's category;
 * - "too-frequent" tightens the dismissal threshold effect (earlier cooldown);
 * - "wrong-topic" and "not-useful" lower the benefit term for that goal;
 * - "other" is recorded but changes nothing until the user says what it means.
 *
 * The user can see and edit what the system learned: `profile()` returns the
 * full learned state, and `forget()` clears it.
 */

import { workspaceId, type DismissalReason } from "@co-think/contracts";
import type { AttentionRepository } from "@co-think/storage";

export interface LearningOptions {
  readonly attention: AttentionRepository;
}

export interface DismissalRecordInput {
  readonly goalId: string | null;
  readonly reason: DismissalReason;
  readonly note?: string;
  readonly now: string;
}

export interface GoalProfile {
  readonly goalId: string;
  readonly counts: Readonly<Record<DismissalReason, number>>;
  /** 0..1 benefit multiplier; below 1 means future suggestions are discounted. */
  readonly benefitMultiplier: number;
  /** Extra minutes added to the defer window after a wrong-time dismissal. */
  readonly deferBiasMinutes: number;
  /** True when dismissals crossed the too-frequent line. */
  readonly cooldownEngaged: boolean;
}

export interface LearnedProfile {
  readonly goals: readonly GoalProfile[];
  /** Global pacing adjustment from "too-frequent" across all goals. */
  readonly globalPacingFactor: number;
}

const DAY_MS = 86_400_000;

/** How far back learning looks. */
const WINDOW_DAYS = 30;

/** Benefit multiplier floor: repeated "not useful" cannot zero a goal out. */
const MIN_BENEFIT_MULTIPLIER = 0.4;

export class ReceptivityLearner {
  private readonly attention: AttentionRepository;

  constructor(options: LearningOptions) {
    this.attention = options.attention;
  }

  /** Record a dismissal with its reason; "other" keeps an optional note. */
  recordDismissal(input: DismissalRecordInput): void {
    const weight = input.reason === "too-frequent" ? 1.5 : 1;
    this.attention.addFeedback(input.goalId, "dismissed", weight, input.now, workspaceId("fb"), input.reason);
  }

  /** The learned profile over the window, for display and for scoring. */
  profile(now: string): LearnedProfile {
    const since = new Date(Date.parse(now) - WINDOW_DAYS * DAY_MS).toISOString();
    const rows = this.attention.feedbackWithReasons(since);
    const byGoal = new Map<string, { reason: DismissalReason; at: string }[]>();
    let tooFrequentGlobal = 0;
    let totalGlobal = 0;

    for (const row of rows) {
      if (row.kind !== "dismissed" || row.reason === null) continue;
      totalGlobal += 1;
      if (row.reason === "too-frequent") tooFrequentGlobal += 1;
      const key = row.goalId ?? "none";
      const list = byGoal.get(key) ?? [];
      list.push({ reason: row.reason as DismissalReason, at: row.at });
      byGoal.set(key, list);
    }

    const goals: GoalProfile[] = [];
    for (const [goalId, entries] of byGoal) {
      const counts = countReasons(entries);
      const notUseful = counts["not-useful"] + counts["wrong-topic"];
      const benefitMultiplier = Math.max(MIN_BENEFIT_MULTIPLIER, 1 - notUseful * 0.1);
      const deferBiasMinutes = counts["wrong-time"] * 30;
      const cooldownEngaged = counts["too-frequent"] >= 3;
      goals.push({ goalId, counts, benefitMultiplier, deferBiasMinutes, cooldownEngaged });
    }

    const globalPacingFactor =
      totalGlobal === 0 ? 1 : Math.max(0.5, 1 - (tooFrequentGlobal / totalGlobal) * 0.5);
    return { goals, globalPacingFactor };
  }

  /** The learned adjustments for one goal, or neutral when nothing was learned. */
  forGoal(goalId: string | null, now: string): GoalProfile {
    const profile = this.profile(now);
    const key = goalId ?? "none";
    return (
      profile.goals.find((entry) => entry.goalId === key) ?? {
        goalId: key,
        counts: { "not-useful": 0, "wrong-time": 0, "wrong-topic": 0, "too-frequent": 0, other: 0 },
        benefitMultiplier: 1,
        deferBiasMinutes: 0,
        cooldownEngaged: false,
      }
    );
  }

  /** Clear everything learned; the user can always reset. */
  forget(): void {
    this.attention.clearFeedback();
  }
}

function countReasons(entries: readonly { reason: DismissalReason }[]): Record<DismissalReason, number> {
  const counts: Record<DismissalReason, number> = {
    "not-useful": 0,
    "wrong-time": 0,
    "wrong-topic": 0,
    "too-frequent": 0,
    other: 0,
  };
  for (const entry of entries) {
    counts[entry.reason] += 1;
  }
  return counts;
}
