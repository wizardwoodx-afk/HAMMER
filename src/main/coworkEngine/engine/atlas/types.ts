// Atlas read models, degradation vocabulary and the local result adapter.

/**
 * Shell-aggregation vocabulary for the workstation surfaces: a dashboard
 * projection, an activity timeline, a command palette, an onboarding
 * checklist, pinned items and scratch notes.
 *
 * Everything here is JSON-safe and inert. Cross-subsystem reads arrive
 * through narrow optional facades, so a surface whose backend was never
 * wired reports an honest unavailable section instead of invented zeros.
 * No layer in this module touches storage, timers or the network.
 */

import type { Result as SharedResult } from '../shared/result';
import type { DomainError } from '../shared/wireErrors';

/** Result envelope whose error channel defaults to the wire domain error. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { ok, err } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';

/** JSON scalar leaves. */
export type JsonPrimitive = string | number | boolean | null;
/** JSON-safe value used on wire read models and persisted rows. */
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
/** JSON object (arrays excluded). */
export type JsonObject = { [key: string]: JsonValue };
/** Epoch milliseconds from the injected clock. */
export type Millis = number;

/* -------------------------------------------------------------------------- */
/* Degradation vocabulary                                                     */
/* -------------------------------------------------------------------------- */

/** Availability marker attached to every cross-subsystem dashboard section. */
export interface SectionAvailability {
  /** False when the facade was absent or its read threw. */
  readonly available: boolean;
  /** Stable machine reason when unavailable, e.g. `missions_facade_absent`. */
  readonly reason?: string;
}

/** A section that answered: availability plus its payload. */
export interface SectionResult<T> extends SectionAvailability {
  readonly data: T | null;
}

/** Build the honest "not wired" answer for one dashboard section. */
export function sectionUnavailable(reason = 'facade_absent'): SectionResult<never> {
  return { available: false, reason, data: null };
}

/** Build a ready section answer. */
export function sectionReady<T>(data: T): SectionResult<T> {
  return { available: true, data };
}

/**
 * Read one section defensively. A throw inside `read` becomes an honest
 * unavailable answer so one misbehaving subsystem cannot blank the snapshot.
 */
export function readSection<T>(read: () => T): SectionResult<T> {
  try {
    return sectionReady(read());
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? `error:${error.message.slice(0, 80)}` : 'error',
      data: null,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Facade seams                                                                */
/* -------------------------------------------------------------------------- */

/** Mission counts slice: statuses and goal text, never full plans. */
export interface MissionCountFacade {
  list(filter?: { readonly activeOnly?: boolean }): readonly {
    readonly id: string;
    readonly status: string;
    readonly goal: { readonly text: string };
    readonly createdAt: Millis;
    readonly endedAt?: Millis;
    readonly tags?: readonly string[];
  }[];
}

/** Single-agent status slice. The workspace has one agent, not a roster. */
export interface AgentFacade {
  status(): { readonly state: string; readonly queueDepth: number };
}

/** Approval queue slice: depth plus 24h resolution counters. */
export interface ApprovalQueueFacade {
  list(status?: string): readonly { readonly id: string; readonly status: string; readonly createdAt: Millis }[];
  stats(): {
    readonly pending: number;
    readonly approved24h: number;
    readonly denied24h: number;
    readonly expired24h: number;
  };
}

/** Spend tracker slice backing the dashboard header chip. */
export interface SpendFacade {
  totalUsd(): number;
  todayUsd(): number;
}

/** Session snapshot slice backing the status pill. */
export interface ComputerUseFacade {
  snapshot(): { readonly state: string; readonly actionCount: number };
}

/** Isolation posture slice backing the sandbox card. */
export interface IsolationFacade {
  (): {
    readonly platform: string;
    readonly kind: string;
    readonly kernelEnforced: boolean;
    readonly limitations: readonly string[];
    readonly probedAt: Millis;
  };
}

/** Alert summary slice; atlas reads it structurally, never imports it. */
export interface ObservatoryFacade {
  alerts(limit?: number): readonly {
    readonly id: string;
    readonly severity: string;
    readonly title: string;
    readonly at: Millis;
  }[];
  sloSummary(): { readonly total: number; readonly healthy: number };
}

/** Bus history slice for one-shot timeline backfill after a restart. */
export interface BusHistoryFacade {
  since(seq: number, limit?: number): readonly {
    readonly id: string;
    readonly seq: number;
    readonly ts: Millis;
    readonly type: string;
    readonly level: string;
    readonly missionId?: string;
    readonly agentId?: string;
    readonly toolCallId?: string;
    readonly payload: unknown;
  }[];
}

/** Optional cross-subsystem wiring. An empty object still boots every atlas-owned surface. */
export interface AtlasOptions {
  readonly missions?: MissionCountFacade;
  readonly agent?: AgentFacade;
  readonly approvals?: ApprovalQueueFacade;
  readonly spend?: SpendFacade;
  readonly computerUse?: ComputerUseFacade;
  readonly isolation?: IsolationFacade;
  readonly observatory?: ObservatoryFacade;
  readonly busHistory?: BusHistoryFacade;
}

/* -------------------------------------------------------------------------- */
/* Timeline                                                                   */
/* -------------------------------------------------------------------------- */

/** Severity tier normalized from a bus envelope level. */
export type TimelineLevel = 'trace' | 'debug' | 'info' | 'notice' | 'warning' | 'critical';
/** Numeric ranks for the timeline levels; higher is more severe. */
export const TIMELINE_LEVEL_RANKS: Readonly<Record<TimelineLevel, number>> = Object.freeze({
  trace: 0,
  debug: 1,
  info: 2,
  notice: 3,
  warning: 4,
  critical: 5,
});

/**
 * A well-formed bus envelope, as fed to the timeline ingest side and returned
 * by the backfill history seam. The ingest boundary still validates defensively
 * against untrusted bus data; this shape is the concrete, JSON-safe form that
 * callers construct and that satisfies the backfill facade.
 */
export type TimelineEnvelope = {
  readonly id: string;
  readonly seq: number;
  readonly ts: Millis;
  readonly type: string;
  readonly level: TimelineLevel;
  readonly payload: JsonValue;
  readonly missionId?: string;
  readonly agentId?: string;
  readonly toolCallId?: string;
};

/** One persisted timeline row. `seq` is the ordering key, `id` the dedupe key. */
export interface TimelineEntry {
  readonly id: string;
  readonly seq: number;
  readonly ts: Millis;
  readonly type: string;
  readonly level: TimelineLevel;
  readonly missionId: string | null;
  readonly agentId: string | null;
  readonly toolCallId: string | null;
  /** One-line human summary extracted from the payload. */
  readonly summary: string;
  readonly payload: JsonValue;
}

/** Filters applied to a timeline page before pagination. */
export interface TimelineQueryFilter {
  readonly typePrefixes?: readonly string[];
  readonly missionId?: string;
  readonly agentId?: string;
  readonly minLevel?: TimelineLevel;
  readonly search?: string;
}

/** Options for one timeline page request. */
export interface TimelineQueryOptions {
  readonly filter?: TimelineQueryFilter;
  /** Opaque cursor from a previous page; omit for the newest page. */
  readonly cursor?: string;
  /** Page size (clamped to the configured range). */
  readonly limit?: number;
}

/** Cursor-paginated page, newest first (descending `seq`). */
export interface TimelinePage {
  readonly items: readonly TimelineEntry[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
  /** Newest persisted seq when the page was cut. */
  readonly headSeq: number;
}

/** Result of decoding an opaque pagination cursor. */
export type CursorDecode =
  | { readonly ok: true; readonly seq: number }
  | { readonly ok: false; readonly code: string; readonly message: string };

/* -------------------------------------------------------------------------- */
/* Palette                                                                    */
/* -------------------------------------------------------------------------- */

/** Execution family a palette command dispatches into. */
export type PaletteCommandKind =
  | 'mission.list'
  | 'mission.submit'
  | 'mission.control'
  | 'agent.status'
  | 'approval.list'
  | 'approval.resolve'
  | 'atlas.dashboard'
  | 'atlas.timeline'
  | 'atlas.onboarding'
  | 'atlas.pin'
  | 'atlas.note'
  | 'custom';

/** Risk label carried by a palette command. */
export type PaletteRisk = 'read' | 'write';

/** A registered palette command (built-in or operator-defined template). */
export interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  readonly kind: PaletteCommandKind;
  readonly args: JsonObject;
  readonly keywords: readonly string[];
  readonly shortcut: string | null;
  readonly risk: PaletteRisk;
  readonly custom: boolean;
  readonly createdAt: Millis;
}

/** Options for a palette search. */
export interface PaletteSearchOptions {
  readonly query: string;
  readonly group?: string;
  readonly risk?: PaletteRisk;
  readonly limit?: number;
}

/** One scored palette result. */
export interface PaletteSearchResult {
  readonly command: PaletteCommand;
  readonly score: number;
}

/** Outcome of executing one palette command through the action router. */
export interface PaletteExecutionResult {
  readonly commandId: string;
  readonly ok: boolean;
  readonly code?: string;
  readonly message: string;
  readonly output?: JsonValue;
}

/* -------------------------------------------------------------------------- */
/* Onboarding                                                                 */
/* -------------------------------------------------------------------------- */

/** The five onboarding milestones, in dependency order. */
export type OnboardingStepId =
  | 'engine_booted'
  | 'agent_ready'
  | 'first_mission'
  | 'first_approval'
  | 'first_recovery';

/** Frozen milestone order. */
export const ONBOARDING_STEP_IDS: readonly OnboardingStepId[] = Object.freeze([
  'engine_booted',
  'agent_ready',
  'first_mission',
  'first_approval',
  'first_recovery',
]);

/** Lifecycle state of one checklist step. */
export type OnboardingStepState = 'locked' | 'open' | 'done' | 'skipped';

/** How a step was completed. */
export type OnboardingVia = 'evidence' | 'manual' | 'skip' | null;

/** One checklist step. */
export interface OnboardingStep {
  readonly id: OnboardingStepId;
  readonly label: string;
  readonly hint: string;
  readonly state: OnboardingStepState;
  readonly completedAt: Millis | null;
  readonly via: OnboardingVia;
}

/** Full checklist projection. Skipped steps count as done. */
export interface OnboardingState {
  readonly steps: readonly OnboardingStep[];
  readonly progress: number;
  readonly finishedAt: Millis | null;
  readonly updatedAt: Millis;
}

/** Persisted row for one checklist step. */
export interface OnboardingStepRow {
  readonly state: OnboardingStepState;
  readonly completedAt: Millis | null;
  readonly via: OnboardingVia;
}

/* -------------------------------------------------------------------------- */
/* Pins                                                                       */
/* -------------------------------------------------------------------------- */

/** What a pin can attach to. */
export type PinTargetKind = 'mission' | 'agent' | 'artifact';
/** Closed vocabulary of pin target kinds. */
export const PIN_TARGET_KINDS: readonly PinTargetKind[] = Object.freeze(['mission', 'agent', 'artifact']);

/** One pinned item. */
export interface PinRecord {
  readonly id: string;
  readonly kind: PinTargetKind;
  readonly targetId: string;
  readonly label: string | null;
  readonly note: string | null;
  readonly order: number;
  readonly createdAt: Millis;
}

/** Input to add a pin. */
export interface PinAddInput {
  readonly kind: PinTargetKind;
  readonly targetId: string;
  readonly label?: string;
  readonly note?: string;
  readonly order?: number;
}

/** Patch applied to an existing pin. */
export interface PinPatch {
  readonly label?: string | null;
  readonly note?: string | null;
  readonly order?: number;
}

/** Per-kind pin counts for header badges. */
export interface PinCounts {
  readonly mission: number;
  readonly agent: number;
  readonly artifact: number;
}

/* -------------------------------------------------------------------------- */
/* Notes                                                                      */
/* -------------------------------------------------------------------------- */

/** One scratch note. */
export interface NoteRecord {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
}

/** Partial note write. */
export interface NoteUpsertInput {
  readonly title?: string;
  readonly body?: string;
  readonly tags?: readonly string[];
  readonly pinned?: boolean;
}

/** Options for a note search. */
export interface NoteSearchOptions {
  readonly query?: string;
  readonly tag?: string;
  readonly limit?: number;
}

/* -------------------------------------------------------------------------- */
/* Dashboard                                                                  */
/* -------------------------------------------------------------------------- */

/** Mission status histogram row. */
export interface MissionStatusCount {
  readonly status: string;
  readonly count: number;
}

/** Per-day activity bucket for dashboard sparklines. */
export interface ActivityBucket {
  readonly dayStart: Millis;
  readonly events: number;
}

/** The full cross-subsystem snapshot. Each section degrades independently. */
export interface DashboardSnapshot {
  readonly generatedAt: Millis;
  readonly missions: SectionResult<{
    readonly byStatus: readonly MissionStatusCount[];
    readonly active: number;
    readonly total: number;
    readonly recent: readonly {
      readonly id: string;
      readonly status: string;
      readonly text: string;
      readonly createdAt: Millis;
    }[];
  }>;
  readonly approvals: SectionResult<{
    readonly pending: number;
    readonly approved24h: number;
    readonly denied24h: number;
    readonly expired24h: number;
    readonly queue: readonly { readonly id: string; readonly createdAt: Millis }[];
  }>;
  readonly agent: SectionResult<{ readonly state: string; readonly queueDepth: number }>;
  readonly spend: SectionResult<{ readonly totalUsd: number; readonly todayUsd: number }>;
  readonly computerUse: SectionResult<{ readonly state: string; readonly actionCount: number }>;
  readonly isolation: SectionResult<{
    readonly platform: string;
    readonly kind: string;
    readonly kernelEnforced: boolean;
    readonly limitations: readonly string[];
    readonly probedAt: Millis;
  }>;
  readonly observatory: SectionResult<{
    readonly openAlerts: number;
    readonly recent: readonly { readonly id: string; readonly severity: string; readonly title: string; readonly at: Millis }[];
    readonly sloTotal: number;
    readonly sloHealthy: number;
  }>;
  readonly timeline: SectionResult<{
    readonly persistedEntries: number;
    readonly lastEventAt: Millis | null;
    readonly headSeq: number;
    readonly activity: readonly ActivityBucket[];
    readonly byTypeTop: readonly { readonly type: string; readonly count: number }[];
  }>;
}
