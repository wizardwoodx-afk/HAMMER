// orchestrator/types.ts — records, ports and local result adapter.

/**
 * Shared vocabulary for long-horizon mission execution.
 *
 * A mission is a task graph carried out by one agent. The narrow reasoning
 * steps in the graph use the common completion layer. All state lives behind
 * the injected store port so the algorithms remain deterministic and testable.
 *
 * Import rules honored here: only `../shared/*` and `../llm` types.
 */

import type { CompleteInput, CompleteResult } from '../llm';
import type {
  MissionPriority,
  MissionStatus,
  MissionTaskKind,
  MissionTaskStatus,
  ReflectionOutcome,
} from '../shared/domainConstants';
import type { Result as SharedResult } from '../shared/result';
import type { DomainError } from '../shared/wireErrors';

// ---------------------------------------------------------------------------
// Result adapter
// ---------------------------------------------------------------------------

/** Result envelope whose error channel defaults to the wire domain error. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export { domainError } from '../shared/wireErrors';
export type { DomainError } from '../shared/wireErrors';
export type { MissionTaskStatus } from '../shared/domainConstants';

// ---------------------------------------------------------------------------
// Value shapes
// ---------------------------------------------------------------------------

/** JSON-safe record used for task payloads, results and mandate limits. */
export type JsonRecord = Readonly<Record<string, unknown>>;

/** Persisted mission header. */
export interface MissionRecord {
  readonly id: string;
  readonly title: string;
  readonly objective: string;
  readonly status: MissionStatus;
  readonly horizonDays: number;
  readonly priority: MissionPriority;
  readonly successCriteria: string;
  readonly contextBrief: string;
  readonly progress: number;
  readonly parentMissionId: string | null;
  readonly startedAt: string | null;
  readonly targetDate: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** One node of a mission task graph. */
export interface MissionTaskRecord {
  readonly id: string;
  readonly missionId: string;
  readonly title: string;
  readonly description: string;
  readonly status: MissionTaskStatus;
  readonly kind: MissionTaskKind;
  readonly dependsOn: ReadonlyArray<string>;
  readonly payload: JsonRecord;
  readonly result: JsonRecord;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly scheduledFor: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A learned outcome attached to a mission. */
export interface ReflectionRecord {
  readonly id: string;
  readonly missionId: string;
  readonly runId: string | null;
  readonly outcome: ReflectionOutcome;
  readonly lessons: ReadonlyArray<string>;
  readonly adjustments: ReadonlyArray<string>;
  readonly confidence: number;
  readonly summary: string;
  readonly createdAt: string;
}

/** Authorization under which a mission is executed. */
export interface MandateRecord {
  readonly id: string;
  readonly missionId: string;
  readonly subject: string;
  readonly scope: ReadonlyArray<string>;
  readonly limits: JsonRecord;
  readonly issuedBy: string;
  readonly issuedAt: string;
  readonly expiresAt: string | null;
  readonly status: 'active' | 'revoked';
  /** Digest over every field except this one and `status`. */
  readonly digest: string;
}

/** The two operating modes a question can be handed to. */
export type HandoffMode = 'think' | 'work';

/** Urgency of an open question. */
export type HandoffUrgency = 'normal' | 'urgent';

/** Lifecycle of a question ticket. */
export type HandoffStatus = 'open' | 'resolved' | 'expired';

/** A question paused out of a task and routed through another mode. */
export interface HandoffTicketRecord {
  readonly id: string;
  readonly missionId: string;
  readonly taskId: string;
  readonly mode: HandoffMode;
  readonly question: string;
  readonly options: ReadonlyArray<string>;
  readonly context: string;
  readonly urgency: HandoffUrgency;
  readonly status: HandoffStatus;
  readonly escalationNote: string | null;
  readonly answer: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

// ---------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------

/** Storage boundary for every orchestrator record. */
export interface OrchestratorStore {
  createMission(record: MissionRecord): Promise<MissionRecord>;
  getMission(id: string): Promise<MissionRecord | null>;
  listMissions(filter: { readonly status?: MissionStatus; readonly limit?: number }): Promise<MissionRecord[]>;
  updateMission(id: string, patch: Partial<MissionRecord>): Promise<MissionRecord>;

  createTask(record: MissionTaskRecord): Promise<MissionTaskRecord>;
  getTask(id: string): Promise<MissionTaskRecord | null>;
  listTasks(missionId: string): Promise<MissionTaskRecord[]>;
  updateTask(id: string, patch: Partial<MissionTaskRecord>): Promise<MissionTaskRecord>;

  createReflection(record: ReflectionRecord): Promise<ReflectionRecord>;
  listReflections(missionId: string): Promise<ReflectionRecord[]>;

  getMandate(id: string): Promise<MandateRecord | null>;
  listMandates(missionId: string): Promise<MandateRecord[]>;
  saveMandate(record: MandateRecord): Promise<MandateRecord>;

  getTicket(id: string): Promise<HandoffTicketRecord | null>;
  listTickets(): Promise<HandoffTicketRecord[]>;
  saveTicket(record: HandoffTicketRecord): Promise<HandoffTicketRecord>;
}

/** Digest and comparison operations supplied by the host. */
export interface DigestPort {
  /** Hex digest of a UTF-8 string. */
  hash(text: string): string;
  /** Constant-time comparison of two digests. */
  equals(left: string, right: string): boolean;
}

/** Narrow completion surface used for guidance distillation. */
export interface CompletionPort {
  complete(input: CompleteInput): Promise<Result<CompleteResult>>;
}

/** Everything the orchestrator needs from its host. */
export interface OrchestratorDeps {
  readonly store: OrchestratorStore;
  /** Current time as an ISO-8601 string. */
  readonly clock: () => string;
  /** Opaque id factory; receives a short prefix. */
  readonly newId: (prefix: string) => string;
  readonly digest: DigestPort;
  /** Optional completion layer; distillation degrades when it is absent. */
  readonly llm?: CompletionPort;
}

// ---------------------------------------------------------------------------
// Status vocabulary
// ---------------------------------------------------------------------------

/** Statuses from which a task may be marked succeeded. */
export const CAN_SUCCEED: ReadonlySet<string> = new Set(['ready', 'running']);
/** Statuses from which a task may fail (and possibly re-arm for a retry). */
export const CAN_FAIL: ReadonlySet<string> = new Set(['pending', 'ready', 'running']);
/** Statuses from which a task may pause for a decision. */
export const CAN_WAIT: ReadonlySet<string> = new Set(['pending', 'ready', 'running', 'failed']);
/** Statuses from which a task may be skipped. */
export const CAN_SKIP: ReadonlySet<string> = new Set(['pending', 'ready', 'blocked', 'waiting_human', 'failed']);
/** Statuses from which a task may be cancelled. */
export const CAN_CANCEL: ReadonlySet<string> = new Set(['pending', 'ready', 'running', 'blocked', 'waiting_human']);
/** Statuses from which execution may start. */
export const CAN_START: ReadonlySet<string> = new Set(['pending', 'ready']);

/** Terminal task statuses never transition again. */
export const TERMINAL_TASK_STATUSES: ReadonlyArray<MissionTaskStatus> = [
  'succeeded', 'failed', 'skipped', 'cancelled',
];
/** Statuses that still count as alive for the all-terminal check. */
export const ACTIVE_TASK_STATUSES: ReadonlyArray<MissionTaskStatus> = [
  'pending', 'ready', 'running', 'blocked', 'waiting_human',
];

/** Number of milliseconds in one day. */
export const MS_PER_DAY = 86_400_000;

/** True when a timestamp window is open at `nowMs`. */
export function windowOpen(scheduledFor: string | null, nowMs: number): boolean {
  return scheduledFor === null || Date.parse(scheduledFor) <= nowMs;
}

/** True when a status is terminal for a task. */
export function isTerminal(status: MissionTaskStatus): boolean {
  return (TERMINAL_TASK_STATUSES as ReadonlyArray<string>).includes(status);
}

/** True when a status still counts as alive. */
export function isActive(status: MissionTaskStatus): boolean {
  return (ACTIVE_TASK_STATUSES as ReadonlyArray<string>).includes(status);
}
