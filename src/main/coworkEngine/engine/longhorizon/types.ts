// Local contracts, vocabularies and frozen defaults for the long-horizon module.
//
// The Result envelope re-pins the shared error channel onto DomainError. The
// algorithms here operate on plain records; clocks and identifier allocation
// stay with the caller.

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

/** Result envelope whose error channel defaults to DomainError. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';

/** Wall-clock milliseconds since the epoch. */
export type Millis = number;

/** A JSON-safe object. */
export type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------------- */
/* Vocabularies                                                               */
/* ------------------------------------------------------------------------- */

/** Lifecycle of a horizon wrapper. */
export type LhMissionStatus = 'active' | 'paused' | 'completed' | 'failed';

/** What executes a node in the dependency graph. */
export type LhTaskKind = 'run' | 'reason' | 'human' | 'reflection';

/** Planning-level node status; derived statuses come from the graph. */
export type LhTaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'blocked'
  | 'waiting_human'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'cancelled';

/** Urgency of a decision ticket. */
export type LhHandoffUrgency = 'normal' | 'urgent';

/** Lifecycle of a decision ticket. */
export type LhHandoffStatus = 'open' | 'resolved' | 'expired';

/** The deterministic drift checks. */
export type LhDriftKind = 'horizon_overrun' | 'stale_task' | 'dependency_starvation' | 'handoff_expiry';

/** Drift finding severity. */
export type LhDriftSeverity = 'low' | 'medium' | 'high';

/** Proposal-only recovery interventions. */
export type LhRecoveryAction =
  | 'retry_with_backoff'
  | 'decompose'
  | 'human_escalation'
  | 'skip_with_rationale';

export const LH_MISSION_STATUSES: readonly LhMissionStatus[] = Object.freeze([
  'active',
  'paused',
  'completed',
  'failed',
]);

export const LH_TASK_KINDS: readonly LhTaskKind[] = Object.freeze([
  'run',
  'reason',
  'human',
  'reflection',
]);

export const LH_TASK_STATUSES: readonly LhTaskStatus[] = Object.freeze([
  'pending',
  'ready',
  'running',
  'blocked',
  'waiting_human',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
]);

export const LH_TERMINAL_TASK_STATUSES: readonly LhTaskStatus[] = Object.freeze([
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
]);

export const LH_ALIVE_TASK_STATUSES: readonly LhTaskStatus[] = Object.freeze([
  'pending',
  'ready',
  'running',
  'blocked',
  'waiting_human',
]);

export const LH_HANDOFF_STATUSES: readonly LhHandoffStatus[] = Object.freeze([
  'open',
  'resolved',
  'expired',
]);

export const LH_DRIFT_KINDS: readonly LhDriftKind[] = Object.freeze([
  'horizon_overrun',
  'stale_task',
  'dependency_starvation',
  'handoff_expiry',
]);

export const LH_RECOVERY_ACTIONS: readonly LhRecoveryAction[] = Object.freeze([
  'retry_with_backoff',
  'decompose',
  'human_escalation',
  'skip_with_rationale',
]);

/* ------------------------------------------------------------------------- */
/* Frozen defaults                                                            */
/* ------------------------------------------------------------------------- */

/** Milliseconds in one day. */
export const MS_PER_DAY = 86_400_000;

/** Default interval cadence for a single evaluation pass. */
export const LONGHORIZON_TICK_MS = 60_000;
export const DEFAULT_MISSION_CADENCE_MS = 60_000;
export const MIN_MISSION_CADENCE_MS = 1_000;
export const MAX_MISSION_CADENCE_MS = 86_400_000;

export const MIN_HORIZON_DAYS = 1;
export const MAX_HORIZON_DAYS = 365;

/** No status change for this long marks an alive node stale (48h). */
export const DEFAULT_STALENESS_MS = 48 * 3_600_000;
/** Blocked longer than this marks a node starved (24h). */
export const DEFAULT_STARVATION_MS = 24 * 3_600_000;
/** Open decision tickets expire after this long (48h). */
export const DEFAULT_HANDOFF_TTL_MS = 48 * 3_600_000;
export const MIN_HANDOFF_TTL_MS = 1_000;
export const MAX_HANDOFF_TTL_MS = 30 * 86_400_000;

/** Title prefix for injected review nodes. */
export const COURSE_CORRECTION_PREFIX = 'Course correction review for ';
/** Re-arm backoff: attempt n waits n squared times this base. */
export const RETRY_BACKOFF_BASE_MS = 5 * 60_000;
/** Hard cap on dependency edges per node. */
export const MAX_DEPENDENCIES = 64;
/** Retry ceiling used by recovery proposals. */
export const RECOVERY_RETRY_ATTEMPT_CEILING = 3;
/** Decompose is proposed only above this progress percent. */
export const DECOMPOSE_PROGRESS_THRESHOLD = 30;

/** Estimated minutes per recovery action. */
export const RECOVERY_EST_MINUTES: Readonly<Record<LhRecoveryAction, number>> = Object.freeze({
  retry_with_backoff: 15,
  decompose: 45,
  human_escalation: 60,
  skip_with_rationale: 2,
});

/** Default drift thresholds, frozen once at module construction. */
export interface DriftThresholds {
  readonly stalenessMs: number;
  readonly starvationMs: number;
  readonly handoffTtlMs: number;
}

/** Frozen drift thresholds built from the module defaults. */
export const DEFAULT_DRIFT_THRESHOLDS: Readonly<DriftThresholds> = Object.freeze({
  stalenessMs: DEFAULT_STALENESS_MS,
  starvationMs: DEFAULT_STARVATION_MS,
  handoffTtlMs: DEFAULT_HANDOFF_TTL_MS,
});

/* ------------------------------------------------------------------------- */
/* Records                                                                   */
/* ------------------------------------------------------------------------- */

/** One horizon wrapper around a referenced execution. */
export interface LhMission {
  readonly id: string;
  readonly title: string;
  readonly status: LhMissionStatus;
  readonly linkedMissionId: string | null;
  readonly horizonDays: number;
  readonly horizonStartAt: Millis;
  readonly horizonEndAt: Millis;
  readonly cadenceMs: number;
  readonly lastEvaluatedAt: Millis;
  readonly progress: number;
  readonly contextBrief: string;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
}

/** One node of the mission dependency graph. */
export interface LhTask {
  readonly id: string;
  readonly missionId: string;
  readonly title: string;
  readonly description: string;
  readonly status: LhTaskStatus;
  readonly kind: LhTaskKind;
  readonly dependsOn: readonly string[];
  readonly payload: JsonObject;
  readonly result: JsonObject;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly scheduledFor: Millis | null;
  readonly startedAt: Millis | null;
  readonly finishedAt: Millis | null;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
}

/** One decision ticket; expiry marks the ask stale, never the work. */
export interface LhHandoff {
  readonly id: string;
  readonly missionId: string;
  readonly taskId: string | null;
  readonly question: string;
  readonly options: readonly string[];
  readonly context: string;
  readonly urgency: LhHandoffUrgency;
  readonly status: LhHandoffStatus;
  readonly escalationNote: string | null;
  readonly answer: string | null;
  readonly expiresAt: Millis;
  readonly resolvedAt: Millis | null;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
}

/** One deterministic drift finding. */
export interface LhDriftFinding {
  readonly id: string;
  readonly kind: LhDriftKind;
  readonly severity: LhDriftSeverity;
  readonly missionId: string;
  readonly taskId: string | null;
  readonly handoffId: string | null;
  readonly detail: string;
  readonly evidence: JsonObject;
  readonly detectedAt: Millis;
}

/** One proposed intervention for a node. */
export interface LhRecoveryStep {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly action: LhRecoveryAction;
  readonly rationale: string;
  readonly estMinutes: number;
  readonly subtaskTitles?: readonly string[];
  readonly question?: string;
}

/** A full proposal for one mission. */
export interface LhRecoveryPlan {
  readonly id: string;
  readonly missionId: string;
  readonly status: 'proposed';
  readonly steps: readonly LhRecoveryStep[];
  readonly estMinutes: number;
  readonly requiresHuman: boolean;
  readonly generatedAt: Millis;
}

/** Structural snapshot of one dependency graph. */
export interface LhTaskGraphView {
  readonly missionId: string;
  readonly nodes: readonly LhTask[];
  readonly edges: readonly { readonly from: string; readonly to: string }[];
  readonly topologicalOrder: readonly string[];
  readonly depth: number;
  readonly cycles: readonly string[];
}

/** Counters for one evaluation pass. */
export interface LhTickSummary {
  readonly at: Millis;
  readonly missionsScanned: number;
  readonly missionsEvaluated: number;
  readonly woken: number;
  readonly promoted: number;
  readonly blocked: number;
  readonly driftFindings: number;
  readonly handoffsExpired: number;
  readonly courseCorrections: number;
  readonly completed: number;
  readonly skipped: boolean;
}

/** Module-wide counters. */
export interface LonghorizonStats {
  readonly missions: number;
  readonly missionsActive: number;
  readonly tasks: number;
  readonly tasksByStatus: Readonly<Record<LhTaskStatus, number>>;
  readonly dependencies: number;
  readonly handoffsOpen: number;
  readonly handoffsResolved: number;
  readonly handoffsExpired: number;
  readonly reflections: number;
  readonly driftFindings: number;
  readonly recoveries: number;
  readonly ticks: number;
  readonly lastTickAt: Millis | null;
  readonly tickLoopActive: boolean;
}

/** Filter for mission listings. */
export interface LhMissionFilter {
  readonly status?: LhMissionStatus;
  readonly linkedMissionId?: string;
}

/** Input to create a mission wrapper. */
export interface LhMissionCreateInput {
  readonly title: string;
  readonly horizonDays: number;
  readonly cadenceMs?: number;
  readonly linkedMissionId?: string;
  readonly contextBrief?: string;
}

/** Input to add a node. */
export interface LhTaskCreateInput {
  readonly missionId: string;
  readonly title: string;
  readonly description?: string;
  readonly kind?: LhTaskKind;
  readonly dependsOn?: readonly string[];
  readonly payload?: JsonObject;
  readonly scheduledFor?: Millis;
  readonly maxAttempts?: number;
}

/** Input to open a decision ticket. */
export interface LhHandoffCreateInput {
  readonly missionId: string;
  readonly taskId?: string;
  readonly question: string;
  readonly options?: readonly string[];
  readonly context?: string;
  readonly urgency?: LhHandoffUrgency;
  readonly ttlMs?: number;
}

/** Input to the deterministic planner. */
export interface LhPlanInput {
  readonly goal: string;
  readonly title?: string;
  readonly horizonDays?: number;
  readonly cadenceMs?: number;
}

/** Result of the deterministic planner. */
export interface LhPlanResult {
  readonly mission: LhMission;
  readonly tasks: readonly LhTask[];
  readonly topologicalOrder: readonly string[];
}
