/**
 * Goal-aware focus guardian.
 *
 * Attention is treated as a budget. The guardian knows which goals the agent
 * is protecting, weighs how much daily focus each deserves, detects drift
 * (context switches, distraction storms, plateaued goals), and intervenes
 * with the lightest touch that works.
 *
 * Intervention ladder, lightest to heaviest:
 *   1. observe (no message)
 *   2. gentle nudge (one-line note)
 *   3. suggestion (offer to park the distraction as a task)
 *   4. guardrail (recommend a focus block with messages held)
 *   5. hard pause (only for a critical goal, with consent)
 */

import {
  clamp,
  makeFocusId,
  round,
  validateFocusGoal,
  type EpochMs,
  type FocusGoal,
  type FocusGoalId,
  type Result,
} from "./types.js";

/** One observed attention event. */
export interface AttentionEvent {
  readonly at: EpochMs;
  readonly kind: AttentionEventKindValue;
  readonly goalId?: FocusGoalId;
  readonly label: string;
  readonly minutes: number;
  readonly productive: boolean;
}

export const AttentionEventKind = {
  DeepWork: "deep_work",
  ShallowWork: "shallow_work",
  ContextSwitch: "context_switch",
  Distraction: "distraction",
  Break: "break",
  Meeting: "meeting",
} as const;

export type AttentionEventKindValue =
  (typeof AttentionEventKind)[keyof typeof AttentionEventKind];

/** A guardian intervention. */
export interface Intervention {
  readonly id: string;
  readonly level: InterventionLevel;
  readonly message: string;
  readonly suggestion?: string;
  readonly createdAt: EpochMs;
  readonly goalId?: FocusGoalId;
}

export type InterventionLevel = 1 | 2 | 3 | 4 | 5;

/** The ladder of intervention levels by name. */
export const INTERVENTION_LADDER: Readonly<Record<InterventionLevel, string>> = {
  1: "observe",
  2: "nudge",
  3: "suggestion",
  4: "guardrail",
  5: "hard pause",
};

/** Drift signals the guardian computes. */
export interface DriftReport {
  /** 0..1: how far attention has drifted from goal-weighted intent. */
  readonly driftScore: number;
  readonly contextSwitchesLastHour: number;
  readonly distractionMinutesLastHour: number;
  readonly starvingGoals: readonly { readonly goal: FocusGoal; readonly deficit: number }[];
  readonly overfedGoals: readonly { readonly goal: FocusGoal; readonly surplus: number }[];
  readonly verdict: "aligned" | "drifting" | "storm";
}

/** Guardian configuration. */
export interface GuardianOptions {
  readonly stormSwitchThreshold: number;
  readonly severeDistractionMinutes: number;
  readonly interventionCooldownMinutes: number;
  readonly starvationRatio: number;
}

export const DEFAULT_GUARDIAN_OPTIONS: GuardianOptions = {
  stormSwitchThreshold: 8,
  severeDistractionMinutes: 25,
  interventionCooldownMinutes: 20,
  starvationRatio: 0.5,
};

export class FocusGuardian {
  private readonly events: AttentionEvent[] = [];
  private readonly goals = new Map<FocusGoalId, FocusGoal>();
  private readonly interventions: Intervention[] = [];
  private readonly lastInterventionAt = new Map<FocusGoalId, EpochMs>();
  private readonly options: GuardianOptions;
  private observations = 0;

  constructor(options?: Partial<GuardianOptions>) {
    this.options = { ...DEFAULT_GUARDIAN_OPTIONS, ...options };
  }

  /** Validate and upsert a goal the guardian should protect. */
  trackGoal(goal: FocusGoal): Result<FocusGoal> {
    const validated = validateFocusGoal(goal);
    if (!validated.ok) return validated;
    this.goals.set(goal.id, goal);
    return validated;
  }

  /** Stop tracking a goal. */
  untrackGoal(goalId: FocusGoalId): void {
    this.goals.delete(goalId);
  }

  /** Record an attention event. */
  observe(event: AttentionEvent): void {
    this.events.push({ ...event });
    if (this.events.length > 2000) {
      this.events.splice(0, 500);
    }
    this.observations++;
  }

  /** Active goals sorted by focus weight, heaviest first. */
  activeGoals(): readonly FocusGoal[] {
    return [...this.goals.values()]
      .filter((goal) => !goal.archived)
      .sort((a, b) => b.focusWeight - a.focusWeight);
  }

  /** Compute the current drift report from the last hour of events. */
  report(now: EpochMs): DriftReport {
    const hourAgo = now - 3_600_000;
    const recent = this.events.filter((event) => event.at >= hourAgo);
    const switches = recent.filter(
      (event) => event.kind === AttentionEventKind.ContextSwitch,
    ).length;
    const distractionMinutes = recent
      .filter((event) => event.kind === AttentionEventKind.Distraction)
      .reduce((sum, event) => sum + event.minutes, 0);
    const productiveMinutes = recent
      .filter((event) => event.productive)
      .reduce((sum, event) => sum + event.minutes, 0);
    const totalMinutes = recent.reduce((sum, event) => sum + event.minutes, 0) || 1;

    const shares = new Map<FocusGoalId, number>();
    for (const event of recent) {
      if (!event.goalId) continue;
      shares.set(event.goalId, (shares.get(event.goalId) ?? 0) + event.minutes);
    }

    const starvingGoals: { goal: FocusGoal; deficit: number }[] = [];
    const overfedGoals: { goal: FocusGoal; surplus: number }[] = [];
    for (const goal of this.activeGoals()) {
      const actualShare = (shares.get(goal.id) ?? 0) / totalMinutes;
      const wantedShare = goal.focusWeight;
      const delta = actualShare - wantedShare;
      if (delta < -this.options.starvationRatio * wantedShare) {
        starvingGoals.push({ goal, deficit: round(wantedShare - actualShare, 3) });
      } else if (delta > 0.25) {
        overfedGoals.push({ goal, surplus: round(delta, 3) });
      }
    }

    const productiveShare = productiveMinutes / totalMinutes;
    const switchPressure = clamp(switches / this.options.stormSwitchThreshold, 0, 1);
    const distractionPressure = clamp(
      distractionMinutes / this.options.severeDistractionMinutes,
      0,
      1,
    );
    const starvationPressure = clamp(starvingGoals.length / 3, 0, 1);
    const driftScore = round(
      clamp(
        switchPressure * 0.3 +
          distractionPressure * 0.3 +
          starvationPressure * 0.2 +
          (1 - productiveShare) * 0.2,
        0,
        1,
      ),
      3,
    );

    const verdict: DriftReport["verdict"] =
      switchPressure >= 1 && distractionPressure >= 0.8
        ? "storm"
        : driftScore > 0.45
          ? "drifting"
          : "aligned";

    return {
      driftScore,
      contextSwitchesLastHour: switches,
      distractionMinutesLastHour: round(distractionMinutes, 1),
      starvingGoals: starvingGoals.sort((a, b) => b.deficit - a.deficit),
      overfedGoals: overfedGoals.sort((a, b) => b.surplus - a.surplus),
      verdict,
    };
  }

  /** Decide whether and how to intervene given a drift report. */
  considerIntervention(report: DriftReport, now: EpochMs): Intervention | null {
    if (report.verdict === "aligned") return null;

    let level: InterventionLevel = 2;
    if (report.verdict === "storm") level = 4;
    else if (report.driftScore > 0.65) level = 3;

    const topStarved = report.starvingGoals[0];
    if (topStarved && report.driftScore > 0.5) {
      level = Math.min(4, level + 1) as InterventionLevel;
    }

    const goalId = topStarved?.goal.id;
    if (goalId) {
      const last = this.lastInterventionAt.get(goalId);
      if (
        last !== undefined &&
        now - last < this.options.interventionCooldownMinutes * 60_000
      ) {
        return null;
      }
    }

    const intervention: Intervention = {
      id: makeFocusId("guard"),
      level,
      message: this.messageFor(report, level),
      suggestion: this.suggestionFor(level),
      createdAt: now,
      goalId,
    };
    this.interventions.push(intervention);
    if (goalId) this.lastInterventionAt.set(goalId, now);
    return intervention;
  }

  /** Recent interventions, newest first. */
  recentInterventions(limit = 10): readonly Intervention[] {
    return [...this.interventions].reverse().slice(0, limit);
  }

  /** Daily focus ledger: minutes per goal for the day starting at dayStart. */
  focusLedger(
    dayStart: EpochMs,
  ): readonly { readonly goal: FocusGoal; readonly minutes: number; readonly wanted: number }[] {
    const dayEnd = dayStart + 86_400_000;
    const dayEvents = this.events.filter(
      (event) => event.at >= dayStart && event.at < dayEnd,
    );
    const minutes = new Map<FocusGoalId, number>();
    for (const event of dayEvents) {
      if (!event.goalId) continue;
      minutes.set(event.goalId, (minutes.get(event.goalId) ?? 0) + event.minutes);
    }
    const total = [...minutes.values()].reduce((a, b) => a + b, 0) || 1;
    return this.activeGoals().map((goal) => ({
      goal,
      minutes: round(minutes.get(goal.id) ?? 0, 1),
      wanted: round(goal.focusWeight * total, 1),
    }));
  }

  get observationCount(): number {
    return this.observations;
  }

  configuration(): GuardianOptions {
    return this.options;
  }

  /** Rank goals by how urgently they need attention right now. */
  attentionRanking(
    now: EpochMs,
  ): readonly { readonly goal: FocusGoal; readonly urgency: number }[] {
    const hourAgo = now - 3_600_000;
    const recent = this.events.filter((event) => event.at >= hourAgo);
    const shares = new Map<FocusGoalId, number>();
    for (const event of recent) {
      if (!event.goalId) continue;
      shares.set(event.goalId, (shares.get(event.goalId) ?? 0) + event.minutes);
    }
    const total = [...shares.values()].reduce((a, b) => a + b, 0) || 1;
    return this.activeGoals()
      .map((goal) => {
        const actual = (shares.get(goal.id) ?? 0) / total;
        const urgency = clamp(
          goal.focusWeight - actual + (1 - goal.progress) * 0.3,
          0,
          1,
        );
        return { goal, urgency: round(urgency, 3) };
      })
      .sort((a, b) => b.urgency - a.urgency);
  }

  private messageFor(report: DriftReport, level: InterventionLevel): string {
    const starved = report.starvingGoals[0]?.goal.title;
    switch (level) {
      case 2:
        return `Attention is drifting (${Math.round(report.driftScore * 100)}%). ${
          starved ? `"${starved}" could use a few minutes.` : "A short reset may help."
        }`;
      case 3:
        return `Drift at ${Math.round(report.driftScore * 100)}% with ${report.contextSwitchesLastHour} switches this hour. ${
          starved ? `Want to park the noise and return to "${starved}"?` : "Want to park the noise?"
        }`;
      case 4:
        return `Distraction storm detected (${report.distractionMinutesLastHour} min lost). I can hold messages for a 25-minute guardrail block.`;
      case 5:
        return "Critical goal at risk. I recommend pausing everything else for one focused block.";
      case 1:
      default:
        return "Observing.";
    }
  }

  private suggestionFor(level: InterventionLevel): string | undefined {
    if (level <= 1) return undefined;
    if (level === 2) return "acknowledge";
    if (level === 3) return "park_distractions";
    if (level === 4) return "start_guardrail_block:25";
    return "hard_pause:consent";
  }
}
