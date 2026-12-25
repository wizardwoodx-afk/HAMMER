/**
 * Proactive Loop - the standing-watch engine that raises work before it is
 * asked for.
 *
 * This is the proactive engine, composed as one
 * service over injected ports:
 *
 * - the **signal collector** (facts from the live app, scored on saturating
 *   curves - a signal is a fact, not a decision);
 * - the **watch ledger** (standing jobs with severity floors, cool-downs and
 *   per-day caps, so a busy day cannot become an interrupt storm);
 * - the **initiative ledger** (the governed lifecycle of self-initiated work:
 *   candidate -> triaged -> drafted -> dispatched -> observed -> settled,
 *   with parked/dismissed branches and a daily budget fence before dispatch);
 * - the **nudge ledger** (the follow-up escalation ladder: owner, manager,
 *   human - one rung at a time, cool-down gated);
 * - the **heartbeat loop** (per-coworker ambient cycles: at most ONE
 *   initiative per cycle, quiet by default, master pause respected);
 * - the **cadence engine** (the operating rhythm - standups, reviews, board
 *   packs - with restart-safe occurrence ids).
 *
 * ## Composition, not duplication
 *
 * The app already owns pieces of this ground; this module listens to them
 * through narrow ports instead of re-implementing them:
 *
 * - `ProactiveEngine` (`./proactive/engine.ts`) owns the proposal inbox,
 *   relevance gate, learned weights, quiet hours and the interruption
 *   budget. The heartbeat's quiet-by-default discipline and the watch's
 *   severity floors are the same philosophy at a different layer; the
 *   `submit` port is where a heartbeat decision becomes a real turn through
 *   that machinery.
 * - `WakeQueue` (`./wakeQueue.ts`) owns spend budgets and wake timers. Its
 *   `SpendAssessment` feeds the collector's pressure curve through
 *   `budgetSnapshotFromAssessment`; the initiative ledger keeps a *daily*
 *   fence because it is the dispatch authorisation, not
 *   the monthly ledger.
 * - `runWakeTick` (`./wakeTick.ts`) is the heartbeat sweep that can call
 *   `beatOnce` for due agents.
 * - `BudgetIncidents` (`./budgetIncidents.ts`) records the threshold
 *   crossings; a dispatch refusal (`BUDGET_EXCEEDED`) is exactly the kind of
 *   crossing it can evaluate against the wake ledger.
 * - `GoalGraph` (`./goalGraph.ts`) owns goals; its `listGoals` output is the
 *   natural source for `GoalSnapshot`.
 * - `TeammateService` (`./teammateProfile.ts`) owns the workforce and
 *   manager chains; `managerFromChain` adapts its `chainOfCommand` to the
 *   nudge ladder's resolver.
 * - `TeammateRoutines` (`./teammateRoutines.ts`) owns routines; cadence
 *   occurrences submit with `lane: 'routine'` and can be routed there.
 *
 * ## Persistence
 *
 * One state document under the profile root (lazily resolved, so importing
 * this module never touches the filesystem):
 *
 *   <root>/proactive-loop/state.json
 *
 * Mutations are serialized per instance, written atomically, and swapped
 * into memory only after the write lands. A missing file seeds the empty
 * state; a corrupt file is refused with a typed error and left byte-for-byte
 * unchanged - never silently reset.
 *
 * No Electron import lives here: the clock, the snapshot sources, the
 * submission door and the optional event sink are all injected, which is
 * what lets the whole engine run in tests against a fake clock and a temp
 * file.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId } from '../util'
import type { SpendAssessment } from './wakeQueue'

/* ── Vocabulary ─────────────────────────────────────────────────────────── */

/** The signal sources the loop listens to. */
export type SignalKind =
  | 'task_aging'
  | 'goal_at_risk'
  | 'kpi_gap'
  | 'channel_mention'
  | 'file_changed'
  | 'cadence_event'
  | 'inbox_idle'
  | 'handoff_stalled'
  | 'budget_pressure'
  | 'rsirals_skill_growth'
  | 'rsirals_proposal_pending'
  | 'rsirals_regression_failure'
  | 'rsirals_reflection_backlog'

const SIGNAL_KINDS: ReadonlySet<string> = new Set<SignalKind>([
  'task_aging',
  'goal_at_risk',
  'kpi_gap',
  'channel_mention',
  'file_changed',
  'cadence_event',
  'inbox_idle',
  'handoff_stalled',
  'budget_pressure',
  'rsirals_skill_growth',
  'rsirals_proposal_pending',
  'rsirals_regression_failure',
  'rsirals_reflection_backlog'
])

/** One observed signal, normalized for scoring. */
export interface Signal {
  kind: SignalKind
  /** Id of the entity the signal is about, when it has one. */
  subjectId: string | null
  /** The coworker the signal is *for* (the natural owner), or null for all. */
  forCoworkerId: string | null
  /** 0..1 raw severity from the source. */
  severity: number
  observedAt: string
  /** Source-specific context (task title, goal path, diff summary). */
  context: unknown
}

/** What happens when a watch fires. */
export type WatchDisposition = 'draft_initiative' | 'message_owner' | 'surface_only'

const WATCH_DISPOSITIONS: ReadonlySet<string> = new Set<WatchDisposition>([
  'draft_initiative',
  'message_owner',
  'surface_only'
])

/** A standing watch: an always-on job a coworker carries. */
export interface Watch {
  id: string
  coworkerId: string
  /** Human-facing watch label ("Support inbox SLA"). */
  label: string
  signalKinds: SignalKind[]
  /** Selector for the source (globs, channel rooms), opaque here. */
  selector: unknown
  disposition: WatchDisposition
  cooldownMinutes: number
  maxPerDay: number
  severityFloor: number
  enabled: boolean
  createdVia: 'company_template' | 'coworker_choice' | 'human_edit'
  createdAt: string
  /** Rolling firing history, newest first, capped at 50. */
  firedAt: string[]
}

/** The governed lifecycle of self-initiated work. */
export type InitiativeStatus =
  | 'candidate'
  | 'triaged'
  | 'drafted'
  | 'dispatched'
  | 'observed'
  | 'settled'
  | 'parked'
  | 'dismissed'

const INITIATIVE_STATUSES: ReadonlySet<string> = new Set<InitiativeStatus>([
  'candidate',
  'triaged',
  'drafted',
  'dispatched',
  'observed',
  'settled',
  'parked',
  'dismissed'
])

/** One governed unit of self-initiated work. */
export interface Initiative {
  id: string
  coworkerId: string
  /** The watch that caught the signals, when one did. */
  watchId: string | null
  signalKinds: SignalKind[]
  title: string
  brief: string
  status: InitiativeStatus
  requiresApproval: boolean
  approvalId: string | null
  budgetCapMicros: number
  runId: string | null
  createdAt: string
  updatedAt: string
  settledAt: string | null
  outcome: string | null
  revisitAt: string | null
}

/** One follow-up the company owes someone. */
export interface Nudge {
  id: string
  ownerId: string
  owedTo: string | null
  what: string
  subjectId: string | null
  /** Ladder rung: 0 = not yet due, 1 = owner, 2 = manager, 3 = human. */
  rung: number
  createdAt: string
  dueAt: string
  escalatedAt: string | null
  resolvedAt: string | null
  resolution: 'delivered' | 'cancelled' | 'superseded' | null
}

/** Per-coworker heartbeat counters. */
export interface HeartbeatState {
  cycle: number
  lastAt: string
  quietStreak: number
}

/** The persisted document. */
export interface ProactiveLoopState {
  version: 1
  watches: Watch[]
  initiatives: Initiative[]
  nudges: Nudge[]
  heartbeats: Record<string, HeartbeatState>
  paused: boolean
  spendDayKey: string
  spendDayMicros: number
  dailyCapMicros: number
  firedOccurrences: string[]
}

/** The seed document. */
export function emptyProactiveLoopState(dailyCapMicros = 5_000_000): ProactiveLoopState {
  return {
    version: 1,
    watches: [],
    initiatives: [],
    nudges: [],
    heartbeats: {},
    paused: false,
    spendDayKey: '',
    spendDayMicros: 0,
    dailyCapMicros,
    firedOccurrences: []
  }
}

/* ── Typed errors ───────────────────────────────────────────────────────── */

export type ProactiveLoopErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BUDGET_EXCEEDED'
  | 'APPROVAL_REQUIRED'
  | 'PAUSED'
  | 'STORAGE_CORRUPT'

/** One typed failure from the proactive loop. */
export class ProactiveLoopError extends Error {
  override readonly name: string = 'ProactiveLoopError'
  constructor(
    readonly code: ProactiveLoopErrorCode,
    message: string
  ) {
    super(message)
  }
}

/* ── Clock ──────────────────────────────────────────────────────────────── */

/** The injectable clock. */
export interface ClockPort {
  now(): Date
  nowIso(): string
}

/** The real clock adapter. */
export class SystemClock implements ClockPort {
  now(): Date {
    return new Date()
  }

  nowIso(): string {
    return new Date().toISOString()
  }
}

/** Minutes between two ISO instants. */
export function minutesBetween(aIso: string, bIso: string): number {
  return (Date.parse(bIso) - Date.parse(aIso)) / 60_000
}

/* ── Ports ──────────────────────────────────────────────────────────────── */

/** One task on the board, in the shape the signal collector reads. */
export interface TaskSnapshot {
  taskId: string
  title: string
  status: 'open' | 'claimed' | 'in_progress' | 'blocked' | 'review' | 'done' | 'cancelled'
  ownerId: string | null
  createdAt: string
  updatedAt: string
}

/** One goal in the tree, in the shape the signal collector reads. */
export interface GoalSnapshot {
  goalId: string
  title: string
  level: 'company' | 'project' | 'task'
  status: 'drafting' | 'active' | 'at_risk' | 'achieved' | 'missed' | 'retired'
  ownerId: string | null
  /** Rolled-up percent, 0..100, when computed. */
  percent: number | null
  markedAtRiskAt: string | null
}

/** One active responsibility's health. */
export interface ResponsibilitySnapshot {
  coworkerId: string
  area: string
  goodIs: string
  metric: 'volume' | 'percentage' | 'yes_no' | 'range'
  target: number
  current: number | null
  onTrack: boolean
  /** Signed gap: negative = ahead of target. */
  gap: number
}

/** One waiting inbox item. */
export interface InboxItemSnapshot {
  coworkerId: string
  kind: 'undelivered' | 'awaiting_answer' | 'awaiting_approval'
  subjectId: string | null
  since: string
}

/** The spend pace and the ceiling it is measured against. */
export interface BudgetSnapshot {
  /** Spent in the window, in micros. */
  spentMicros: number
  /** The ceiling for the same window, in micros (0 = no ceiling). */
  capMicros: number
}

/**
 * The RSIRALS substrate's self-improvement health, in the shape the signal
 * collector reads: one snapshot of the learning loops (skill library,
 * pending proposals, the regression gate, the reflection backlog).
 * Everything here is a fact the substrate already measures - the collector
 * turns it into pressure, never into a decision.
 */
export interface RsiralsFacts {
  /** Entries live in the skill library (approved + awaiting a decision). */
  skillLibraryGrowth: number
  /** Evolution proposals waiting for a human approval. */
  pendingProposals: number
  /** Age of the oldest pending proposal, hours (0 when none). */
  oldestProposalHours: number
  /** Regression-gate failures the guard recorded (reverted waves). */
  regressionFailures: number
  /** Episodes waiting to be reflected on. */
  reflectionBacklog: number
}

/** How a dispatched initiative reaches the agent engine. */
export interface SubmissionInput {
  /** Id of the coworker the turn runs for. */
  coworkerId: string
  prompt: string
  /** Provenance marker the wake layer can read. */
  refId: string | null
  lane: 'main' | 'task' | 'channel' | 'routine'
}

/** An optional durable event trail (wired to the app's journal/store). */
export interface ProactiveEventSink {
  append(stream: string, kind: string, payload: Record<string, unknown>): Promise<void> | void
}

/** The stream name every proactive event appends to. */
export const PROACTIVE_STREAM = 'proactive'

/** The full bundle of ports the loop drains. */
export interface ProactiveLoopPorts {
  tasks: () => Promise<TaskSnapshot[]>
  goals: () => Promise<GoalSnapshot[]>
  responsibilities: () => Promise<ResponsibilitySnapshot[]>
  inbox: () => Promise<InboxItemSnapshot[]>
  budget: () => Promise<BudgetSnapshot>
  /**
   * The RSIRALS substrate's self-improvement facts, when the bridge is
   * installed. Optional on purpose: the loop runs without it, and a caller
   * that has no RSIRALS store simply reports no facts rather than empties
   * dressed as measurements.
   */
  rsirals?: () => Promise<RsiralsFacts>
  submit: (input: SubmissionInput) => Promise<{ deliveryId: string }>
  /**
   * The human-facing interruption path. Rung-3 nudges (the human rung)
   * additionally surface here when wired; the inbox alone is not enough, so
   * the interruption stays explicit.
   */
  notify?: (message: string) => void
  /** The management chain, for rung-2 nudges (sync or async). */
  managerOf?: (coworkerId: string) => string | null | Promise<string | null>
  clock?: ClockPort
  events?: ProactiveEventSink
}

/* ── Signal collection and scoring ─────────────────────────────────────── */

/** Tunable scoring bars - the engine's judgment knobs, all in one place. */
export interface SignalBars {
  taskAgingFloorDays: number
  taskAgingSaturationDays: number
  inboxIdleFloorHours: number
  inboxIdleSaturationHours: number
  handoffStallFloorHours: number
  budgetPressureFloorRatio: number
  kpiGapSaturationPoints: number
  rsiralsSkillGrowthSaturation: number
  rsiralsProposalSaturationHours: number
  rsiralsRegressionSaturation: number
  rsiralsBacklogSaturation: number
}

export const DEFAULT_SIGNAL_BARS: SignalBars = {
  taskAgingFloorDays: 2,
  taskAgingSaturationDays: 7,
  inboxIdleFloorHours: 4,
  inboxIdleSaturationHours: 48,
  handoffStallFloorHours: 6,
  budgetPressureFloorRatio: 0.7,
  kpiGapSaturationPoints: 50,
  rsiralsSkillGrowthSaturation: 8,
  rsiralsProposalSaturationHours: 48,
  rsiralsRegressionSaturation: 3,
  rsiralsBacklogSaturation: 20
}

/**
 * The saturation curve: 0 below `floor`, 1 at `saturation`, smooth between.
 * Deliberately saturating, never linear: the difference between 1 and 3
 * idle days is a decision; the difference between 400 and 402 is not.
 */
export function saturate(value: number, floor: number, saturation: number): number {
  if (saturation <= floor) return value >= saturation ? 1 : 0
  if (value <= floor) return 0
  if (value >= saturation) return 1
  const t = (value - floor) / (saturation - floor)
  return t * t * (3 - 2 * t) // smoothstep - no cliff edges
}

/** Collects signals from one snapshot drain. Pure: same inputs, same signals. */
export class SignalCollector {
  private readonly bars: SignalBars

  constructor(bars: Partial<SignalBars> = {}) {
    this.bars = { ...DEFAULT_SIGNAL_BARS, ...bars }
  }

  fromTasks(tasks: TaskSnapshot[], now: ClockPort['now']): Signal[] {
    const signals: Signal[] = []
    const nowIso = now().toISOString()
    for (const task of tasks) {
      if (task.status === 'done' || task.status === 'cancelled') continue
      const ageDays = minutesBetween(task.createdAt, nowIso) / 1440
      const severity = saturate(ageDays, this.bars.taskAgingFloorDays, this.bars.taskAgingSaturationDays)
      if (severity > 0) {
        signals.push({
          kind: 'task_aging',
          subjectId: task.taskId,
          forCoworkerId: task.ownerId,
          severity,
          observedAt: nowIso,
          context: {
            title: task.title,
            status: task.status,
            ageDays: Math.round(ageDays * 10) / 10
          }
        })
      }
      if (task.status === 'claimed' || task.status === 'in_progress') {
        const quietHours = minutesBetween(task.updatedAt, nowIso) / 60
        const stallSeverity = saturate(
          quietHours,
          this.bars.handoffStallFloorHours,
          this.bars.handoffStallFloorHours * 4
        )
        if (stallSeverity > 0) {
          signals.push({
            kind: 'handoff_stalled',
            subjectId: task.taskId,
            forCoworkerId: task.ownerId,
            severity: stallSeverity,
            observedAt: nowIso,
            context: { title: task.title, quietHours: Math.round(quietHours * 10) / 10 }
          })
        }
      }
    }
    return signals
  }

  fromGoals(goals: GoalSnapshot[], now: ClockPort['now']): Signal[] {
    const nowIso = now().toISOString()
    const signals: Signal[] = []
    for (const goal of goals) {
      if (goal.status !== 'at_risk') continue
      const riskAgeHours =
        goal.markedAtRiskAt === null ? 1 : minutesBetween(goal.markedAtRiskAt, nowIso) / 60
      // Freshly at-risk goals score high; a goal nobody addressed for a week
      // climbs back toward the top of the pile.
      const severity = Math.min(1, Math.max(0.6, 0.6 + riskAgeHours / 168))
      signals.push({
        kind: 'goal_at_risk',
        subjectId: goal.goalId,
        forCoworkerId: goal.ownerId,
        severity,
        observedAt: nowIso,
        context: { title: goal.title, level: goal.level, percent: goal.percent }
      })
    }
    return signals
  }

  fromResponsibilities(responsibilities: ResponsibilitySnapshot[], now: ClockPort['now']): Signal[] {
    const nowIso = now().toISOString()
    const signals: Signal[] = []
    for (const responsibility of responsibilities) {
      if (responsibility.onTrack) continue
      const gapPoints = Math.abs(responsibility.gap)
      const severity = saturate(gapPoints, 1, this.bars.kpiGapSaturationPoints)
      if (severity <= 0) continue
      signals.push({
        kind: 'kpi_gap',
        subjectId: null,
        forCoworkerId: responsibility.coworkerId,
        severity,
        observedAt: nowIso,
        context: {
          area: responsibility.area,
          goodIs: responsibility.goodIs,
          metric: responsibility.metric,
          target: responsibility.target,
          current: responsibility.current
        }
      })
    }
    return signals
  }

  fromInbox(items: InboxItemSnapshot[], now: ClockPort['now']): Signal[] {
    const nowIso = now().toISOString()
    const signals: Signal[] = []
    for (const item of items) {
      const idleHours = minutesBetween(item.since, nowIso) / 60
      const severity = saturate(idleHours, this.bars.inboxIdleFloorHours, this.bars.inboxIdleSaturationHours)
      if (severity <= 0) continue
      signals.push({
        kind: 'inbox_idle',
        subjectId: item.subjectId,
        forCoworkerId: item.coworkerId,
        severity,
        observedAt: nowIso,
        context: { kind: item.kind, idleHours: Math.round(idleHours * 10) / 10 }
      })
    }
    return signals
  }

  fromBudget(budget: BudgetSnapshot, now: ClockPort['now']): Signal[] {
    if (budget.capMicros <= 0) return []
    const ratio = budget.spentMicros / budget.capMicros
    const severity = saturate(ratio, this.bars.budgetPressureFloorRatio, 0.95)
    if (severity <= 0) return []
    return [
      {
        kind: 'budget_pressure',
        subjectId: null,
        forCoworkerId: null,
        severity,
        observedAt: now().toISOString(),
        context: {
          spentMicros: budget.spentMicros,
          capMicros: budget.capMicros,
          ratio: Math.round(ratio * 100) / 100
        }
      }
    ]
  }

  /**
   * The RSIRALS substrate as a signal source: skill-library pressure, L4
   * proposals waiting on a person, regression-gate failures and the
   * reflection backlog. Each scores on its own saturating curve; pending
   * proposals additionally climb with the oldest proposal's age, because an
   * approval nobody answers is exactly the backlog a heartbeat should raise.
   */
  fromRsirals(facts: RsiralsFacts, now: ClockPort['now']): Signal[] {
    const nowIso = now().toISOString()
    const signals: Signal[] = []
    const emit = (kind: SignalKind, severity: number, context: Record<string, unknown>): void => {
      if (severity <= 0) return
      signals.push({
        kind,
        subjectId: null,
        forCoworkerId: null,
        severity: Math.min(1, severity),
        observedAt: nowIso,
        context
      })
    }

    emit(
      'rsirals_skill_growth',
      saturate(facts.skillLibraryGrowth, 0, this.bars.rsiralsSkillGrowthSaturation),
      { skillLibraryGrowth: facts.skillLibraryGrowth }
    )

    if (facts.pendingProposals > 0) {
      const countPressure = Math.min(1, (facts.pendingProposals - 1) / 2)
      const agePressure = saturate(
        facts.oldestProposalHours,
        1,
        this.bars.rsiralsProposalSaturationHours
      )
      emit('rsirals_proposal_pending', 0.6 + 0.2 * countPressure + 0.2 * agePressure, {
        pendingProposals: facts.pendingProposals,
        oldestProposalHours: facts.oldestProposalHours
      })
    }

    emit(
      'rsirals_regression_failure',
      saturate(facts.regressionFailures, 0, this.bars.rsiralsRegressionSaturation),
      { regressionFailures: facts.regressionFailures }
    )

    emit(
      'rsirals_reflection_backlog',
      saturate(facts.reflectionBacklog, 0, this.bars.rsiralsBacklogSaturation),
      { reflectionBacklog: facts.reflectionBacklog }
    )

    return signals
  }
}

/**
 * Normalizes one live observation (channel mention, file change, cadence
 * event) into a signal with the same scoring vocabulary.
 */
export function liveSignal(
  kind: 'channel_mention' | 'file_changed' | 'cadence_event',
  input: {
    subjectId: string | null
    forCoworkerId: string | null
    severity: number
    context: unknown
  },
  nowIso: string
): Signal {
  return {
    kind,
    subjectId: input.subjectId,
    forCoworkerId: input.forCoworkerId,
    severity: Math.max(0, Math.min(1, input.severity)),
    observedAt: nowIso,
    context: input.context
  }
}

/** Deduplicates a signal batch: same kind + subject keeps the strongest. */
export function dedupeSignals(signals: Signal[]): Signal[] {
  const byKey = new Map<string, Signal>()
  for (const signal of signals) {
    const key = `${signal.kind}:${signal.subjectId ?? '-'}:${signal.forCoworkerId ?? '-'}`
    const existing = byKey.get(key)
    if (!existing || signal.severity > existing.severity) byKey.set(key, signal)
  }
  return [...byKey.values()].sort((a, b) => b.severity - a.severity)
}

/* ── The state file ────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function corruptState(detail: string): ProactiveLoopError {
  return new ProactiveLoopError(
    'STORAGE_CORRUPT',
    `Proactive loop state is corrupt or unreadable (${detail}). It was left unchanged - nothing was deleted or overwritten.`
  )
}

function requireString(record: Record<string, unknown>, key: string, where: string): string {
  const value = record[key]
  if (typeof value !== 'string' || !value) throw corruptState(`${where}.${key} is not a non-empty string`)
  return value
}

function optionalString(record: Record<string, unknown>, key: string, where: string): string | null {
  const value = record[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw corruptState(`${where}.${key} is not a string or null`)
  return value
}

function optionalIso(record: Record<string, unknown>, key: string, where: string): string | null {
  const value = optionalString(record, key, where)
  if (value !== null && !Number.isFinite(Date.parse(value))) {
    throw corruptState(`${where}.${key} is not an ISO date or null`)
  }
  return value
}

function requireNumber(
  record: Record<string, unknown>,
  key: string,
  where: string,
  min: number,
  max: number
): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw corruptState(`${where}.${key} is not a number in ${min}..${max}`)
  }
  return value
}

function requireIso(record: Record<string, unknown>, key: string, where: string): string {
  const value = requireString(record, key, where)
  if (!Number.isFinite(Date.parse(value))) throw corruptState(`${where}.${key} is not an ISO date`)
  return value
}

function parseSignalKinds(raw: unknown, where: string): SignalKind[] {
  if (!Array.isArray(raw) || raw.length === 0) throw corruptState(`${where} is not a non-empty signal-kind list`)
  const out: SignalKind[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' || !SIGNAL_KINDS.has(entry)) {
      throw corruptState(`${where} contains unknown signal kind "${String(entry)}"`)
    }
    if (!out.includes(entry as SignalKind)) out.push(entry as SignalKind)
  }
  return out
}

function parseWatch(raw: unknown, index: number): Watch {
  if (!isRecord(raw)) throw corruptState(`watches[${index}] is not an object`)
  const where = `watches[${index}]`
  const disposition = raw.disposition
  if (typeof disposition !== 'string' || !WATCH_DISPOSITIONS.has(disposition)) {
    throw corruptState(`${where}.disposition is unknown`)
  }
  const createdVia = raw.createdVia
  if (
    createdVia !== undefined &&
    createdVia !== 'company_template' &&
    createdVia !== 'coworker_choice' &&
    createdVia !== 'human_edit'
  ) {
    throw corruptState(`${where}.createdVia is unknown`)
  }
  const firedRaw = raw.firedAt ?? []
  if (!Array.isArray(firedRaw)) throw corruptState(`${where}.firedAt is not an array`)
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    throw corruptState(`${where}.enabled is not a boolean`)
  }
  const firedAt: string[] = []
  for (const entry of firedRaw) {
    if (typeof entry !== 'string' || !Number.isFinite(Date.parse(entry))) {
      throw corruptState(`${where}.firedAt contains a non-ISO entry`)
    }
    firedAt.push(entry)
  }
  return {
    id: requireString(raw, 'id', where),
    coworkerId: requireString(raw, 'coworkerId', where),
    label: requireString(raw, 'label', where),
    signalKinds: parseSignalKinds(raw.signalKinds, `${where}.signalKinds`),
    selector: raw.selector ?? null,
    disposition: disposition as WatchDisposition,
    cooldownMinutes: requireNumber(raw, 'cooldownMinutes', where, 1, 10_080),
    maxPerDay: requireNumber(raw, 'maxPerDay', where, 1, 50),
    severityFloor: requireNumber(raw, 'severityFloor', where, 0, 1),
    enabled: raw.enabled === undefined ? true : (raw.enabled as boolean),
    createdVia: (createdVia as Watch['createdVia']) ?? 'human_edit',
    createdAt: requireIso(raw, 'createdAt', where),
    firedAt: firedAt.slice(0, 50)
  }
}

function parseInitiative(raw: unknown, index: number): Initiative {
  if (!isRecord(raw)) throw corruptState(`initiatives[${index}] is not an object`)
  const where = `initiatives[${index}]`
  const status = raw.status
  if (typeof status !== 'string' || !INITIATIVE_STATUSES.has(status)) {
    throw corruptState(`${where}.status is unknown`)
  }
  return {
    id: requireString(raw, 'id', where),
    coworkerId: requireString(raw, 'coworkerId', where),
    watchId: optionalString(raw, 'watchId', where),
    signalKinds: parseSignalKinds(raw.signalKinds, `${where}.signalKinds`),
    title: requireString(raw, 'title', where),
    brief: requireString(raw, 'brief', where),
    status: status as InitiativeStatus,
    requiresApproval: raw.requiresApproval === true,
    approvalId: optionalString(raw, 'approvalId', where),
    budgetCapMicros: requireNumber(raw, 'budgetCapMicros', where, 0, Number.MAX_SAFE_INTEGER),
    runId: optionalString(raw, 'runId', where),
    createdAt: requireIso(raw, 'createdAt', where),
    updatedAt: requireIso(raw, 'updatedAt', where),
    settledAt: optionalIso(raw, 'settledAt', where),
    outcome: optionalString(raw, 'outcome', where),
    revisitAt: optionalIso(raw, 'revisitAt', where)
  }
}

function parseNudge(raw: unknown, index: number): Nudge {
  if (!isRecord(raw)) throw corruptState(`nudges[${index}] is not an object`)
  const where = `nudges[${index}]`
  const resolution = raw.resolution
  if (
    resolution !== undefined &&
    resolution !== null &&
    resolution !== 'delivered' &&
    resolution !== 'cancelled' &&
    resolution !== 'superseded'
  ) {
    throw corruptState(`${where}.resolution is unknown`)
  }
  return {
    id: requireString(raw, 'id', where),
    ownerId: requireString(raw, 'ownerId', where),
    owedTo: optionalString(raw, 'owedTo', where),
    what: requireString(raw, 'what', where),
    subjectId: optionalString(raw, 'subjectId', where),
    rung: requireNumber(raw, 'rung', where, 0, 3),
    createdAt: requireIso(raw, 'createdAt', where),
    dueAt: requireIso(raw, 'dueAt', where),
    escalatedAt: optionalIso(raw, 'escalatedAt', where),
    resolvedAt: optionalIso(raw, 'resolvedAt', where),
    resolution: (resolution as Nudge['resolution']) ?? null
  }
}

/** Parse one stored document; tolerant of unknown extra fields, strict on shape. */
export function parseProactiveLoopState(raw: string): ProactiveLoopState {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw corruptState('not valid JSON')
  }
  if (!isRecord(parsed)) throw corruptState('top level is not an object')
  if (parsed.version !== undefined && parsed.version !== 1) {
    throw corruptState('written by a newer version')
  }
  const list = (value: unknown, where: string): unknown[] => {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value)) throw corruptState(`${where} is not an array`)
    return value
  }
  const heartbeatsRaw = parsed.heartbeats ?? {}
  if (!isRecord(heartbeatsRaw)) throw corruptState('heartbeats is not an object')
  const heartbeats: Record<string, HeartbeatState> = {}
  for (const [coworkerId, entry] of Object.entries(heartbeatsRaw)) {
    if (!isRecord(entry)) throw corruptState(`heartbeats["${coworkerId}"] is not an object`)
    const where = `heartbeats["${coworkerId}"]`
    heartbeats[coworkerId] = {
      cycle: requireNumber(entry, 'cycle', where, 0, Number.MAX_SAFE_INTEGER),
      lastAt: requireIso(entry, 'lastAt', where),
      quietStreak: requireNumber(entry, 'quietStreak', where, 0, Number.MAX_SAFE_INTEGER)
    }
  }
  const fired = list(parsed.firedOccurrences, 'firedOccurrences')
  const firedOccurrences: string[] = []
  for (const entry of fired) {
    if (typeof entry !== 'string' || !entry) throw corruptState('firedOccurrences contains a non-string')
    firedOccurrences.push(entry)
  }
  return {
    version: 1,
    watches: list(parsed.watches, 'watches').map(parseWatch),
    initiatives: list(parsed.initiatives, 'initiatives').map(parseInitiative),
    nudges: list(parsed.nudges, 'nudges').map(parseNudge),
    heartbeats,
    paused: parsed.paused === true,
    spendDayKey: typeof parsed.spendDayKey === 'string' ? parsed.spendDayKey : '',
    spendDayMicros: requireNumber(
      { spendDayMicros: parsed.spendDayMicros ?? 0 },
      'spendDayMicros',
      'state',
      0,
      Number.MAX_SAFE_INTEGER
    ),
    dailyCapMicros: requireNumber(
      { dailyCapMicros: parsed.dailyCapMicros ?? 5_000_000 },
      'dailyCapMicros',
      'state',
      0,
      Number.MAX_SAFE_INTEGER
    ),
    firedOccurrences: firedOccurrences.slice(-500)
  }
}

/**
 * The state document on disk: lazy path, load-once, serialized atomic
 * mutations, memory swapped only after a successful write.
 */
export class ProactiveStateFile {
  private readonly filePathOverride?: string
  private readonly seedCapMicros: number
  private state: ProactiveLoopState | null = null
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(filePath?: string, dailyCapMicros = 5_000_000) {
    this.filePathOverride = filePath
    this.seedCapMicros = dailyCapMicros
  }

  /** Resolved lazily: importing this module never touches the filesystem. */
  private filePath(): string {
    if (this.filePathOverride !== undefined) return this.filePathOverride
    return join(getPaths().root, 'proactive-loop', 'state.json')
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async ensureLoaded(): Promise<void> {
    if (this.state !== null) return
    if (this.loadPromise === null) {
      this.loadPromise = this.load().finally(() => {
        this.loadPromise = null
      })
    }
    await this.loadPromise
  }

  private async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.filePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = emptyProactiveLoopState(this.seedCapMicros)
        return
      }
      throw corruptState('the stored file cannot be read')
    }
    this.state = parseProactiveLoopState(raw)
  }

  async read(): Promise<ProactiveLoopState> {
    await this.ensureLoaded()
    return structuredClone(this.state as ProactiveLoopState)
  }

  async mutate(change: (current: ProactiveLoopState) => ProactiveLoopState): Promise<ProactiveLoopState> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const current = structuredClone(this.state as ProactiveLoopState)
      const next = change(current)
      /* A closure that returns its input unchanged signals "nothing to do":
         skip the whole-file rewrite. Every in-tree closure returns a NEW
         object when it changes anything, so a same-reference return is only
         ever a no-op (an in-place mutation returning its own input would be
         a caller bug - return a new object instead). */
      if (next === current) return structuredClone(current)
      await atomicWriteFile(this.filePath(), JSON.stringify(next, null, 2), { mode: 0o600 })
      this.state = next
      return structuredClone(next)
    })
  }
}

/* ── The event trail helper ────────────────────────────────────────────── */

async function appendEvent(
  sink: ProactiveEventSink | undefined,
  kind: string,
  payload: Record<string, unknown>
): Promise<void> {
  if (sink) await sink.append(PROACTIVE_STREAM, kind, payload)
}

/* ── The watch ledger ──────────────────────────────────────────────────── */

/** Input shape for creating a watch. */
export interface WatchInput {
  coworkerId: string
  label: string
  signalKinds: SignalKind[]
  selector?: unknown
  disposition: WatchDisposition
  cooldownMinutes: number
  maxPerDay: number
  severityFloor: number
  createdVia?: Watch['createdVia']
}

/** Why a watch stayed silent (or that it may fire). */
export type WatchVerdict =
  | { fire: true }
  | { fire: false; reason: 'kind_mismatch' | 'below_floor' | 'cooling_down' | 'daily_cap' }

/**
 * The watch ledger: CRUD plus the firing decision. The three fences (floor,
 * cool-down, cap) are what keep a proactive agent from becoming an
 * interrupt machine on a busy day.
 */
export class WatchLedger {
  constructor(
    private readonly state: ProactiveStateFile,
    private readonly events?: ProactiveEventSink,
    private readonly clock: ClockPort = new SystemClock()
  ) {}

  async create(input: WatchInput): Promise<Watch> {
    if (!input.coworkerId) throw new ProactiveLoopError('INVALID_INPUT', 'a watch needs an owning coworker')
    if (!input.label.trim()) throw new ProactiveLoopError('INVALID_INPUT', 'a watch needs a label')
    if (input.signalKinds.length === 0) {
      throw new ProactiveLoopError('INVALID_INPUT', 'a watch must listen to at least one signal kind')
    }
    if (!Number.isFinite(input.cooldownMinutes) || input.cooldownMinutes < 1 || input.cooldownMinutes > 10_080) {
      throw new ProactiveLoopError('INVALID_INPUT', 'cooldown must be 1..10080 minutes')
    }
    if (!Number.isFinite(input.maxPerDay) || input.maxPerDay < 1 || input.maxPerDay > 50) {
      throw new ProactiveLoopError('INVALID_INPUT', 'maxPerDay must be 1..50')
    }
    if (!(input.severityFloor >= 0 && input.severityFloor <= 1)) {
      throw new ProactiveLoopError('INVALID_INPUT', 'severityFloor must be 0..1')
    }
    const watch: Watch = {
      id: newId('wtc'),
      coworkerId: input.coworkerId,
      label: input.label.trim().slice(0, 120),
      signalKinds: [...new Set(input.signalKinds)],
      selector: input.selector ?? null,
      disposition: input.disposition,
      cooldownMinutes: input.cooldownMinutes,
      maxPerDay: input.maxPerDay,
      severityFloor: input.severityFloor,
      enabled: true,
      createdVia: input.createdVia ?? 'coworker_choice',
      createdAt: this.clock.nowIso(),
      firedAt: []
    }
    await this.state.mutate((state) => ({ ...state, watches: [...state.watches, watch] }))
    await appendEvent(this.events, 'watch_created', {
      watchId: watch.id,
      coworkerId: watch.coworkerId,
      label: watch.label
    })
    return watch
  }

  async list(coworkerId?: string): Promise<Watch[]> {
    const state = await this.state.read()
    return coworkerId === undefined
      ? [...state.watches]
      : state.watches.filter((watch) => watch.coworkerId === coworkerId)
  }

  async setEnabled(watchId: string, enabled: boolean): Promise<Watch> {
    const watch = await this.byId(watchId)
    const updated: Watch = { ...watch, enabled }
    await this.state.mutate((state) => ({
      ...state,
      watches: state.watches.map((entry) => (entry.id === watchId ? updated : entry))
    }))
    await appendEvent(this.events, enabled ? 'watch_enabled' : 'watch_disabled', { watchId })
    return updated
  }

  /**
   * The firing decision: the watch listens to the kind, the severity
   * crosses the floor, the cool-down elapsed and the per-day cap is not
   * reached. Otherwise it returns the honest reason it stayed silent.
   */
  async shouldFire(
    watchId: string,
    signal: { kind: SignalKind; severity: number },
    nowIso: string
  ): Promise<WatchVerdict> {
    if (!Number.isFinite(Date.parse(nowIso))) {
      throw new ProactiveLoopError('INVALID_INPUT', 'now must be an ISO date')
    }
    const watch = await this.byId(watchId)
    if (!watch.signalKinds.includes(signal.kind)) return { fire: false, reason: 'kind_mismatch' }
    if (signal.severity < watch.severityFloor) return { fire: false, reason: 'below_floor' }
    const lastFire = watch.firedAt[0]
    if (lastFire !== undefined) {
      const sinceMinutes = (Date.parse(nowIso) - Date.parse(lastFire)) / 60_000
      if (sinceMinutes < watch.cooldownMinutes) return { fire: false, reason: 'cooling_down' }
    }
    const dayStart = new Date(nowIso)
    dayStart.setUTCHours(0, 0, 0, 0)
    const firesToday = watch.firedAt.filter((at) => Date.parse(at) >= dayStart.getTime()).length
    if (firesToday >= watch.maxPerDay) return { fire: false, reason: 'daily_cap' }
    return { fire: true }
  }

  /** Records a firing (stamps history newest-first, capped at 50). */
  async recordFire(watchId: string, firedAt: string): Promise<Watch> {
    if (!Number.isFinite(Date.parse(firedAt))) {
      throw new ProactiveLoopError('INVALID_INPUT', 'firedAt must be an ISO date')
    }
    const watch = await this.byId(watchId)
    const updated: Watch = { ...watch, firedAt: [firedAt, ...watch.firedAt].slice(0, 50) }
    await this.state.mutate((state) => ({
      ...state,
      watches: state.watches.map((entry) => (entry.id === watchId ? updated : entry))
    }))
    await appendEvent(this.events, 'watch_fired', { watchId, firedAt })
    return updated
  }

  private async byId(watchId: string): Promise<Watch> {
    const found = (await this.state.read()).watches.find((watch) => watch.id === watchId)
    if (!found) throw new ProactiveLoopError('NOT_FOUND', `watch ${watchId} does not exist`)
    return found
  }
}

/* ── The initiative ledger ────────────────────────────────────────────── */

/** The legal transition table, enforced not documented. */
const INITIATIVE_TRANSITIONS: Readonly<Record<InitiativeStatus, readonly InitiativeStatus[]>> = {
  candidate: ['triaged', 'dismissed'],
  triaged: ['drafted', 'dismissed', 'parked'],
  drafted: ['dispatched', 'dismissed', 'parked'],
  dispatched: ['observed'],
  observed: ['settled'],
  settled: [],
  parked: ['triaged', 'dismissed'],
  dismissed: []
}

/** True when the lifecycle allows `from -> to`. */
export function canTransitionInitiative(from: InitiativeStatus, to: InitiativeStatus): boolean {
  return INITIATIVE_TRANSITIONS[from].includes(to)
}

/** Input shape for minting a candidate initiative. */
export interface CandidateInput {
  coworkerId: string
  watchId: string | null
  signalKinds: SignalKind[]
  title: string
  brief: string
  requiresApproval: boolean
  budgetCapMicros: number
}

function utcDayKey(nowIso: string): string {
  return nowIso.slice(0, 10)
}

/**
 * The initiative ledger: the governed lifecycle of self-initiated work.
 *
 * The daily budget fence is the dispatch authorisation: the ledger never
 * spends money (the engine does), but it refuses to authorise work the day
 * cannot pay for, and `recordSpend` books the actual cost.
 */
export class InitiativeLedger {
  constructor(
    private readonly state: ProactiveStateFile,
    private readonly events?: ProactiveEventSink,
    private readonly clock: ClockPort = new SystemClock()
  ) {}

  async propose(input: CandidateInput): Promise<Initiative> {
    if (input.signalKinds.length === 0) {
      throw new ProactiveLoopError('INVALID_INPUT', 'an initiative needs at least one signal kind')
    }
    if (input.title.trim().length === 0 || input.brief.trim().length === 0) {
      throw new ProactiveLoopError('INVALID_INPUT', 'title and brief cannot be empty')
    }
    if (!(input.budgetCapMicros >= 0)) {
      throw new ProactiveLoopError('INVALID_INPUT', 'budget cap cannot be negative')
    }
    const now = this.clock.nowIso()
    const initiative: Initiative = {
      id: newId('ini'),
      coworkerId: input.coworkerId,
      watchId: input.watchId,
      signalKinds: [...new Set(input.signalKinds)],
      title: input.title.slice(0, 160),
      brief: input.brief,
      status: 'candidate',
      requiresApproval: input.requiresApproval,
      approvalId: null,
      budgetCapMicros: input.budgetCapMicros,
      runId: null,
      createdAt: now,
      updatedAt: now,
      settledAt: null,
      outcome: null,
      revisitAt: null
    }
    await this.state.mutate((state) => ({
      ...state,
      initiatives: [...state.initiatives, initiative]
    }))
    await appendEvent(this.events, 'initiative_proposed', {
      initiativeId: initiative.id,
      coworkerId: initiative.coworkerId,
      title: initiative.title
    })
    return initiative
  }

  async get(initiativeId: string): Promise<Initiative> {
    const found = (await this.state.read()).initiatives.find((entry) => entry.id === initiativeId)
    if (!found) {
      throw new ProactiveLoopError('NOT_FOUND', `initiative ${initiativeId} does not exist`)
    }
    return found
  }

  /** Lists initiatives, newest first, with optional filters. */
  async list(filter: { status?: InitiativeStatus; coworkerId?: string } = {}): Promise<Initiative[]> {
    const state = await this.state.read()
    return state.initiatives
      .filter(
        (entry) =>
          (filter.status === undefined || entry.status === filter.status) &&
          (filter.coworkerId === undefined || entry.coworkerId === filter.coworkerId)
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  /** Generic legal transition with an optional patch. */
  async transition(
    initiativeId: string,
    to: InitiativeStatus,
    patch: Partial<Pick<Initiative, 'approvalId' | 'runId' | 'outcome' | 'revisitAt' | 'brief'>> = {}
  ): Promise<Initiative> {
    const now = this.clock.nowIso()
    let from: InitiativeStatus | null = null
    /* The read, the legality check and the write happen inside one serialized
       mutation: two concurrent transitions used to read the same snapshot and
       the later save silently dropped the earlier move. */
    const state = await this.state.mutate((current) => {
      const initiative = current.initiatives.find((entry) => entry.id === initiativeId)
      if (!initiative) {
        throw new ProactiveLoopError('NOT_FOUND', `initiative ${initiativeId} does not exist`)
      }
      if (!canTransitionInitiative(initiative.status, to)) {
        throw new ProactiveLoopError(
          'CONFLICT',
          `initiative ${initiativeId} cannot move ${initiative.status} -> ${to}`
        )
      }
      from = initiative.status
      const updated: Initiative = {
        ...initiative,
        ...patch,
        status: to,
        updatedAt: now,
        settledAt: to === 'settled' || to === 'dismissed' ? now : initiative.settledAt
      }
      return {
        ...current,
        initiatives: current.initiatives.map((entry) =>
          entry.id === initiativeId ? updated : entry
        )
      }
    })
    await appendEvent(this.events, 'initiative_transitioned', {
      initiativeId,
      from,
      to
    })
    return state.initiatives.find((entry) => entry.id === initiativeId) as Initiative
  }

  /**
   * Dispatch: the one transition with teeth.
   *
   * 1. the initiative must be `drafted` (or `triaged` when the brief was
   *    already actionable);
   * 2. a consequential initiative must carry an approval id - the approval
   *    broker owns the approval, the ledger only checks it is present;
   * 3. the master switch must not be paused;
   * 4. the daily proactive budget must have room for the estimate.
   */
  async dispatch(input: {
    initiativeId: string
    runId: string
    estimatedCostMicros: number
  }): Promise<Initiative> {
    if (!(input.estimatedCostMicros >= 0)) {
      throw new ProactiveLoopError('INVALID_INPUT', 'estimated cost cannot be negative')
    }
    const nowIso = this.clock.nowIso()
    const todayKey = utcDayKey(nowIso)
    let from: InitiativeStatus | null = null
    /* Every check and the write are one serialized mutation: checking the
       budget against an earlier read let two concurrent dispatches both see
       the same spend and each book its estimate over the other (the daily
       fence was bypassable by concurrency, and a double dispatch of one
       initiative was possible). */
    const state = await this.state.mutate((current) => {
      const initiative = current.initiatives.find((entry) => entry.id === input.initiativeId)
      if (!initiative) {
        throw new ProactiveLoopError(
          'NOT_FOUND',
          `initiative ${input.initiativeId} does not exist`
        )
      }
      if (initiative.status !== 'drafted' && initiative.status !== 'triaged') {
        throw new ProactiveLoopError(
          'CONFLICT',
          `initiative ${input.initiativeId} is ${initiative.status}, not dispatchable`
        )
      }
      if (initiative.requiresApproval && initiative.approvalId === null) {
        throw new ProactiveLoopError(
          'APPROVAL_REQUIRED',
          'this initiative is consequential and needs an approved approval before dispatch'
        )
      }
      if (current.paused) {
        throw new ProactiveLoopError('PAUSED', 'proactivity is paused; dispatch is refused')
      }
      const daySpend = current.spendDayKey === todayKey ? current.spendDayMicros : 0
      if (daySpend + input.estimatedCostMicros > current.dailyCapMicros) {
        throw new ProactiveLoopError(
          'BUDGET_EXCEEDED',
          `dispatching would cross the daily proactive ceiling (${daySpend} spent of ${current.dailyCapMicros})`
        )
      }
      from = initiative.status
      const updated: Initiative = {
        ...initiative,
        status: 'dispatched',
        runId: input.runId,
        updatedAt: nowIso
      }
      // One atomic write: the initiative moves AND the spend is booked, so a
      // crash cannot leave a dispatched run that was never charged.
      return {
        ...current,
        initiatives: current.initiatives.map((entry) =>
          entry.id === input.initiativeId ? updated : entry
        ),
        spendDayKey: todayKey,
        spendDayMicros: daySpend + input.estimatedCostMicros
      }
    })
    await appendEvent(this.events, 'initiative_transitioned', {
      initiativeId: input.initiativeId,
      from,
      to: 'dispatched'
    })
    return state.initiatives.find((entry) => entry.id === input.initiativeId) as Initiative
  }

  /** Records actual spend against today's budget (engine callback). */
  async recordSpend(costMicros: number): Promise<void> {
    if (!(costMicros >= 0)) {
      throw new ProactiveLoopError('INVALID_INPUT', 'cost cannot be negative')
    }
    const todayKey = utcDayKey(this.clock.nowIso())
    await this.state.mutate((state) => ({
      ...state,
      spendDayKey: todayKey,
      spendDayMicros: (state.spendDayKey === todayKey ? state.spendDayMicros : 0) + costMicros
    }))
  }

  /** True when the daily budget has room for the estimated cost. */
  async budgetHasRoom(estimatedCostMicros: number): Promise<boolean> {
    const state = await this.state.read()
    const todayKey = utcDayKey(this.clock.nowIso())
    const daySpend = state.spendDayKey === todayKey ? state.spendDayMicros : 0
    return daySpend + estimatedCostMicros <= state.dailyCapMicros
  }

  /** Settles with an outcome note (what changed in the world). */
  async settle(initiativeId: string, outcome: string): Promise<Initiative> {
    const current = await this.get(initiativeId)
    if (current.status !== 'observed' && current.status !== 'dispatched') {
      throw new ProactiveLoopError(
        'CONFLICT',
        `initiative ${initiativeId} is ${current.status}, not settleable (settle after observing)`
      )
    }
    if (current.status === 'dispatched') {
      await this.transition(initiativeId, 'observed')
    }
    return this.transition(initiativeId, 'settled', { outcome })
  }
}

/* ── The nudge ledger ──────────────────────────────────────────────────── */

/** Resolved nudges are history for this long, then pruned on the next write. */
export const DEFAULT_NUDGE_RETENTION_DAYS = 30

/** Input shape for opening a nudge. */
export interface NudgeInput {
  ownerId: string
  owedTo: string | null
  what: string
  subjectId: string | null
  dueAt: string
}

/** One escalation the engine should deliver this pass. */
export interface EscalationDue {
  nudge: Nudge
  toRung: 1 | 2 | 3
}

/**
 * The nudge ledger: follow-ups climb rung 0 (invisible) -> 1 (owner) ->
 * 2 (manager) -> 3 (human), one rung at a time and no faster than the
 * rung cool-down. Delivery is the engine's job; the rung advances only
 * when `confirmEscalation` records it.
 *
 * Resolved nudges are kept for `retentionDays` (default 30) as history and
 * dropped on the next nudge write after that - the document is otherwise
 * unbounded (every delivered follow-up stayed forever, and every write
 * rewrites the whole file).
 */
export class NudgeLedger {
  constructor(
    private readonly state: ProactiveStateFile,
    private readonly events?: ProactiveEventSink,
    private readonly rungCooldownMinutes = 240,
    private readonly clock: ClockPort = new SystemClock(),
    private readonly retentionDays = DEFAULT_NUDGE_RETENTION_DAYS
  ) {}

  /** Drop resolved nudges resolved longer ago than the retention window. */
  private withRetention(state: ProactiveLoopState): ProactiveLoopState {
    if (!(this.retentionDays > 0)) return state
    const cutoff = Date.parse(this.clock.nowIso()) - this.retentionDays * 86_400_000
    const kept = state.nudges.filter(
      (nudge) => nudge.resolvedAt === null || Date.parse(nudge.resolvedAt) >= cutoff
    )
    return kept.length === state.nudges.length ? state : { ...state, nudges: kept }
  }

  async open(input: NudgeInput): Promise<Nudge> {
    if (input.what.trim().length === 0) {
      throw new ProactiveLoopError('INVALID_INPUT', 'a nudge needs a "what"')
    }
    if (!input.ownerId) throw new ProactiveLoopError('INVALID_INPUT', 'a nudge needs an owner')
    if (!Number.isFinite(Date.parse(input.dueAt))) {
      throw new ProactiveLoopError('INVALID_INPUT', 'dueAt must be an ISO date')
    }
    const nudge: Nudge = {
      id: newId('ndg'),
      ownerId: input.ownerId,
      owedTo: input.owedTo ?? null,
      what: input.what.slice(0, 200),
      subjectId: input.subjectId,
      rung: 0,
      createdAt: this.clock.nowIso(),
      dueAt: input.dueAt,
      escalatedAt: null,
      resolvedAt: null,
      resolution: null
    }
    await this.state.mutate((state) =>
      this.withRetention({ ...state, nudges: [...state.nudges, nudge] })
    )
    await appendEvent(this.events, 'nudge_opened', {
      nudgeId: nudge.id,
      ownerId: nudge.ownerId,
      what: nudge.what
    })
    return nudge
  }

  /** Lists open nudges, optionally by owner. */
  async openList(ownerId?: string): Promise<Nudge[]> {
    const state = await this.state.read()
    return state.nudges.filter(
      (nudge) =>
        nudge.resolvedAt === null && (ownerId === undefined || nudge.ownerId === ownerId)
    )
  }

  /**
   * Resolves a nudge (`delivered`, `cancelled`, `superseded`). Resolving
   * twice throws - a resolved follow-up stays resolved; if the work
   * reopens, open a new nudge.
   */
  async resolve(
    nudgeId: string,
    resolution: 'delivered' | 'cancelled' | 'superseded'
  ): Promise<Nudge> {
    const outcome: { resolved: Nudge | null; missing: boolean; already: boolean } = {
      resolved: null,
      missing: false,
      already: false
    }
    await this.state.mutate((state) => {
      const current = state.nudges.find((entry) => entry.id === nudgeId)
      if (!current) {
        outcome.missing = true
        return state
      }
      if (current.resolvedAt !== null) {
        outcome.already = true
        outcome.resolved = current
        return state
      }
      const resolved: Nudge = {
        ...current,
        resolvedAt: this.clock.nowIso(),
        resolution
      }
      outcome.resolved = resolved
      return this.withRetention({
        ...state,
        nudges: state.nudges.map((entry) => (entry.id === nudgeId ? resolved : entry))
      })
    })
    if (outcome.missing) {
      throw new ProactiveLoopError('NOT_FOUND', `nudge ${nudgeId} does not exist`)
    }
    if (outcome.already) {
      throw new ProactiveLoopError('CONFLICT', `nudge ${nudgeId} is already resolved`)
    }
    await appendEvent(this.events, 'nudge_resolved', { nudgeId, resolution })
    return outcome.resolved as Nudge
  }

  /**
   * The escalation pass: every late nudge whose next rung is due (cool-down
   * elapsed or never escalated). Pure decision - delivery is the engine's
   * job, and the rung only advances when `confirmEscalation` records it.
   */
  async escalateDue(nowIso: string): Promise<EscalationDue[]> {
    const nowMs = Date.parse(nowIso)
    if (!Number.isFinite(nowMs)) throw new ProactiveLoopError('INVALID_INPUT', 'now must be an ISO date')
    const open = await this.openList()
    const due: EscalationDue[] = []
    for (const nudge of open) {
      const lateness = nowMs - Date.parse(nudge.dueAt)
      if (lateness <= 0) continue
      const targetRung = lateness < 4 * 3_600_000 ? 1 : lateness < 48 * 3_600_000 ? 2 : 3
      if (targetRung <= nudge.rung) continue
      if (
        nudge.escalatedAt !== null &&
        nowMs - Date.parse(nudge.escalatedAt) < this.rungCooldownMinutes * 60_000
      ) {
        continue
      }
      due.push({ nudge, toRung: Math.min(3, targetRung) as 1 | 2 | 3 })
    }
    return due
  }

  /**
   * Records a delivered escalation (stamps the rung + time). Idempotent: a
   * concurrent sweep that already recorded this rung (or a higher one)
   * gets the current record back instead of a CONFLICT - two overlapping
   * sweeps used to double-deliver and then abort the whole pass on the
   * second confirm. A resolved nudge is still a CONFLICT.
   */
  async confirmEscalation(nudgeId: string, toRung: 1 | 2 | 3): Promise<Nudge> {
    if (toRung !== 1 && toRung !== 2 && toRung !== 3) {
      throw new ProactiveLoopError('INVALID_INPUT', 'a rung is 1, 2 or 3')
    }
    const outcome: {
      current: Nudge | null
      missing: boolean
      resolved: boolean
      changed: boolean
    } = { current: null, missing: false, resolved: false, changed: false }
    /* The read, the rung check and the write are one serialized mutation:
       checking against an earlier read let two sweeps both pass and both
       stamp the same nudge. */
    await this.state.mutate((state) => {
      const current = state.nudges.find((entry) => entry.id === nudgeId)
      if (!current) {
        outcome.missing = true
        return state
      }
      if (current.resolvedAt !== null) {
        outcome.resolved = true
        outcome.current = current
        return state
      }
      if (toRung <= current.rung) {
        outcome.current = current
        return state
      }
      const updated: Nudge = { ...current, rung: toRung, escalatedAt: this.clock.nowIso() }
      outcome.current = updated
      outcome.changed = true
      return this.withRetention({
        ...state,
        nudges: state.nudges.map((entry) => (entry.id === nudgeId ? updated : entry))
      })
    })
    if (outcome.missing) {
      throw new ProactiveLoopError('NOT_FOUND', `nudge ${nudgeId} does not exist`)
    }
    if (outcome.resolved) {
      throw new ProactiveLoopError('CONFLICT', `nudge ${nudgeId} is already resolved`)
    }
    if (outcome.changed) {
      await appendEvent(this.events, 'nudge_escalated', { nudgeId, toRung })
    }
    return outcome.current as Nudge
  }

  private async byId(nudgeId: string): Promise<Nudge> {
    const found = (await this.state.read()).nudges.find((nudge) => nudge.id === nudgeId)
    if (!found) throw new ProactiveLoopError('NOT_FOUND', `nudge ${nudgeId} does not exist`)
    return found
  }
}

/* ── The heartbeat loop ────────────────────────────────────────────────── */

export interface HeartbeatOptions {
  /** Base cycle period, before jitter. */
  periodMs: number
  /** Jitter fraction (0.2 = +/-20%). */
  jitter: number
  /** The bar a signal must clear to appear in the brief's scored list. */
  actionFloor: number
  /** Proactive briefs are capped at this many characters. */
  maxBriefChars: number
}

export const DEFAULT_HEARTBEAT_OPTIONS: HeartbeatOptions = {
  periodMs: 15 * 60_000,
  jitter: 0.2,
  actionFloor: 0.5,
  maxBriefChars: 4000
}

/** What one heartbeat cycle decided. */
export type HeartbeatDecision = 'quiet' | 'candidate' | 'nudge' | 'escalate' | 'surface_only'

/** One heartbeat cycle's record. */
export interface HeartbeatBrief {
  coworkerId: string
  cycle: number
  startedAt: string
  signals: Signal[]
  scored: Array<{ kind: SignalKind; score: number }>
  decision: HeartbeatDecision
  initiativeId: string | null
  /** True when the cycle ended with no visible output. */
  quiet: boolean
}

/**
 * One per-coworker heartbeat machine. A cycle gathers, scores, filters
 * through the coworker's watches and decides at most ONE action -
 * interrupt discipline is the whole point. A cycle that ends without an
 * initiative or a submission is `quiet`, and a quiet streak is a feature:
 * the absence of pings is information the human can trust.
 */
export class HeartbeatLoop {
  private readonly coworkerId: string
  private readonly state: ProactiveStateFile
  private readonly watches: WatchLedger
  private readonly initiatives: InitiativeLedger
  private readonly ports: ProactiveLoopPorts
  private readonly clock: ClockPort
  private readonly collector: SignalCollector
  private readonly options: HeartbeatOptions
  private timer: NodeJS.Timeout | null = null
  private running = false
  /** Set by stop(); a cycle already in flight must not re-arm the timer. */
  private stopped = false

  constructor(input: {
    coworkerId: string
    stateFile: ProactiveStateFile
    watches: WatchLedger
    initiatives: InitiativeLedger
    ports: ProactiveLoopPorts
    options?: Partial<HeartbeatOptions>
  }) {
    this.coworkerId = input.coworkerId
    this.state = input.stateFile
    this.watches = input.watches
    this.initiatives = input.initiatives
    this.ports = input.ports
    this.clock = input.ports.clock ?? new SystemClock()
    this.collector = new SignalCollector()
    this.options = { ...DEFAULT_HEARTBEAT_OPTIONS, ...input.options }
  }

  /** Schedules the loop. Idempotent: a running loop is not double-scheduled. */
  start(): void {
    this.stopped = false
    if (this.timer !== null) return
    this.schedule()
  }

  /** Stops the loop. A stopped loop keeps its counters. */
  stop(): void {
    this.stopped = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  get isRunning(): boolean {
    return this.timer !== null || this.running
  }

  private schedule(): void {
    /* stop() during a cycle used to be undone by that cycle's finally, which
       re-armed the timer. The stopped flag (cleared by start()) is the guard,
       and the timer check keeps a start() during an in-flight cycle from
       double-scheduling. */
    if (this.stopped || this.timer !== null) return
    const jitter = 1 + (Math.random() * 2 - 1) * this.options.jitter
    const delay = Math.max(5_000, Math.round(this.options.periodMs * jitter))
    this.timer = setTimeout(() => {
      this.timer = null
      /* A failed cycle must not become an unhandled rejection (which can take
       * the whole main process down) and must not stop the loop: log it, then
       * schedule the next beat from `finally`. */
      void this.cycle()
        .catch((error) => {
          console.warn('[proactiveLoop] heartbeat cycle failed:', error)
        })
        .finally(() => this.schedule())
    }, delay)
    this.timer.unref?.()
  }

  /** Runs one cycle and records the brief (also the manual "check now" path). */
  async cycle(): Promise<HeartbeatBrief> {
    if (this.running) return this.idleBrief()
    this.running = true
    try {
      const state = await this.state.read()
      if (state.paused) return this.idleBrief()
      const heartbeatState = state.heartbeats[this.coworkerId] ?? {
        cycle: 0,
        lastAt: new Date(0).toISOString(),
        quietStreak: 0
      }
      const now = () => this.clock.now()
      const signals = dedupeSignals([
        ...this.collector.fromTasks(await this.ports.tasks(), now),
        ...this.collector.fromGoals(await this.ports.goals(), now),
        ...this.collector.fromResponsibilities(await this.ports.responsibilities(), now),
        ...this.collector.fromInbox(await this.ports.inbox(), now),
        ...this.collector.fromBudget(await this.ports.budget(), now),
        ...(this.ports.rsirals
          ? this.collector.fromRsirals(await this.ports.rsirals(), now)
          : [])
      ])
      const mine = signals.filter(
        (signal) =>
          signal.forCoworkerId === null || signal.forCoworkerId === this.coworkerId
      )
      const scored = mine
        .map((signal) => ({ kind: signal.kind, score: signal.severity }))
        .filter((entry) => entry.score >= this.options.actionFloor)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)

      const watches = (await this.watches.list(this.coworkerId)).filter((watch) => watch.enabled)
      const nowIso = this.clock.nowIso()

      // At most one action per cycle: the strongest signal whose watch
      // agrees to fire. `mine` is already sorted strongest-first.
      let decision: HeartbeatDecision = 'quiet'
      let initiativeId: string | null = null
      for (const signal of mine) {
        const watch = this.watchForSignal(watches, signal)
        if (!watch) continue
        const verdict = await this.watches.shouldFire(
          watch.id,
          { kind: signal.kind, severity: signal.severity },
          nowIso
        )
        if (!verdict.fire) continue
        if (watch.disposition === 'draft_initiative') {
          const initiative = await this.initiatives.propose({
            coworkerId: this.coworkerId,
            watchId: watch.id,
            signalKinds: [signal.kind],
            title: signalTitle(signal),
            brief: this.briefFor(signal, watch),
            requiresApproval: false,
            budgetCapMicros: 250_000
          })
          initiativeId = initiative.id
          decision = 'candidate'
        } else if (watch.disposition === 'message_owner') {
          await this.ports.submit({
            coworkerId: this.coworkerId,
            prompt: this.briefFor(signal, watch),
            refId: watch.id,
            lane: 'main'
          })
          decision = 'candidate'
        } else {
          decision = 'surface_only'
        }
        await this.watches.recordFire(watch.id, nowIso)
        break
      }

      const quiet = decision === 'quiet'
      const brief: HeartbeatBrief = {
        coworkerId: this.coworkerId,
        cycle: heartbeatState.cycle + 1,
        startedAt: nowIso,
        signals: mine.slice(0, 20),
        scored,
        decision,
        initiativeId,
        quiet
      }
      await this.state.mutate((current) => ({
        ...current,
        heartbeats: {
          ...current.heartbeats,
          [this.coworkerId]: {
            cycle: heartbeatState.cycle + 1,
            lastAt: nowIso,
            quietStreak: quiet ? heartbeatState.quietStreak + 1 : 0
          }
        }
      }))
      return brief
    } finally {
      this.running = false
    }
  }

  /** The strongest watch that listens to this signal, when any. */
  private watchForSignal(watches: Watch[], signal: Signal): Watch | null {
    const listening = watches.filter(
      (watch) => watch.signalKinds.includes(signal.kind) && signal.severity >= watch.severityFloor
    )
    if (listening.length === 0) return null
    return listening.reduce((a, b) => (b.severityFloor > a.severityFloor ? b : a))
  }

  private briefFor(signal: Signal, watch: Watch): string {
    const ctx = signal.context as Record<string, unknown> | null
    const ctxLine =
      ctx && typeof ctx === 'object'
        ? Object.entries(ctx)
            .slice(0, 6)
            .map(([key, value]) => `${key}: ${String(value).slice(0, 120)}`)
            .join('; ')
        : ''
    return [
      `Standing watch "${watch.label}" fired on a ${signal.kind} signal (severity ${signal.severity.toFixed(2)}).`,
      ctxLine ? `Context - ${ctxLine}.` : '',
      'You are the natural owner. Look once, act if the situation warrants it, and end quietly when nothing needs doing.'
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, this.options.maxBriefChars)
  }

  private async idleBrief(): Promise<HeartbeatBrief> {
    const state = await this.state.read()
    const heartbeatState = state.heartbeats[this.coworkerId] ?? {
      cycle: 0,
      lastAt: new Date(0).toISOString(),
      quietStreak: 0
    }
    return {
      coworkerId: this.coworkerId,
      cycle: heartbeatState.cycle,
      startedAt: this.clock.nowIso(),
      signals: [],
      scored: [],
      decision: 'quiet',
      initiativeId: null,
      quiet: true
    }
  }
}

/** Human-facing title for a signal-led initiative. */
function signalTitle(signal: Signal): string {
  const ctx = signal.context as Record<string, unknown> | null
  const title =
    ctx && typeof ctx.title === 'string'
      ? ctx.title
      : ctx && typeof ctx.area === 'string'
        ? ctx.area
        : signal.kind
  return `${signal.kind.replace(/_/g, ' ')}: ${title}`.slice(0, 160)
}

/* ── The cadence engine ────────────────────────────────────────────────── */

/** The operating rhythm events the cadence engine emits. */
export type CadenceKind =
  | 'daily_standup'
  | 'weekly_business_review'
  | 'weekly_pipeline_review'
  | 'monthly_board_pack'
  | 'monthly_finance_close'
  | 'quarterly_planning'
  | 'quarterly_security_review'
  | 'annual_charter_review'

/** One cadence occurrence handed to the scheduler as a routine firing. */
export interface CadenceEvent {
  kind: CadenceKind
  /** Occurrence id (kind + scheduled time, stable across restarts). */
  occurrenceId: string
  scheduledFor: string
  chairId: string
  attendeeIds: string[]
  agenda: string[]
}

/** One cadence definition the engine runs. */
export interface CadenceDefinition {
  kind: CadenceKind
  /** Which days the occurrence falls on. */
  on: 'daily' | 'weekly' | 'monthly' | 'quarterly'
  /** Hour of day (UTC) the occurrence fires. */
  hourUtc: number
  /** The chair. */
  chairId: string
  /** Attendees whose signals feed the agenda. */
  attendeeIds: string[]
  /** The standing agenda, in order. */
  agenda: string[]
  /** How late (hours) an occurrence may run before it is skipped. */
  skipAfterHours: number
}

/** The stock operating rhythm the company module instantiates. */
export function defaultCadence(chairs: {
  ceoId: string
  cooId: string
  cfoId: string
  ctoId: string
  engineeringIds: string[]
  revenueIds: string[]
}): CadenceDefinition[] {
  return [
    {
      kind: 'daily_standup',
      on: 'daily',
      hourUtc: 9,
      chairId: chairs.cooId,
      attendeeIds: [...chairs.engineeringIds, ...chairs.revenueIds],
      agenda: [
        'What moved since yesterday (each attendee: one signal, one sentence).',
        'What is stuck and needs a decision (escalations only).',
        'What each attendee commits to today (one commitment each).'
      ],
      skipAfterHours: 6
    },
    {
      kind: 'weekly_business_review',
      on: 'weekly',
      hourUtc: 14,
      chairId: chairs.ceoId,
      attendeeIds: [chairs.cooId, chairs.cfoId, chairs.ctoId],
      agenda: [
        'Roll up the week: goal progress, initiative outcomes, nudge escalations.',
        'Where are we off-plan? Name the top three frictions.',
        'One decision to make this week - draft it for the charter DACI table.'
      ],
      skipAfterHours: 24
    },
    {
      kind: 'weekly_pipeline_review',
      on: 'weekly',
      hourUtc: 15,
      chairId: chairs.ceoId,
      attendeeIds: chairs.revenueIds,
      agenda: [
        'Pipeline hygiene: every account has a next step, an owner and a date.',
        'Follow-ups due: which nudge rung is each at.',
        'One piece of outreach worth copying company-wide.'
      ],
      skipAfterHours: 24
    },
    {
      kind: 'monthly_board_pack',
      on: 'monthly',
      hourUtc: 10,
      chairId: chairs.ceoId,
      attendeeIds: [chairs.cfoId],
      agenda: [
        'Assemble the board pack: mission, KPIs vs targets, spend vs budget, risks.',
        'Write the CEO letter: what changed, what was learned, what is next.',
        'File the pack in the shared drive and open review nudges for the executives.'
      ],
      skipAfterHours: 72
    },
    {
      kind: 'monthly_finance_close',
      on: 'monthly',
      hourUtc: 11,
      chairId: chairs.cfoId,
      attendeeIds: [],
      agenda: [
        'Reconcile the month: spend by department vs monthly budgets.',
        'Flag every coworker above 80% of their monthly envelope.',
        'Draft next month envelopes with a one-line rationale each.'
      ],
      skipAfterHours: 72
    },
    {
      kind: 'quarterly_planning',
      on: 'quarterly',
      hourUtc: 9,
      chairId: chairs.ceoId,
      attendeeIds: [chairs.cooId, chairs.cfoId, chairs.ctoId],
      agenda: [
        'Score last quarter: every company goal achieved, missed or retired - with reasons.',
        'Set next quarter company goals from the charter mission; cap at three.',
        'Assign owners and first tasks; open the goal records in the tree.'
      ],
      skipAfterHours: 168
    },
    {
      kind: 'quarterly_security_review',
      on: 'quarterly',
      hourUtc: 13,
      chairId: chairs.ctoId,
      attendeeIds: [],
      agenda: [
        'Read the harness act log: every blocked act this quarter, grouped by wall.',
        'Re-check every approval still open; settle or cancel stale ones.',
        'Rotate anything that looks hot: keys, tokens, confined roots.'
      ],
      skipAfterHours: 168
    },
    {
      kind: 'annual_charter_review',
      on: 'quarterly',
      hourUtc: 16,
      chairId: chairs.ceoId,
      attendeeIds: [chairs.cooId],
      agenda: [
        'Re-read the charter end to end. One question: would we still sign it?',
        'Propose amendments as initiatives (they are consequential - approvals required).',
        'Retire principles that no longer earn their place.'
      ],
      skipAfterHours: 720
    }
  ]
}

/**
 * The cadence engine: computes occurrences on a rolling 14-day horizon and
 * fires each due occurrence once. Occurrence ids are stable
 * (`kind#scheduledFor`), so a restart cannot double-fire: due() filters by
 * the recorded fired set.
 */
export class CadenceEngine {
  private definitionsList: CadenceDefinition[]
  private readonly state: ProactiveStateFile
  private readonly events?: ProactiveEventSink
  private readonly submit: ProactiveLoopPorts['submit']
  private readonly clock: ClockPort
  /** The pass in flight, shared by every caller until it settles. */
  private pass: Promise<string[]> | null = null

  constructor(input: {
    definitions: CadenceDefinition[]
    stateFile: ProactiveStateFile
    submit: ProactiveLoopPorts['submit']
    events?: ProactiveEventSink
    clock?: ClockPort
  }) {
    this.definitionsList = input.definitions
    this.state = input.stateFile
    this.events = input.events
    this.submit = input.submit
    this.clock = input.clock ?? new SystemClock()
  }

  /** The occurrences on the rolling 14-day horizon, sorted by time. */
  horizon(now = this.clock.now()): Array<{ definition: CadenceDefinition; occurrence: CadenceEvent }> {
    const out: Array<{ definition: CadenceDefinition; occurrence: CadenceEvent }> = []
    for (const definition of this.definitionsList) {
      for (const periodStart of this.periodStarts(definition, now)) {
        const scheduledForMs = periodStart + definition.hourUtc * 3_600_000
        const scheduledFor = new Date(scheduledForMs).toISOString()
        out.push({
          definition,
          occurrence: {
            kind: definition.kind,
            occurrenceId: `${definition.kind}#${scheduledFor}`,
            scheduledFor,
            chairId: definition.chairId,
            attendeeIds: definition.attendeeIds,
            agenda: definition.agenda
          }
        })
      }
    }
    return out.sort((a, b) => a.occurrence.scheduledFor.localeCompare(b.occurrence.scheduledFor))
  }

  /** Midnight UTC of each due day/week/month/quarter inside the horizon. */
  private periodStarts(definition: CadenceDefinition, now: Date): number[] {
    const starts: number[] = []
    const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
    for (let day = 0; day < 14; day++) {
      const candidate = new Date(cursor.getTime() + day * 86_400_000)
      if (definition.on === 'daily') {
        starts.push(candidate.getTime())
      } else if (definition.on === 'weekly') {
        if (candidate.getUTCDay() === 1) starts.push(candidate.getTime())
      } else if (definition.on === 'monthly') {
        if (candidate.getUTCDate() === 1) starts.push(candidate.getTime())
      } else if (definition.on === 'quarterly') {
        const month = candidate.getUTCMonth()
        if (candidate.getUTCDate() === 1 && (month === 0 || month === 3 || month === 6 || month === 9)) {
          starts.push(candidate.getTime())
        }
      }
    }
    return starts
  }

  /** Replaces the cadence definitions (install-time + tests). */
  setDefinitions(definitions: CadenceDefinition[]): void {
    this.definitionsList = definitions
  }

  /** The current definitions, read-only. */
  definitions(): readonly CadenceDefinition[] {
    return this.definitionsList
  }

  /**
   * The due pass: fires every occurrence whose time has come, once, and
   * records it before delivering it (a crash mid-pass cannot double-fire the
   * ones already delivered - the trade is that a crash between the record
   * and the delivery loses that occurrence once its skip window passes;
   * a duplicate meeting dispatch is the worse failure). Returns the fired ids.
   *
   * Single-flight: the interval tick and a manual "check now" share one
   * pass. Two overlapping passes used to read the same unfired set and both
   * deliver the same occurrence.
   */
  due(): Promise<string[]> {
    if (this.pass !== null) return this.pass
    const pass = this.runDue().finally(() => {
      if (this.pass === pass) this.pass = null
    })
    this.pass = pass
    return pass
  }

  private async runDue(): Promise<string[]> {
    const state = await this.state.read()
    if (state.paused) return []
    const fired = new Set(state.firedOccurrences)
    const now = this.clock.now()
    const todayKey = now.toISOString().slice(0, 10)
    const firedNow: string[] = []
    for (const { definition, occurrence } of this.horizon(now)) {
      if (fired.has(occurrence.occurrenceId)) continue
      const dueMs = Date.parse(occurrence.scheduledFor)
      if (dueMs > now.getTime()) continue
      const lateHours = (now.getTime() - dueMs) / 3_600_000
      if (lateHours > definition.skipAfterHours) continue
      // The day's proactive budget is a hard stop: a cadence event that
      // cannot be paid for waits for the next pass (the horizon keeps it
      // for as long as its skip window allows).
      const current = await this.state.read()
      const daySpend = current.spendDayKey === todayKey ? current.spendDayMicros : 0
      if (daySpend >= current.dailyCapMicros) break
      /* Reserve the occurrence atomically BEFORE firing. The mutate closure
         re-checks the recorded set against the latest document, so a second
         pass (a tick that slipped past single-flight, or another instance on
         the same profile) sees the reservation and skips instead of
         delivering a duplicate. */
      let reserved = false
      await this.state.mutate((s) => {
        if (s.firedOccurrences.includes(occurrence.occurrenceId)) return s
        reserved = true
        return {
          ...s,
          firedOccurrences: [...s.firedOccurrences, occurrence.occurrenceId].slice(-500)
        }
      })
      if (!reserved) continue
      try {
        await this.fire(occurrence)
      } catch (error) {
        // Delivery failed: release the reservation so a later pass retries it.
        await this.state
          .mutate((s) => ({
            ...s,
            firedOccurrences: s.firedOccurrences.filter((id) => id !== occurrence.occurrenceId)
          }))
          .catch(() => undefined)
        throw error
      }
      firedNow.push(occurrence.occurrenceId)
      fired.add(occurrence.occurrenceId)
    }
    return firedNow
  }

  private async fire(occurrence: CadenceEvent): Promise<void> {
    const agendaLines = occurrence.agenda.map((line, index) => `${index + 1}. ${line}`).join('\n')
    const prompt = [
      `Cadence: ${occurrence.kind.replace(/_/g, ' ')} (occurrence ${occurrence.occurrenceId}).`,
      `You chair this. Attendees: ${occurrence.attendeeIds.length}.`,
      '',
      agendaLines,
      '',
      'Run the meeting: gather the signals, produce the output, end with the committed next steps. File anything durable in the shared drive.'
    ].join('\n')
    await this.submit({
      coworkerId: occurrence.chairId,
      prompt,
      refId: occurrence.occurrenceId,
      lane: 'routine'
    })
    await appendEvent(this.events, 'cadence_fired', {
      kind: occurrence.kind,
      occurrenceId: occurrence.occurrenceId,
      chairId: occurrence.chairId
    })
  }
}

/* ── The engine facade ────────────────────────────────────────────────── */

export interface ProactiveLoopOptions {
  ports: ProactiveLoopPorts
  /** Test/embedding override; production resolves lazily under getPaths(). */
  stateFile?: ProactiveStateFile
  heartbeat?: Partial<HeartbeatOptions>
  /** Nudge rung cool-down, minutes (default 240). */
  nudgeRungCooldownMinutes?: number
  /** Days a resolved nudge stays as history before the next write prunes it (default 30). */
  nudgeRetentionDays?: number
  /** Seed for a fresh state document (existing documents keep their cap). */
  dailyCapMicros?: number
  /** Initial cadence definitions (install more with installCadence). */
  cadence?: CadenceDefinition[]
}

/**
 * The composition point: one state document, one watch/initiative/nudge
 * ledger set, one heartbeat loop per watched coworker and one cadence
 * scheduler tick. The master switch (`paused`) freezes everything -
 * heartbeats return quiet briefs, cadence passes return empty, nudge sweeps
 * return empty and initiative dispatch is refused.
 */
export class ProactiveLoop {
  private readonly state: ProactiveStateFile
  private readonly ports: ProactiveLoopPorts
  private readonly watchLedger: WatchLedger
  private readonly initiativeLedger: InitiativeLedger
  private readonly nudgeLedger: NudgeLedger
  private readonly cadenceEngine: CadenceEngine
  private readonly heartbeatOptions: HeartbeatOptions
  private readonly loops = new Map<string, HeartbeatLoop>()
  private cadenceTimer: NodeJS.Timeout | null = null
  private nudgeTimer: NodeJS.Timeout | null = null
  /** The nudge sweep in flight, shared by interval ticks and manual runs. */
  private nudgeSweep: Promise<EscalationDue[]> | null = null
  private managerResolver: ((coworkerId: string) => string | null | Promise<string | null>) | null = null

  constructor(options: ProactiveLoopOptions) {
    this.ports = options.ports
    this.state = options.stateFile ?? new ProactiveStateFile(undefined, options.dailyCapMicros)
    const clock = options.ports.clock ?? new SystemClock()
    this.watchLedger = new WatchLedger(this.state, options.ports.events, clock)
    this.initiativeLedger = new InitiativeLedger(this.state, options.ports.events, clock)
    this.nudgeLedger = new NudgeLedger(
      this.state,
      options.ports.events,
      options.nudgeRungCooldownMinutes,
      clock,
      options.nudgeRetentionDays
    )
    this.cadenceEngine = new CadenceEngine({
      definitions: options.cadence ?? [],
      stateFile: this.state,
      submit: options.ports.submit,
      events: options.ports.events,
      clock
    })
    this.heartbeatOptions = { ...DEFAULT_HEARTBEAT_OPTIONS, ...options.heartbeat }
  }

  /* -- ledgers ---------------------------------------------------------- */

  get watches(): WatchLedger {
    return this.watchLedger
  }

  get initiatives(): InitiativeLedger {
    return this.initiativeLedger
  }

  get nudges(): NudgeLedger {
    return this.nudgeLedger
  }

  /* -- lifecycle -------------------------------------------------------- */

  /** True when the loop is globally paused. */
  async paused(): Promise<boolean> {
    return (await this.state.read()).paused
  }

  /** Freezes every loop, the cadence and initiative dispatch. */
  async setPaused(paused: boolean): Promise<void> {
    await this.state.mutate((state) => ({ ...state, paused }))
    if (paused) {
      for (const loop of this.loops.values()) loop.stop()
    } else {
      await this.syncLoops()
    }
  }

  /** Sets the daily proactive ceiling for future dispatch fencing. */
  async setDailyCap(dailyCapMicros: number): Promise<void> {
    if (!(dailyCapMicros >= 0)) {
      throw new ProactiveLoopError('INVALID_INPUT', 'dailyCapMicros cannot be negative')
    }
    await this.state.mutate((state) => ({ ...state, dailyCapMicros }))
  }

  /**
   * Starts a heartbeat loop for every coworker with standing watches.
   * Idempotent per coworker; stops loops whose coworker no longer has one.
   */
  async syncLoops(): Promise<string[]> {
    const watched = new Set((await this.watchLedger.list()).map((watch) => watch.coworkerId))
    const running: string[] = []
    for (const coworkerId of watched) {
      if (this.loops.has(coworkerId)) continue
      const loop = this.loopFor(coworkerId)
      this.loops.set(coworkerId, loop)
      loop.start()
      running.push(coworkerId)
    }
    for (const [coworkerId, loop] of this.loops) {
      if (!watched.has(coworkerId)) {
        loop.stop()
        this.loops.delete(coworkerId)
      }
    }
    return running
  }

  private loopFor(coworkerId: string): HeartbeatLoop {
    return new HeartbeatLoop({
      coworkerId,
      stateFile: this.state,
      watches: this.watchLedger,
      initiatives: this.initiativeLedger,
      ports: this.ports,
      options: this.heartbeatOptions
    })
  }

  /** Runs one manual heartbeat for a coworker ("check now"). */
  async beatOnce(coworkerId: string): Promise<HeartbeatBrief> {
    const loop = this.loops.get(coworkerId)
    if (loop) return loop.cycle()
    return this.loopFor(coworkerId).cycle()
  }

  /* -- cadence ---------------------------------------------------------- */

  /** Installs cadence definitions (replaces the current set). */
  installCadence(definitions: CadenceDefinition[]): void {
    this.cadenceEngine.setDefinitions(definitions)
  }

  /** The current cadence definitions, read-only. */
  cadenceDefinitions(): readonly CadenceDefinition[] {
    return this.cadenceEngine.definitions()
  }

  /** Fires due cadence occurrences once, on demand (scheduler adapter). */
  async cadencePass(): Promise<string[]> {
    return this.cadenceEngine.due()
  }

  /** Starts the cadence + nudge sweeps on their intervals. */
  start(): void {
    this.stop()
    this.cadenceTimer = setInterval(() => {
      void this.cadencePass().catch(() => undefined)
    }, 60_000)
    this.cadenceTimer.unref?.()
    this.nudgeTimer = setInterval(() => {
      void this.escalateNudges().catch(() => undefined)
    }, 5 * 60_000)
    this.nudgeTimer.unref?.()
  }

  /** Stops every timer and loop. */
  stop(): void {
    if (this.cadenceTimer !== null) {
      clearInterval(this.cadenceTimer)
      this.cadenceTimer = null
    }
    if (this.nudgeTimer !== null) {
      clearInterval(this.nudgeTimer)
      this.nudgeTimer = null
    }
    for (const loop of this.loops.values()) loop.stop()
    this.loops.clear()
  }

  /* -- nudges ----------------------------------------------------------- */

  /**
   * The escalation sweep: escalates every due nudge one rung at a time,
   * delivering through the submission port. Rung 1 talks to the owner;
   * rung 2 to the manager (the port resolves it); rung 3 surfaces to the
   * human as a direct mention.
   *
   * Single-flight: the 5-minute interval and a manual sweep share one pass,
   * so two overlapping sweeps cannot both deliver the same nudge. One
   * nudge's confirm failing (it was resolved or escalated elsewhere while
   * this pass was delivering) skips that nudge instead of aborting the rest.
   */
  escalateNudges(): Promise<EscalationDue[]> {
    if (this.nudgeSweep !== null) return this.nudgeSweep
    const sweep = this.runEscalateNudges().finally(() => {
      if (this.nudgeSweep === sweep) this.nudgeSweep = null
    })
    this.nudgeSweep = sweep
    return sweep
  }

  private async runEscalateNudges(): Promise<EscalationDue[]> {
    const state = await this.state.read()
    if (state.paused) return []
    const due = await this.nudgeLedger.escalateDue(this.ports.clock?.nowIso() ?? new Date().toISOString())
    const delivered: EscalationDue[] = []
    for (const escalation of due) {
      const { nudge, toRung } = escalation
      const target =
        toRung === 2 ? ((await this.managerOf(nudge.ownerId)) ?? nudge.ownerId) : nudge.ownerId
      const prompt =
        toRung === 3
          ? `[human-attention] Follow-up overdue: ${nudge.what} (due ${nudge.dueAt}). Escalated to rung 3 - the human should decide: deliver, cancel, or reassign.`
          : `Follow-up nudge (rung ${toRung}): "${nudge.what}" was due ${nudge.dueAt} and is still open. Deliver it or open a nudge cancellation with a reason.`
      try {
        await this.ports.submit({
          coworkerId: target,
          prompt,
          refId: nudge.subjectId,
          lane: 'main'
        })
        if (toRung === 3) this.ports.notify?.(prompt)
        await this.nudgeLedger.confirmEscalation(nudge.id, toRung)
        delivered.push(escalation)
      } catch (error) {
        if (
          error instanceof ProactiveLoopError &&
          (error.code === 'CONFLICT' || error.code === 'NOT_FOUND')
        ) {
          // The nudge moved on (resolved or escalated by another pass)
          // between the due read and the confirm: skip it, keep the rest.
          continue
        }
        throw error
      }
    }
    return delivered
  }

  /** Installs the manager resolver (the workforce adapter, late-bound). */
  setManagerResolver(
    resolver: (coworkerId: string) => string | null | Promise<string | null>
  ): void {
    this.managerResolver = resolver
  }

  private async managerOf(coworkerId: string): Promise<string | null> {
    if (this.managerResolver !== null) return this.managerResolver(coworkerId)
    if (this.ports.managerOf) return this.ports.managerOf(coworkerId)
    return null
  }

  /* -- diagnostics ------------------------------------------------------ */

  /** A one-glance snapshot for the hub: loops, streaks, due nudges. */
  async overview(): Promise<{
    paused: boolean
    watchedCoworkers: number
    openInitiatives: number
    openNudges: number
    spendTodayMicros: number
    dailyCapMicros: number
  }> {
    const state = await this.state.read()
    const todayKey = (this.ports.clock?.nowIso() ?? new Date().toISOString()).slice(0, 10)
    return {
      paused: state.paused,
      watchedCoworkers: new Set(state.watches.map((watch) => watch.coworkerId)).size,
      openInitiatives: state.initiatives.filter(
        (initiative) => initiative.status !== 'settled' && initiative.status !== 'dismissed'
      ).length,
      openNudges: state.nudges.filter((nudge) => nudge.resolvedAt === null).length,
      spendTodayMicros: state.spendDayKey === todayKey ? state.spendDayMicros : 0,
      dailyCapMicros: state.dailyCapMicros
    }
  }
}

/* ── Adapters to the services this app already owns ───────────────────── */

/**
 * Adapts a chain-of-command reader (the teammate service's `chainOfCommand`
 * fits structurally) to the nudge ladder's manager resolver: the second
 * entry of the chain is the direct manager.
 */
export function managerFromChain(
  chainOfCommand: (coworkerId: string) => Promise<Array<{ id: string }>>
): (coworkerId: string) => Promise<string | null> {
  return async (coworkerId) => {
    const chain = await chainOfCommand(coworkerId)
    return chain[1]?.id ?? null
  }
}

/**
 * Feeds the spend ledger's assessment into the collector's pressure curve.
 * The curve reads only the spent/cap ratio, so a month-paced assessment is
 * a valid (coarser) input; the initiative ledger's daily dispatch fence is
 * separate and stays on its own day ledger.
 */
export function budgetSnapshotFromAssessment(assessment: SpendAssessment): BudgetSnapshot {
  return {
    spentMicros: Math.round(assessment.spentUsd * 1_000_000),
    capMicros: assessment.limitUsd === null ? 0 : Math.round(assessment.limitUsd * 1_000_000)
  }
}
