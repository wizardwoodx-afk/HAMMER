/**
 * A small representative set of pursuit templates.
 *
 * A template bundles the metrics that define distance from an ideal, the
 * phases a campaign moves through, the climb menu the planner may choose
 * from, and the reversal policy used when a score slides backward. Hosts can
 * register their own templates; these are the built-ins.
 */

import {
  BlastRadius,
  MetricDirection,
  MetricFamily,
  ProjectionModel,
} from "./types.js";
import type { PursuitArchetype } from "./types.js";

/** Keep a practice alive on the days it would quietly die. */
export const DailyPractice: PursuitArchetype = {
  meta: {
    key: "daily-practice",
    name: "Daily Practice",
    domain: "personal",
    description: "Keep a practice alive on the days it would quietly die.",
    narrative: "The loop protects the minimum, schedules the deep session, and treats the bad week as data.",
    typicalDurationDays: 365,
    energyProfile: "steady",
    dailySpoonDemand: 0.8,
  },
  metrics: [
    {
      id: "metric.practice_days",
      name: "Practice days",
      unit: "days",
      family: MetricFamily.Streak,
      direction: MetricDirection.Grow,
      baseline: 0,
      target: 200,
      weight: 1.3,
      tolerance: 0.05,
      reversalFloor: 20,
      description: "Days with any practice; the streak is the spine.",
    },
    {
      id: "metric.deep_sessions",
      name: "Deep sessions",
      unit: "sessions",
      family: MetricFamily.Counter,
      direction: MetricDirection.Grow,
      baseline: 0,
      target: 40,
      weight: 1,
      tolerance: 0.08,
      reversalFloor: 12,
      description: "Sessions past an hour, on the calendar, defended.",
    },
  ],
  idealState: {
    statement: "The practice is alive on the days it would quietly die.",
    holdThreshold: 84,
    reversalFloor: 22,
    phaseTargets: {
      "phase.protect": { "metric.practice_days": 100 },
      "phase.deepen": { "metric.deep_sessions": 25 },
    },
    verification: [
      "a two-hundred-day streak with bad weeks inside it",
      "deep sessions defended on the calendar",
    ],
  },
  stallThresholds: {
    defaults: {
      plateauEpsilon: 0.02,
      plateauReadings: 4,
      regressionDrop: 0.08,
      oscillationSwings: 5,
      oscillationSpan: 8,
      velocityFloor: 0.012,
      patienceTicks: 4,
    },
    perPhase: {},
  },
  phases: [
    {
      id: "phase.protect",
      name: "Protect",
      focus: "The minimum every day; never zero.",
      entryProgress: 0,
      exitProgress: 0.5,
      stabilityTicksRequired: 3,
      intensity: 1,
      stallThresholds: {
        plateauEpsilon: 0.02,
        plateauReadings: 3,
        regressionDrop: 0.08,
        oscillationSwings: 5,
        oscillationSpan: 8,
        velocityFloor: 0.012,
        patienceTicks: 4,
      },
    },
    {
      id: "phase.deepen",
      name: "Deepen",
      focus: "The deep session gets a calendar slot and a defense.",
      entryProgress: 0.5,
      exitProgress: 1,
      stabilityTicksRequired: 3,
      intensity: 1,
      stallThresholds: {
        plateauEpsilon: 0.02,
        plateauReadings: 4,
        regressionDrop: 0.08,
        oscillationSwings: 5,
        oscillationSpan: 8,
        velocityFloor: 0.014,
        patienceTicks: 4,
      },
    },
  ],
  climbMenu: [
    {
      id: "step.minimum_session",
      title: "The minimum session",
      detail: "Fifteen minutes, same time; the floor that never breaks.",
      spoonCost: 1,
      blastRadius: BlastRadius.ReadOnly,
      requiresPrompt: false,
      phases: ["phase.protect", "phase.deepen"],
      expectedDelta: { "metric.practice_days": 0.01 },
      prerequisites: [],
      reversible: true,
      shrinkable: true,
      tags: ["daily"],
    },
    {
      id: "step.deep_session",
      title: "One defended deep session",
      detail: "Past an hour, on the calendar, defended like a meeting.",
      spoonCost: 3,
      blastRadius: BlastRadius.ReadOnly,
      requiresPrompt: false,
      phases: ["phase.deepen"],
      expectedDelta: { "metric.deep_sessions": 0.03 },
      prerequisites: [],
      reversible: true,
      shrinkable: true,
      tags: ["weekly", "heavy"],
    },
    {
      id: "step.ask_floor",
      title: "Ask about the floor",
      detail: "When the week collapses: shrink the minimum or skip the deep?",
      spoonCost: 1,
      blastRadius: BlastRadius.ReadOnly,
      requiresPrompt: true,
      phases: ["phase.protect", "phase.deepen"],
      expectedDelta: {},
      prerequisites: [],
      reversible: false,
      shrinkable: false,
      tags: ["question"],
    },
  ],
  milestones: [
    { id: "ms.month_streak", title: "A month", threshold: 0.15, phase: "phase.protect", proof: "Thirty days, no zeros." },
    { id: "ms.hundred_days", title: "A hundred days", threshold: 0.5, phase: "phase.protect", proof: "The streak past a hundred with bad weeks inside it." },
  ],
  reversal: {
    key: "daily-practice-reversal",
    strategy: "protect-gains",
    triggerTicks: 2,
    protectiveSteps: ["The minimum session", "One defended deep session"],
    consultUserBelowScore: 22,
    autoPauseOnSustainedReversal: false,
    recoveryPolicyKey: "recovery-mode",
  },
  projection: {
    model: ProjectionModel.Linear,
    deceleration: 0.012,
    horizonDays: 330,
    confidenceFloor: 0.28,
  },
};

/** Grow a savings balance to a concrete number with automatic deposits. */
export const SavingsTarget: PursuitArchetype = {
  meta: {
    key: "savings-target",
    name: "Savings Target",
    domain: "finance",
    description: "Grow a savings balance to a concrete number with automatic deposits and protected frictions.",
    narrative: "The loop turns each transfer into a rule: deposit on schedule, log the balance weekly, surface drift early.",
    typicalDurationDays: 365,
    energyProfile: "steady",
    dailySpoonDemand: 0.8,
  },
  metrics: [
    {
      id: "metric.balance",
      name: "Savings balance",
      unit: "currency",
      family: MetricFamily.Counter,
      direction: MetricDirection.Grow,
      baseline: 0,
      target: 12000,
      weight: 1.3,
      tolerance: 0.03,
      reversalFloor: 12,
      description: "The balance is the campaign; everything else serves it.",
    },
    {
      id: "metric.deposit_streak",
      name: "Deposit streak",
      unit: "weeks",
      family: MetricFamily.Streak,
      direction: MetricDirection.Grow,
      baseline: 0,
      target: 26,
      weight: 0.6,
      tolerance: 0.08,
      reversalFloor: 6,
      description: "Consecutive weeks with a deposit of any size.",
    },
  ],
  idealState: {
    statement: "The balance sits at the target and the deposit rule runs itself.",
    holdThreshold: 88,
    reversalFloor: 15,
    phaseTargets: {
      "phase.ramp": { "metric.balance": 4000 },
      "phase.hold": { "metric.balance": 10000 },
    },
    verification: ["balance at or past target", "auto-deposit active for three months"],
  },
  stallThresholds: {
    defaults: {
      plateauEpsilon: 0.008,
      plateauReadings: 5,
      regressionDrop: 0.05,
      oscillationSwings: 3,
      oscillationSpan: 8,
      velocityFloor: 0.005,
      patienceTicks: 7,
    },
    perPhase: {},
  },
  phases: [
    {
      id: "phase.ramp",
      name: "Ramp",
      focus: "The deposit rule runs; the balance climbs on schedule.",
      entryProgress: 0,
      exitProgress: 0.8,
      stabilityTicksRequired: 3,
      intensity: 1,
      stallThresholds: {
        plateauEpsilon: 0.008,
        plateauReadings: 4,
        regressionDrop: 0.05,
        oscillationSwings: 3,
        oscillationSpan: 8,
        velocityFloor: 0.005,
        patienceTicks: 7,
      },
    },
    {
      id: "phase.hold",
      name: "Hold",
      focus: "The target reached; the rule keeps it from drifting back.",
      entryProgress: 0.8,
      exitProgress: 1,
      stabilityTicksRequired: 2,
      intensity: 0.8,
      stallThresholds: {
        plateauEpsilon: 0.006,
        plateauReadings: 5,
        regressionDrop: 0.05,
        oscillationSwings: 3,
        oscillationSpan: 8,
        velocityFloor: 0.005,
        patienceTicks: 7,
      },
    },
  ],
  climbMenu: [
    {
      id: "step.auto_deposit",
      title: "Set the auto-deposit rule",
      detail: "Schedule the weekly transfer so saving stops being a decision.",
      spoonCost: 1,
      blastRadius: BlastRadius.WriteLocal,
      requiresPrompt: false,
      phases: ["phase.ramp"],
      expectedDelta: { "metric.deposit_streak": 0.1 },
      prerequisites: [],
      reversible: false,
      shrinkable: false,
      tags: ["setup"],
    },
    {
      id: "step.balance_log",
      title: "Log the balance weekly",
      detail: "One number, logged; the graph keeps the campaign honest.",
      spoonCost: 1,
      blastRadius: BlastRadius.ReadOnly,
      requiresPrompt: false,
      phases: ["phase.ramp", "phase.hold"],
      expectedDelta: { "metric.balance": 0.01 },
      prerequisites: [],
      reversible: true,
      shrinkable: true,
      tags: ["weekly"],
    },
    {
      id: "step.ask_dip_plan",
      title: "Ask about the dip plan",
      detail: "When the balance dips two weeks running, ask: pause the rule or shrink it?",
      spoonCost: 1,
      blastRadius: BlastRadius.ReadOnly,
      requiresPrompt: true,
      phases: ["phase.ramp", "phase.hold"],
      expectedDelta: {},
      prerequisites: [],
      reversible: false,
      shrinkable: false,
      tags: ["question"],
    },
  ],
  milestones: [
    { id: "ms.rule_live", title: "The rule is live", threshold: 0.1, phase: "phase.ramp", proof: "Auto-deposit ran without a decision." },
    { id: "ms.half_target", title: "Half the target", threshold: 0.55, phase: "phase.ramp", proof: "The line past the halfway mark." },
  ],
  reversal: {
    key: "savings-target-reversal",
    strategy: "protect-gains",
    triggerTicks: 3,
    protectiveSteps: ["Log the balance weekly"],
    consultUserBelowScore: 15,
    autoPauseOnSustainedReversal: true,
    recoveryPolicyKey: "recovery-mode",
  },
  projection: {
    model: ProjectionModel.Linear,
    deceleration: 0.01,
    horizonDays: 300,
    confidenceFloor: 0.25,
  },
};

/** The small built-in template registry. */
export const PURSUIT_ARCHETYPES: Readonly<Record<string, PursuitArchetype>> = {
  [DailyPractice.meta.key]: DailyPractice,
  [SavingsTarget.meta.key]: SavingsTarget,
};

/** Alias used by hosts that register templates at startup. */
export const ARCHETYPE_REGISTRY = PURSUIT_ARCHETYPES;

/** Look up one template by key. */
export function archetypeByKey(key: string): PursuitArchetype | null {
  return PURSUIT_ARCHETYPES[key] ?? null;
}
