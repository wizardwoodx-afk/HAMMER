/**
 * Shared Type Foundation
 *
 * Every subsystem of the engine converges on the small set of
 * primitives defined in this module: identifiers, timestamps, results,
 * priorities, energy accounting, and the universal envelope types that
 * flow across the internal event bus.
 *
 * Design rules kept throughout the engine:
 *  1. No subsystem may throw across a boundary — boundaries return Result.
 *  2. Every unit of work carries an energy cost estimate (spoons).
 *  3. Every record is addressable by a stable string id.
 *  4. Wall-clock knowledge lives in timestamps; logical ordering lives in
 *     monotonic sequence numbers so replay never depends on clock skew.
 */

// ---------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------

/** Branded identifier for a user profile. */
export type UserId = string & { readonly __brand: 'UserId' };

/** Branded identifier for a session with the engine. */
export type SessionId = string & { readonly __brand: 'SessionId' };

/** Branded identifier for a single unit of planned work. */
export type TaskId = string & { readonly __brand: 'TaskId' };

/** Branded identifier for a goal (long-running objective). */
export type GoalId = string & { readonly __brand: 'GoalId' };

/** Branded identifier for a memory record. */
export type MemoryId = string & { readonly __brand: 'MemoryId' };

/** Branded identifier for an agent participant. */
export type AgentId = string & { readonly __brand: 'AgentId' };

/** Branded identifier for a tool invocation. */
export type ToolCallId = string & { readonly __brand: 'ToolCallId' };

/** Branded identifier for an approval request. */
export type ApprovalId = string & { readonly __brand: 'ApprovalId' };

/** Branded identifier for a capture bundle (a day of life context). */
export type CaptureId = string & { readonly __brand: 'CaptureId' };

/** Branded identifier for a self-improvement experiment. */
export type ExperimentId = string & { readonly __brand: 'ExperimentId' };

/** Any branded identifier, useful for generic registries. */
export type AnyId = string & { readonly __brand: 'AnyId' };

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

/**
 * Engine timestamps are milliseconds since the UNIX epoch. We keep the type
 * alias distinct from `number` so time arithmetic stays auditable.
 */
export type EpochMs = number;

/** Monotonic sequence number; strictly increasing within one process run. */
export type Sequence = number;

/** ISO-8601 date string in engine canonical form (UTC, Z suffix). */
export type IsoTimestamp = string;

/** A bounded time interval on the wall clock. */
export interface TimeInterval {
  readonly start: EpochMs;
  readonly end: EpochMs;
}

/** Returns true when `t` falls inside `window` (inclusive start, exclusive end). */
export function withinWindow(t: EpochMs, window: TimeInterval): boolean {
  return t >= window.start && t < window.end;
}

/** Duration of a window in milliseconds. */
export function windowDurationMs(window: TimeInterval): number {
  return Math.max(0, window.end - window.start);
}

/** Milliseconds in one hour, exposed for readable arithmetic. */
export const HOUR_MS = 3_600_000;

/** Milliseconds in one minute. */
export const MINUTE_MS = 60_000;

/** Milliseconds in one day. */
export const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Results — the boundary type
// ---------------------------------------------------------------------------

/** Successful branch of a Result. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** Failed branch of a Result. */
export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}

/** A Result is either Ok or Err; never both, never neither. */
export type Result<T, E = EngineError> = Ok<T> | Err<E>;

/** Construct a success result. */
export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

/** Construct a failure result. */
export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}

/** Wrap a possibly-throwing thunk into a Result. */
export function attempt<T>(fn: () => T, toError: (raw: unknown) => EngineError): Result<T> {
  try {
    return ok(fn());
  } catch (raw) {
    return err(toError(raw));
  }
}

/** Map the success channel of a result, leaving errors untouched. */
export function mapResult<T, U, E>(r: Result<T, E>, f: (value: T) => U): Result<U, E> {
  return r.ok ? ok(f(r.value)) : r;
}

/** Chain a fallible continuation onto a result. */
export function flatMapResult<T, U, E>(
  r: Result<T, E>,
  f: (value: T) => Result<U, E>,
): Result<U, E> {
  return r.ok ? f(r.value) : r;
}

/** Unwrap a result, returning a fallback when it is an error. */
export function unwrapOr<T, E>(r: Result<T, E>, fallback: T): T {
  return r.ok ? r.value : fallback;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Coarse error families used across the engine. */
export const ErrorCode = {
  NotFound: 'NOT_FOUND',
  InvalidInput: 'INVALID_INPUT',
  PermissionDenied: 'PERMISSION_DENIED',
  BudgetExceeded: 'BUDGET_EXCEEDED',
  Timeout: 'TIMEOUT',
  Conflict: 'CONFLICT',
  Unavailable: 'UNAVAILABLE',
  Cancelled: 'CANCELLED',
  Exhausted: 'RETRY_EXHAUSTED',
  Internal: 'INTERNAL',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Universal engine error shape. */
export interface EngineError {
  readonly code: ErrorCodeValue;
  readonly message: string;
  readonly subsystem: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly at: IsoTimestamp;
}

/** Build an EngineError with a canonical timestamp. */
export function engineError(
  subsystem: string,
  code: ErrorCodeValue,
  message: string,
  details?: Record<string, unknown>,
): EngineError {
  return {
    code,
    message,
    subsystem,
    details,
    at: new Date().toISOString(),
  };
}

/** Normalize an unknown thrown value into an EngineError. */
export function toEngineError(subsystem: string, raw: unknown): EngineError {
  if (raw instanceof Error) {
    return engineError(subsystem, ErrorCode.Internal, raw.message, {
      name: raw.name,
    });
  }
  return engineError(subsystem, ErrorCode.Internal, String(raw));
}

// ---------------------------------------------------------------------------
// Priority and urgency
// ---------------------------------------------------------------------------

/** Five-level priority ladder. Lower numeric value = more urgent. */
export const Priority = {
  Critical: 1,
  High: 2,
  Medium: 3,
  Low: 4,
  Background: 5,
} as const;

export type PriorityValue = (typeof Priority)[keyof typeof Priority];

/** Human label for a priority value. */
export function priorityLabel(p: PriorityValue): string {
  switch (p) {
    case Priority.Critical:
      return 'critical';
    case Priority.High:
      return 'high';
    case Priority.Medium:
      return 'medium';
    case Priority.Low:
      return 'low';
    case Priority.Background:
      return 'background';
  }
}

/** Parse a priority label back to its numeric value. */
export function parsePriority(label: string): PriorityValue | null {
  switch (label.toLowerCase()) {
    case 'critical':
      return Priority.Critical;
    case 'high':
      return Priority.High;
    case 'medium':
      return Priority.Medium;
    case 'low':
      return Priority.Low;
    case 'background':
      return Priority.Background;
    default:
      return null;
  }
}

/** Compare two priorities for sorting (urgent first). */
export function priorityCompare(a: PriorityValue, b: PriorityValue): number {
  return a - b;
}

// ---------------------------------------------------------------------------
// Energy accounting — the spoons model
// ---------------------------------------------------------------------------

/**
 * Cognitive cost measured in "spoons". One spoon is roughly the energy of a
 * focused 45-minute work block for a rested adult. Tasks cost 1–3 spoons;
 * daily budgets are derived from physiological signals.
 */
export type Spoons = number;

/** Minimum spoon cost any actionable task can carry. */
export const MIN_TASK_SPOONS = 1;

/** Maximum spoon cost any single task may carry. */
export const MAX_TASK_SPOONS = 3;

/** Baseline daily budget for a rested, healthy adult. */
export const BASELINE_DAILY_SPOONS = 12;

/** Clamp a spoon value into the legal task range. */
export function clampTaskSpoons(spoons: number): Spoons {
  if (!Number.isFinite(spoons)) return MIN_TASK_SPOONS;
  return Math.min(MAX_TASK_SPOONS, Math.max(MIN_TASK_SPOONS, Math.round(spoons)));
}

/** Cognitive load classification used by the energy engine. */
export const CognitiveLoad = {
  /** Deep, novel, heavy work — derivations, writing, design. */
  Heavy: 'heavy',
  /** Moderate engagement — email triage with decisions, planning. */
  Medium: 'medium',
  /** Light admin — filing, tagging, short replies. */
  Light: 'light',
  /** Near-passive — review, skim, listen. */
  Passive: 'passive',
} as const;

export type CognitiveLoadValue = (typeof CognitiveLoad)[keyof typeof CognitiveLoad];

/** Default spoon cost per cognitive load class. */
export const LOAD_SPOON_COST: Readonly<Record<CognitiveLoadValue, Spoons>> = {
  heavy: 3,
  medium: 2,
  light: 1,
  passive: 0.5,
};

/** Inverse lookup: which load class does a spoon cost belong to. */
export function loadClassForSpoons(spoons: Spoons): CognitiveLoadValue {
  if (spoons >= 2.5) return CognitiveLoad.Heavy;
  if (spoons >= 1.5) return CognitiveLoad.Medium;
  if (spoons >= 0.75) return CognitiveLoad.Light;
  return CognitiveLoad.Passive;
}

// ---------------------------------------------------------------------------
// Physiological signals (input to the energy engine)
// ---------------------------------------------------------------------------

/** Source a physiological signal may come from. */
export const SignalSource = {
  Sleep: 'sleep',
  HeartRate: 'heart_rate',
  Activity: 'activity',
  Steps: 'steps',
  SelfReport: 'self_report',
  Calendar: 'calendar',
  ScreenTime: 'screen_time',
  Weather: 'weather',
  Nutrition: 'nutrition',
} as const;

export type SignalSourceValue = (typeof SignalSource)[keyof typeof SignalSource];

/** One observed physiological sample. */
export interface SignalSample {
  readonly source: SignalSourceValue;
  /** Normalized 0..1 confidence in the sample. */
  readonly confidence: number;
  /** Observed value in the source's native unit. */
  readonly value: number;
  /** Unit label, e.g. "hours", "bpm", "steps". */
  readonly unit: string;
  readonly observedAt: EpochMs;
}

/** Aggregated energy snapshot for a moment in time. */
export interface EnergySnapshot {
  readonly at: EpochMs;
  /** Estimated spoons currently available. */
  readonly availableSpoons: Spoons;
  /** 0..1 confidence in the estimate. */
  readonly confidence: number;
  /** Which signals contributed. */
  readonly contributors: readonly SignalSourceValue[];
  /** Trend versus previous snapshot: positive = recovering. */
  readonly trend: number;
  /** Narrative summary, e.g. "running on 4h sleep — protect the morning". */
  readonly narrative: string;
}

// ---------------------------------------------------------------------------
// Tasks and plans
// ---------------------------------------------------------------------------

/** Lifecycle states of a task inside the engine. */
export const TaskState = {
  Proposed: 'proposed',
  Scheduled: 'scheduled',
  Active: 'active',
  Blocked: 'blocked',
  Done: 'done',
  Dropped: 'dropped',
  Deferred: 'deferred',
} as const;

export type TaskStateValue = (typeof TaskState)[keyof typeof TaskState];

/** The smallest unit of executable work. */
export interface Task {
  readonly id: TaskId;
  readonly title: string;
  readonly detail?: string;
  readonly goalId?: GoalId;
  readonly state: TaskStateValue;
  readonly priority: PriorityValue;
  /** Estimated spoon cost when executed under current energy. */
  readonly spoonCost: Spoons;
  readonly load: CognitiveLoadValue;
  readonly createdAt: EpochMs;
  readonly scheduledFor?: EpochMs;
  readonly deadline?: EpochMs;
  /** Child steps when the task has been decomposed. */
  readonly steps?: readonly TaskStep[];
  /** Free-form metadata bag; subsystems may stash annotations here. */
  readonly tags: readonly string[];
}

/** One decomposed step of a task. */
export interface TaskStep {
  readonly index: number;
  readonly title: string;
  readonly spoonCost: Spoons;
  readonly load: CognitiveLoadValue;
  readonly done: boolean;
}

/** A plan is an ordered, energy-balanced arrangement of tasks. */
export interface Plan {
  readonly id: string;
  readonly title: string;
  readonly tasks: readonly Task[];
  /** Total spoon cost of all scheduled tasks. */
  readonly totalSpoons: Spoons;
  readonly createdAt: EpochMs;
  readonly horizonStart: EpochMs;
  readonly horizonEnd: EpochMs;
  /** Balance verdict produced by the energy engine. */
  readonly energyVerdict: EnergyVerdict | null;
}

// ---------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------

/** A long-running objective the focus guardian protects. */
export interface Goal {
  readonly id: GoalId;
  readonly title: string;
  readonly description?: string;
  readonly createdAt: EpochMs;
  readonly targetDate?: EpochMs;
  /** 0..1 progress estimate. */
  readonly progress: number;
  /** How much focus the goal warrants per day, 0..1. */
  readonly focusWeight: number;
  readonly archived: boolean;
  readonly milestones: readonly Milestone[];
}

/** A named checkpoint inside a goal. */
export interface Milestone {
  readonly id: string;
  readonly title: string;
  readonly reached: boolean;
  readonly reachedAt?: EpochMs;
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

/** Memory record kinds the persistent life memory can hold. */
export const MemoryKind = {
  Episode: 'episode',
  Fact: 'fact',
  Preference: 'preference',
  Person: 'person',
  Place: 'place',
  Commitment: 'commitment',
  Insight: 'insight',
  Procedure: 'procedure',
} as const;

export type MemoryKindValue = (typeof MemoryKind)[keyof typeof MemoryKind];

/** A single persistent memory record. */
export interface MemoryRecord {
  readonly id: MemoryId;
  readonly kind: MemoryKindValue;
  readonly content: string;
  readonly createdAt: EpochMs;
  /** Salience 0..1 — decays over time unless reinforced. */
  readonly salience: number;
  /** Ids of records this one links to. */
  readonly links: readonly MemoryId[];
  /** Capture bundle this memory was extracted from, if any. */
  readonly sourceCaptureId?: CaptureId;
  /** Free-form structured payload. */
  readonly payload?: Readonly<Record<string, unknown>>;
  /** Times this memory has been recalled. */
  readonly recallCount: number;
  readonly lastRecalledAt?: EpochMs;
}

/** A memory query with relevance hints. */
export interface MemoryQuery {
  readonly text: string;
  readonly kinds?: readonly MemoryKindValue[];
  readonly since?: EpochMs;
  readonly until?: EpochMs;
  readonly limit?: number;
  /** Minimum salience for a record to qualify. */
  readonly minSalience?: number;
}

// ---------------------------------------------------------------------------
// Autonomy and approvals
// ---------------------------------------------------------------------------

/** Risk classification of a contemplated action. */
export const RiskLevel = {
  None: 0,
  Low: 1,
  Medium: 2,
  High: 3,
  Critical: 4,
} as const;

export type RiskLevelValue = (typeof RiskLevel)[keyof typeof RiskLevel];

/** A request for user approval before a risky action. */
export interface ApprovalRequest {
  readonly id: ApprovalId;
  readonly summary: string;
  readonly riskLevel: RiskLevelValue;
  readonly action: Readonly<Record<string, unknown>>;
  readonly createdAt: EpochMs;
  readonly expiresAt: EpochMs;
  readonly decidedAt?: EpochMs;
  readonly decision?: ApprovalDecisionValue;
}

/** The user's decision on an approval request. */
export const ApprovalDecision = {
  Approved: 'approved',
  Rejected: 'rejected',
  ApprovedOnce: 'approved_once',
  Expired: 'expired',
} as const;

export type ApprovalDecisionValue =
  (typeof ApprovalDecision)[keyof typeof ApprovalDecision];

// ---------------------------------------------------------------------------
// Events — the universal envelope
// ---------------------------------------------------------------------------

/** Namespaced event names, e.g. "memory.written". */
export type EventName = string;

/** Envelope every bus message is wrapped in. */
export interface EngineEvent<T = unknown> {
  readonly name: EventName;
  readonly payload: T;
  readonly at: EpochMs;
  readonly seq: Sequence;
  readonly subsystem: string;
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

/** Roles a participating agent can adopt inside an agent group. */
export const AgentRole = {
  Orchestrator: 'orchestrator',
  Researcher: 'researcher',
  Planner: 'planner',
  Executor: 'executor',
  Critic: 'critic',
  Observer: 'observer',
} as const;

export type AgentRoleValue = (typeof AgentRole)[keyof typeof AgentRole];

/** A participant in the agent group. */
export interface AgentDescriptor {
  readonly id: AgentId;
  readonly name: string;
  readonly role: AgentRoleValue;
  readonly specialty: string;
  /** Max concurrent tasks this agent accepts. */
  readonly concurrency: number;
  readonly createdAt: EpochMs;
}

/** The strict return ticket every sub-agent must honor. */
export interface ReturnTicket {
  readonly taskId: string;
  readonly agentId: AgentId;
  /** Exactly one output artifact format. */
  readonly outputFormat: string;
  readonly deadline: EpochMs;
  readonly status: ReturnTicketStatusValue;
}

export const ReturnTicketStatus = {
  Dispatched: 'dispatched',
  Returned: 'returned',
  Overdue: 'overdue',
  Failed: 'failed',
} as const;

export type ReturnTicketStatusValue =
  (typeof ReturnTicketStatus)[keyof typeof ReturnTicketStatus];

// ---------------------------------------------------------------------------
// Capture — eyes / ears / quick
// ---------------------------------------------------------------------------

/** Capture channels of the multimodal life-capture fabric. */
export const CaptureChannel = {
  Eyes: 'eyes',
  Ears: 'ears',
  Quick: 'quick',
} as const;

export type CaptureChannelValue =
  (typeof CaptureChannel)[keyof typeof CaptureChannel];

/** A day-scoped bundle of captured context. */
export interface CaptureBundle {
  readonly id: CaptureId;
  readonly day: string;
  readonly channels: readonly CaptureChannelValue[];
  readonly createdAt: EpochMs;
  readonly summaries: readonly CaptureSummary[];
  /** Derived facts kept after raw reduction. */
  readonly derivedFacts: readonly DerivedFact[];
}

/** Structured summary of one capture segment. */
export interface CaptureSummary {
  readonly channel: CaptureChannelValue;
  readonly title: string;
  readonly detail: string;
  readonly at: EpochMs;
  readonly importance: number;
}

/** A fact distilled out of raw capture, kept findable forever. */
export interface DerivedFact {
  readonly id: string;
  readonly statement: string;
  readonly kind: string;
  readonly confidence: number;
  readonly sourceChannel: CaptureChannelValue;
  readonly extractedAt: EpochMs;
}

// ---------------------------------------------------------------------------
// Self-improvement
// ---------------------------------------------------------------------------

/** Where a failure localized to during self-diagnosis. */
export const BottleneckLayer = {
  Plan: 'plan',
  Tool: 'tool',
  Rule: 'rule',
  Memory: 'memory',
  Model: 'model',
  Context: 'context',
} as const;

export type BottleneckLayerValue =
  (typeof BottleneckLayer)[keyof typeof BottleneckLayer];

/** One proposed, reversible change to the engine's own behavior. */
export interface ImprovementProposal {
  readonly id: ExperimentId;
  readonly hypothesis: string;
  readonly layer: BottleneckLayerValue;
  readonly change: Readonly<Record<string, unknown>>;
  readonly reversible: boolean;
  readonly createdAt: EpochMs;
  readonly status: ProposalStatusValue;
}

export const ProposalStatus = {
  Draft: 'draft',
  Queued: 'queued',
  Running: 'running',
  Verified: 'verified',
  RolledBack: 'rolled_back',
  Rejected: 'rejected',
} as const;

export type ProposalStatusValue =
  (typeof ProposalStatus)[keyof typeof ProposalStatus];

// ---------------------------------------------------------------------------
// Energy verdict — output of the energy engine
// ---------------------------------------------------------------------------

/** Verdict attached to a plan after energy analysis. */
export interface EnergyVerdict {
  readonly budget: Spoons;
  readonly planned: Spoons;
  readonly balance: number;
  readonly warnings: readonly string[];
  /** Suggested reshaping when the plan exceeds or mismatches budget. */
  readonly reshaping: readonly ReshapeDirective[];
  readonly computedAt: EpochMs;
}

/** A directive to reshape one task to fit energy reality. */
export interface ReshapeDirective {
  readonly taskId: TaskId;
  readonly action: 'shrink' | 'split' | 'defer' | 'swap' | 'keep';
  readonly fromSpoons: Spoons;
  readonly toSpoons: Spoons;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

/** Clamp a number into [lo, hi]. */
export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** Linear interpolation between two bounds. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

/** Round to a fixed number of decimals. */
export function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Unique-enough engine-local id generator (no external dependency). */
export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return `${prefix}_${time}${rand}`;
}

/** Deep-freeze a plain object graph (best effort, cycles tolerated). */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/** Stable, simple string hash for bucketing and sampling. */
export function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Sleep for a duration (returns a promise). */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Format an EpochMs into the engine canonical ISO string. */
export function toIso(t: EpochMs): IsoTimestamp {
  return new Date(t).toISOString();
}

/** Day key ("YYYY-MM-DD") for a timestamp in local time. */
export function dayKey(t: EpochMs): string {
  const d = new Date(t);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}
