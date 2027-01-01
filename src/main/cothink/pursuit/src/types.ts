/**
 * Value vocabulary for the always-on pursuit loop: campaigns, distance
 * metrics, ideal states, stall signals, climb steps, policies, phases,
 * milestones, reversals, projections, and the session bridge.
 *
 * Everything here is pure data. Timestamps are inputs, never read from a
 * clock, so a campaign can be replayed and restored without surprises.
 */

import { sha256HexUtf8 } from "@co-think/contracts";

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Cognitive cost of a step, measured in spoons. */
export type Spoons = number;

/** Short deterministic fragment used for locally generated ids. */
export function stableHash(input: string): string {
  return sha256HexUtf8(input).slice(0, 12);
}

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

export type CampaignId = string;
export type MetricId = string;
export type ClimbStepId = string;
export type MilestoneId = string;
export type PhaseId = string;
export type ResumeToken = string;

// ---------------------------------------------------------------------------
// Blast radius — how far a climb step may reach
// ---------------------------------------------------------------------------

export const BlastRadius = {
  /** Reading, observing, drafting — touches nothing outside the engine. */
  ReadOnly: "read_only",
  /** Writes inside the user's own space: notes, plans, drafts. */
  WriteLocal: "write_local",
  /** Writes to the outside world: messages sent, payments, publish actions. */
  WriteExternal: "write_external",
} as const;

export type BlastRadiusValue = (typeof BlastRadius)[keyof typeof BlastRadius];

/** Rank of a blast radius on the caution ladder (higher = farther reaching). */
export function blastRank(radius: BlastRadiusValue): number {
  switch (radius) {
    case BlastRadius.ReadOnly:
      return 0;
    case BlastRadius.WriteLocal:
      return 1;
    case BlastRadius.WriteExternal:
      return 2;
  }
}

/** True when `radius` stays within `ceiling`. */
export function withinBlastCeiling(radius: BlastRadiusValue, ceiling: BlastRadiusValue): boolean {
  return blastRank(radius) <= blastRank(ceiling);
}

// ---------------------------------------------------------------------------
// Distance — metric families and readings
// ---------------------------------------------------------------------------

export const MetricFamily = {
  /** Accumulating quantity: words written, dollars saved, kilometers run. */
  Counter: "counter",
  /** Proportion already in 0..1 form (or a raw ratio normalized by target). */
  Ratio: "ratio",
  /** Consecutive units (usually days) without a break. */
  Streak: "streak",
  /** Discrete ladder of numbered levels, 0..targetLevel. */
  Level: "level",
  /** Fixed set of named items, each done or not done. */
  Checklist: "checklist",
  /** Value that must stay inside a band; distance grows outside the band. */
  Range: "range",
} as const;

export type MetricFamilyValue = (typeof MetricFamily)[keyof typeof MetricFamily];

export const MetricDirection = {
  /** Progress means the raw value grows toward target. */
  Grow: "grow",
  /** Progress means the raw value shrinks toward target (debt, pain, clutter). */
  Shrink: "shrink",
} as const;

export type MetricDirectionValue = (typeof MetricDirection)[keyof typeof MetricDirection];

/** One measurable dimension of an ideal state. */
export interface DistanceMetric {
  readonly id: MetricId;
  readonly name: string;
  readonly unit: string;
  readonly family: MetricFamilyValue;
  readonly direction: MetricDirectionValue;
  readonly baseline: number;
  readonly target: number;
  readonly weight: number;
  readonly checklist?: readonly string[];
  readonly band?: { readonly lo: number; readonly hi: number };
  /** Fraction of the metric span that still counts as "at ideal". */
  readonly tolerance: number;
  /** Aggregate-score floor for this metric below which it is in reversal. */
  readonly reversalFloor: number;
  readonly description: string;
}

/** One observation of one metric, sensed from the world. */
export interface MetricObservation {
  readonly metricId: MetricId;
  readonly at: EpochMs;
  readonly value: number;
  /** How many checklist items are done (checklist family only). */
  readonly doneItems?: readonly string[];
}

/** A normalized reading of one metric against its baseline/target frame. */
export interface DistanceReading {
  readonly at: EpochMs;
  readonly metricId: MetricId;
  readonly normalized: number;
  readonly raw: number;
}

export const DistanceGrade = {
  Far: "far",
  Closing: "closing",
  Near: "near",
  AtIdeal: "at-ideal",
} as const;

export type DistanceGradeValue = (typeof DistanceGrade)[keyof typeof DistanceGrade];

/** The aggregate score for one tick, 0..100 plus its grade. */
export interface DistanceScore {
  readonly at: EpochMs;
  readonly score: number;
  readonly grade: DistanceGradeValue;
}

/** Map a 0..100 score to its grade. */
export function distanceGrade(score: number): DistanceGradeValue {
  if (score >= 92) return DistanceGrade.AtIdeal;
  if (score >= 70) return DistanceGrade.Near;
  if (score >= 35) return DistanceGrade.Closing;
  return DistanceGrade.Far;
}

// ---------------------------------------------------------------------------
// Ideal state
// ---------------------------------------------------------------------------

/** The ideal-state half of a reusable template, before campaign specialization. */
export interface IdealState {
  /** Second-person ideal statement. */
  readonly statement: string;
  /** Aggregate score at or above which the ideal is held. */
  readonly holdThreshold: number;
  /** Aggregate score below which the campaign is in reversal territory. */
  readonly reversalFloor: number;
  /** Phase id to metric id to native-unit target inside that phase. */
  readonly phaseTargets: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Concrete ways the host can verify arrival with evidence. */
  readonly verification: readonly string[];
}

// ---------------------------------------------------------------------------
// Stalls
// ---------------------------------------------------------------------------

export const StallGrade = {
  None: "none",
  Watch: "watch",
  Warn: "warn",
  Stalled: "stalled",
  Reversed: "reversed",
} as const;

export type StallGradeValue = (typeof StallGrade)[keyof typeof StallGrade];

export const StallKind = {
  Plateau: "plateau",
  Regression: "regression",
  Oscillation: "oscillation",
  VelocityLoss: "velocity-loss",
} as const;

export type StallKindValue = (typeof StallKind)[keyof typeof StallKind];

export const StallReason = {
  FlatReadings: "flat-readings",
  Drop: "drop",
  BackAndForth: "back-and-forth",
  SlowClimb: "slow-climb",
} as const;

export type StallReasonValue = (typeof StallReason)[keyof typeof StallReason];

/** One detected stall, with its evidence. */
export interface StallSignal {
  readonly kind: StallKindValue;
  readonly grade: StallGradeValue;
  readonly reason: StallReasonValue;
  readonly evidence: string;
  readonly firstAt: EpochMs;
  readonly lastAt: EpochMs;
}

/** Thresholds that decide when wobble becomes a stall. */
export interface StallThresholds {
  readonly plateauEpsilon: number;
  readonly plateauReadings: number;
  readonly regressionDrop: number;
  readonly oscillationSwings: number;
  readonly oscillationSpan: number;
  readonly velocityFloor: number;
  readonly patienceTicks: number;
}

export const DEFAULT_STALL_THRESHOLDS: StallThresholds = {
  plateauEpsilon: 0.01,
  plateauReadings: 4,
  regressionDrop: 0.04,
  oscillationSwings: 4,
  oscillationSpan: 8,
  velocityFloor: 0.005,
  patienceTicks: 6,
};

// ---------------------------------------------------------------------------
// Projection — where the current line leads
// ---------------------------------------------------------------------------

export const ProjectionModel = {
  Linear: "linear",
  Decelerating: "decelerating",
} as const;

export type ProjectionModelValue = (typeof ProjectionModel)[keyof typeof ProjectionModel];

/** An extrapolation of one line into the future. */
export interface Projection {
  readonly model: ProjectionModelValue;
  readonly etaAt: EpochMs | null;
  readonly confidence: number;
  readonly horizonDays: number;
}

// ---------------------------------------------------------------------------
// Climb steps and plans
// ---------------------------------------------------------------------------

/** One micro-step in the climb menu of a template. */
export interface ClimbStep {
  readonly id: ClimbStepId;
  readonly title: string;
  readonly detail: string;
  readonly spoonCost: Spoons;
  readonly blastRadius: BlastRadiusValue;
  readonly requiresPrompt: boolean;
  readonly phases: readonly PhaseId[];
  readonly expectedDelta: Readonly<Record<string, number>>;
  readonly prerequisites: readonly ClimbStepId[];
  readonly reversible: boolean;
  readonly shrinkable: boolean;
  readonly tags: readonly string[];
}

/** A menu step as planned into a tick. */
export interface PlannedStep {
  readonly step: ClimbStep;
  readonly spoonCost: Spoons;
  readonly shrunk: boolean;
  readonly reason: string;
}

/** A menu step the planner considered and rejected. */
export interface SkippedStep {
  readonly stepId: ClimbStepId;
  readonly title: string;
  readonly reason: string;
}

/** The climb plan for one tick. */
export interface ClimbPlan {
  readonly tickAt: EpochMs;
  readonly steps: readonly PlannedStep[];
  readonly skipped: readonly SkippedStep[];
  readonly spoonBudget: Spoons;
  readonly blastCeiling: BlastRadiusValue;
  readonly policyKey: string;
  readonly reasons: readonly string[];
}

// ---------------------------------------------------------------------------
// Policy — per-tick pacing knobs
// ---------------------------------------------------------------------------

export interface PursuitPolicy {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly maxStepsPerTick: number;
  readonly spoonCapPerTick: Spoons;
  readonly blastCeiling: BlastRadiusValue;
  readonly stallPatienceTicks: number;
  readonly shrinkFloor: Spoons;
  readonly allowPromptSteps: boolean;
  readonly promptBudgetPerTick: number;
  readonly tickCadenceHintMs: number;
  readonly escalationLadder: readonly string[];
}

// ---------------------------------------------------------------------------
// Phases and milestones
// ---------------------------------------------------------------------------

export interface PhaseSpec {
  readonly id: PhaseId;
  readonly name: string;
  readonly focus: string;
  readonly entryProgress: number;
  readonly exitProgress: number;
  readonly stabilityTicksRequired: number;
  readonly stallThresholds: StallThresholds;
  readonly intensity: number;
}

export interface MilestoneTemplate {
  readonly id: MilestoneId;
  readonly title: string;
  readonly threshold: number;
  readonly phase: PhaseId;
  readonly proof: string;
}

export interface Milestone {
  readonly id: MilestoneId;
  readonly title: string;
  readonly threshold: number;
  readonly phase: PhaseId;
  readonly proof: string;
  readonly reached: boolean;
  readonly reachedAt?: EpochMs;
  readonly celebrated: boolean;
  readonly celebratedAt?: EpochMs;
}

// ---------------------------------------------------------------------------
// Backplanning — reasoning backward from a deadline
// ---------------------------------------------------------------------------

export const BackplanVerdict = {
  Feasible: "feasible",
  Tight: "tight",
  Infeasible: "infeasible",
} as const;

export type BackplanVerdictValue = (typeof BackplanVerdict)[keyof typeof BackplanVerdict];

export interface BackplanCheckpoint {
  readonly atProgress: number;
  readonly shouldBeAt: number;
  readonly by: EpochMs;
}

export interface Backplan {
  readonly verdict: BackplanVerdictValue;
  readonly requiredVelocity: number;
  readonly checkpoints: readonly BackplanCheckpoint[];
  readonly rationale: string;
}

// ---------------------------------------------------------------------------
// Reversal policy
// ---------------------------------------------------------------------------

export interface ReversalPolicySpec {
  readonly key: string;
  readonly strategy: "restore-baseline" | "protect-gains" | "damage-control";
  readonly triggerTicks: number;
  readonly protectiveSteps: readonly string[];
  readonly consultUserBelowScore: number;
  readonly autoPauseOnSustainedReversal: boolean;
  readonly recoveryPolicyKey: string;
}

// ---------------------------------------------------------------------------
// Reusable pursuit templates
// ---------------------------------------------------------------------------

export const EnergyProfile = {
  Steady: "steady",
  FrontLoaded: "front_loaded",
  BackLoaded: "back_loaded",
  Seasonal: "seasonal",
} as const;

export type EnergyProfileValue = (typeof EnergyProfile)[keyof typeof EnergyProfile];

export interface ArchetypeMeta {
  readonly key: string;
  readonly name: string;
  readonly domain: string;
  readonly description: string;
  readonly narrative: string;
  readonly typicalDurationDays: number;
  readonly energyProfile: EnergyProfileValue;
  readonly dailySpoonDemand: number;
}

export interface StallThresholdProfile {
  readonly defaults: StallThresholds;
  readonly perPhase: Readonly<Record<string, StallThresholds>>;
}

export interface PursuitArchetype {
  readonly meta: ArchetypeMeta;
  readonly metrics: readonly DistanceMetric[];
  readonly idealState: IdealState;
  readonly phases: readonly PhaseSpec[];
  readonly stallThresholds: StallThresholdProfile;
  readonly climbMenu: readonly ClimbStep[];
  readonly milestones: readonly MilestoneTemplate[];
  readonly reversal: ReversalPolicySpec;
  readonly projection: {
    readonly model: ProjectionModelValue;
    readonly deceleration: number;
    readonly horizonDays: number;
    readonly confidenceFloor: number;
  };
}

// ---------------------------------------------------------------------------
// World input, actions, events
// ---------------------------------------------------------------------------

export interface WorldInput {
  readonly at: EpochMs;
  readonly availableSpoons: Spoons;
  readonly userReachable: boolean;
  readonly deadlinePressure: number;
  readonly worldEvents: readonly string[];
}

export const PursuitActionKind = {
  PlanStep: "plan-step",
  AskUser: "ask-user",
  Celebrate: "celebrate",
  LogEvent: "log-event",
  PauseCampaign: "pause-campaign",
} as const;

export type PursuitActionKindValue = (typeof PursuitActionKind)[keyof typeof PursuitActionKind];

export interface PursuitAction {
  readonly kind: PursuitActionKindValue;
  readonly campaignId: CampaignId;
  readonly at: EpochMs;
  readonly title: string;
  readonly detail: string;
  readonly spoonCost: Spoons;
  readonly blastRadius: BlastRadiusValue;
}

export const PursuitEventKind = {
  CampaignStarted: "campaign-started",
  PhaseEntered: "phase-entered",
  MilestoneReached: "milestone-reached",
  IdealHeld: "ideal-held",
  StallDetected: "stall-detected",
  ReversalTriggered: "reversal-triggered",
  RecoveryEngaged: "recovery-engaged",
} as const;

export type PursuitEventKindValue = (typeof PursuitEventKind)[keyof typeof PursuitEventKind];

export interface PursuitEvent {
  readonly kind: PursuitEventKindValue;
  readonly campaignId: CampaignId;
  readonly at: EpochMs;
  readonly note: string;
}

export const CampaignLogKind = {
  Info: "info",
  Tick: "tick",
  Reading: "reading",
  Plan: "plan",
  Outcome: "outcome",
  Reversal: "reversal",
} as const;

export type CampaignLogKindValue = (typeof CampaignLogKind)[keyof typeof CampaignLogKind];

export interface CampaignLogEntry {
  readonly at: EpochMs;
  readonly kind: CampaignLogKindValue;
  readonly text: string;
}

export const StepOutcomeKind = {
  Landed: "landed",
  Shrunk: "shrunk",
  Skipped: "skipped",
  Failed: "failed",
} as const;

export type StepOutcomeKindValue = (typeof StepOutcomeKind)[keyof typeof StepOutcomeKind];

export interface StepOutcomeRecord {
  readonly stepId: ClimbStepId;
  readonly title: string;
  readonly outcome: StepOutcomeKindValue;
  readonly at: EpochMs;
  readonly note: string;
}

export interface EnergyLedgerEntry {
  readonly at: EpochMs;
  readonly planned: Spoons;
  readonly available: Spoons;
  readonly verdict: "fit" | "shrunk" | "empty";
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

export const CampaignStatus = {
  Draft: "draft",
  Active: "active",
  Paused: "paused",
  Completed: "completed",
  Retired: "retired",
} as const;

export type CampaignStatusValue = (typeof CampaignStatus)[keyof typeof CampaignStatus];

export interface PursuitGoal {
  readonly title: string;
  readonly statement: string;
  readonly deadline?: EpochMs;
}

export interface PursuitCampaign {
  readonly id: CampaignId;
  readonly goal: PursuitGoal;
  readonly archetypeKey: string;
  readonly policyKey: string;
  readonly status: CampaignStatusValue;
  readonly startedAt: EpochMs;
  readonly phaseId: PhaseId;
  readonly phaseEnteredAt: EpochMs;
  readonly stabilityTicks: number;
  readonly milestones: readonly Milestone[];
  readonly readingHistory: readonly DistanceReading[];
  readonly scoreHistory: readonly DistanceScore[];
  readonly log: readonly CampaignLogEntry[];
  readonly landedSteps: readonly ClimbStepId[];
  readonly stepOutcomes: readonly StepOutcomeRecord[];
  readonly energyLedger: readonly EnergyLedgerEntry[];
  readonly activeStalls: readonly StallSignal[];
  readonly ticks: number;
  readonly stepsLanded: number;
  readonly lastTickAt?: EpochMs;
  readonly pauseReason?: string;
}

export interface PursuitTick {
  readonly campaignId: CampaignId;
  readonly at: EpochMs;
  readonly score: number;
  readonly grade: DistanceGradeValue;
  readonly stalls: readonly StallSignal[];
  readonly plan: ClimbPlan | null;
}

export interface PursuitTickReport {
  readonly tick: PursuitTick;
  readonly actions: readonly PursuitAction[];
  readonly events: readonly PursuitEvent[];
}

export interface PursuitState {
  readonly campaigns: readonly PursuitCampaign[];
  readonly tickCounter: number;
  readonly lastTickAt?: EpochMs;
  readonly policyOverrides: Readonly<Record<string, string>>;
}

export interface PursuitDiagnostics {
  readonly campaigns: number;
  readonly active: number;
  readonly paused: number;
  readonly completed: number;
  readonly retired: number;
  readonly totalTicks: number;
  readonly totalStepsLanded: number;
  readonly campaignsStalled: number;
  readonly campaignsReversed: number;
}

export interface CampaignAwayNote {
  readonly campaignId: CampaignId;
  readonly title: string;
  readonly moved: string;
  readonly stalled: string;
  readonly openLoop: string;
}

export interface AwaySummary {
  readonly since: EpochMs;
  readonly now: EpochMs;
  readonly notes: readonly CampaignAwayNote[];
  readonly headline: string;
}

export interface SessionBridge {
  readonly frozenAt: EpochMs;
  readonly state: PursuitState;
  readonly resumeToken: ResumeToken;
}
