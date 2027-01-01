/**
 * The proactive engine's own vocabulary. Everything here is deliberately free of
 * Electron and of the app's store: the engine is a pure-ish machine that a thin
 * service wires to the running app, so the same code runs in tests with a fake
 * clock and a temp folder.
 */
import type { KubernisSeverity } from '@shared/types'

/** The three honest levels the surface offers. `off` means no observation runs at
 *  all; `balanced` and `high` are real presets (cadence, severity floor, budget),
 *  not labels on a settings blob. */
export type ProactiveLevel = 'off' | 'balanced' | 'high'

/** What woke the engine. Event-first: the heartbeat is a bounded fallback, never
 *  the primary source (see PROACTIVE_PRINCIPLES.md). */
export type TriggerKind = 'task_event' | 'schedule_tick' | 'file_change' | 'heartbeat'

/** One normalised wake. `key` + `cooldownMs` implement the debounce that keeps a
 *  burst of beats (or a burst of file events) to one look. */
export interface TriggerEvent {
  id: string
  kind: TriggerKind
  occurredAt: number
  key: string
  cooldownMs: number
  payload: Record<string, unknown>
  taskId?: string
  workspacePath?: string
}

export interface TriggerInput {
  kind: TriggerKind
  key?: string
  cooldownMs?: number
  payload?: Record<string, unknown>
  taskId?: string
  workspacePath?: string
  occurredAt?: number
}

export interface InsightEvidence {
  /** What sort of fact this is: 'scan' | 'task' | 'file' | ... */
  kind: string
  /** Plain English, the way the current pane already explains findings. */
  detail: string
  /** The id it points at (task id, file path…), so evidence can be checked. */
  ref?: string
}

/** An observer's hypothesis: something that might be worth telling the person.
 *  Nothing at this stage may reach the UI; the gate decides that. */
export interface InsightCandidate {
  origin: string
  title: string
  description: string
  severity: KubernisSeverity
  confidence: number
  suggestedAction?: string
  sourceFile?: string
  workspacePath: string
  workspaceLabel: string
  evidence: InsightEvidence[]
  triggerId: string
  triggerKind: TriggerKind
  taskId?: string
  /** For the daily brief only: the local day this brief belongs to, so the
   *  engine can stamp `lastBriefOn` when the brief is actually raised. */
  briefDay?: string
}

export type InsightStatus = 'open' | 'dismissed' | 'acted'

/** Why a proposal got put away. Each reason costs its observer a different
 *  amount of trust — `wrong` should quiet it far more than `later`. */
export type DismissReason = 'not_useful' | 'noisy' | 'wrong' | 'later'

/** One durable finding as the engine keeps it. Carries every field the shipped
 *  `ProactiveInsight` (shared/types) has, plus the engine's own extras; the extra
 *  properties ride through IPC untouched, which is what lets the renderer show
 *  evidence and confidence without a shared-type edit. */
export interface InsightRecord {
  /* ── ProactiveInsight-compatible ── */
  id: string
  title: string
  description: string
  severity: KubernisSeverity
  suggestedAction?: string
  sourceFile?: string
  timestamp: string
  workspacePath: string
  workspaceLabel: string
  fingerprint: string
  status: InsightStatus
  firstSeenAt: string
  lastSeenAt: string
  dismissedAt?: string
  actedAt?: string
  taskId?: string
  actionError?: string
  /* ── engine extras ── */
  origin: string
  triggerKind: TriggerKind
  evidence: InsightEvidence[]
  confidence: number
  /** Gate score at the time it was last accepted. */
  score: number
  /** False while quiet hours / budget held it back; it is still in the inbox. */
  surfaced: boolean
  dismissReason?: DismissReason
  /** The undo trail: the status this row had before the last restore. */
  undoneFrom?: InsightStatus
}

export type ActivityKind =
  | 'raised'
  | 'surfaced'
  | 'dismissed'
  | 'restored'
  | 'acted'
  | 'undo'
  | 'level'
  | 'failed'

/** One line in the activity log. Every engine decision that touches the person
 *  gets a line, so "undo" has something to undo *against* and the pane can say
 *  plainly what happened when. */
export interface ActivityEntry {
  id: string
  at: string
  atMs: number
  kind: ActivityKind
  insightId?: string
  title?: string
  detail?: string
  /** Enough state to reverse the entry for dismiss/act rows. */
  undo?: {
    status?: InsightStatus
    dismissedAt?: string
    actedAt?: string
    taskId?: string
    dismissReason?: DismissReason
    surfaced?: boolean
  }
}

export interface QuietHours {
  /** Local clock hour, 0-23. A window that wraps midnight (start > end) is the
   *  usual "22 → 7" case. start === end means no quiet window. */
  start: number
  end: number
}

/** The engine's own persisted state (`state.json`). The watcher's folder list
 *  stays in the service's config file; this is runtime memory, not preference. */
export interface EngineState {
  version: 1
  level: ProactiveLevel
  /** Explicit overrides; the level presets write these. */
  cadenceMinutes: number
  minSeverity: KubernisSeverity
  quietHours: QuietHours | null
  /** Overrides the level preset only when the person sets it directly. */
  budgetPerDay: number | null
  spentDay: number
  dayKey: string
  /** origin -> gate multiplier, learned from dismiss/restore/act feedback. */
  weights: Record<string, number>
  lastLookAt: number | null
  llmCallsDay: number
  llmCallsDayKey: string
  /** The last look's per-root account, kept so a fresh process does not lie
   *  with "No folders currently watched" (audit spec T13). */
  watching: WatchRecord[]
  /* ── watcher wake accounting (watcherPolicy.ts) ── */
  /** Send the 09:00 brief on days something happened. */
  dailyBrief: boolean
  /** IANA zone the brief (and its day) is reckoned in. */
  briefTimezone: string
  /** Local day of the last brief actually raised. */
  lastBriefOn: string | null
  /** UTC day (`YYYY-MM-DD`) of `wakesOnDay`. */
  wakeDay: string | null
  wakesOnDay: number
  lastWakeAt: number | null
  /** Candidates the gate turned away at the last look (honesty for the pane:
   *  "raised nothing" and "raised, then gated everything" must not look alike). */
  lastRejectedCount: number
}

/** Per-root read outcome from the last cycle, so an unreadable folder reports
 *  itself instead of pretending to be clean (the old service's best rule). */
export interface WatchRecord {
  path: string
  label: string
  readable: boolean
  note?: string
  raisedCount: number
}

export interface EngineSnapshotExtra {
  level: ProactiveLevel
  budget: { spent: number; limit: number }
  quietHours: QuietHours | null
  weights: Record<string, number>
  llmCallsDay: number
}
