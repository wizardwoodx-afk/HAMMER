/**
 * Watchdog — stall and heartbeat detection.
 *
 * Long-running runs can stall silently, which is indistinguishable from
 * progress without an external signal. Heartbeats are process-local liveness
 * beats; observations are persisted for the audit trail. A periodic sweep
 * detects stalled runs, missed scheduler ticks, queue backlogs and deadlock
 * suspects, and resolves observations when liveness resumes.
 */

import {
  WATCHDOG_ACTIONS,
  WATCHDOG_KINDS,
  WATCHDOG_SEVERITIES,
  WATCHDOG_TARGETS,
} from '../shared/domainConstants'
import type { WatchdogAction, WatchdogKind, WatchdogSeverity, WatchdogTarget } from '../shared/domainConstants'
import { currentTime, reliabilityRepositories } from './types'
import { domainError, err, ok } from './types'
import type { Result } from './types'

/** A run silent this long gets a stall notification. */
export const WATCHDOG_STALL_WARN_MS = 10 * 60_000
/** A run silent this long is aborted and failed by the watchdog. */
export const WATCHDOG_STALL_ABORT_MS = 30 * 60_000
/** Scheduler tick cadence mirrored locally to avoid a module load cycle. */
export const WATCHDOG_SCHEDULER_TICK_MS = 30_000
/** More than this many ticks without a beat counts as a heartbeat miss. */
export const WATCHDOG_SCHEDULER_MISS_FACTOR = 3
export const WATCHDOG_TRIGGER_BACKLOG_THRESHOLD = 100
export const WATCHDOG_DLQ_BACKLOG_THRESHOLD = 50
/** Recent-step window examined for deadlock suspects. */
export const WATCHDOG_DEADLOCK_WINDOW = 20
export const WATCHDOG_DEADLOCK_MIN_STEPS = 8
export const WATCHDOG_DEADLOCK_SUSPECT_MIN = 12

const MAX_RUNS_PER_SWEEP = 500
const MAX_UNRESOLVED_PER_SWEEP = 200

const IN_FLIGHT_RUN_STATUSES: readonly string[] = [
  'understand',
  'plan',
  'retrieve',
  'act',
  'verify',
  'awaiting_approval',
  'paused',
]

interface WatchdogGlobals {
  lastBeat?: Map<string, number>
  schedulerProbe?: (() => number | null) | null
}

const watchdogGlobals = globalThis as unknown as { __coworkWatchdog?: WatchdogGlobals }

function watchdogState(): WatchdogGlobals {
  watchdogGlobals.__coworkWatchdog ??= {}
  return watchdogGlobals.__coworkWatchdog
}

function lastBeatMap(): Map<string, number> {
  const state = watchdogState()
  state.lastBeat ??= new Map()
  return state.lastBeat
}

function beatKey(target: WatchdogTarget, targetId: string): string {
  return `${target}:${targetId}`
}

export interface WatchdogView {
  readonly id: string
  readonly target: string
  readonly targetId: string
  readonly kind: string
  readonly severity: WatchdogSeverity
  readonly detail: string
  readonly actionTaken: WatchdogAction
  readonly observedAt: number
  readonly resolvedAt: number | null
}

export interface ObserveInput {
  readonly target: WatchdogTarget
  readonly targetId: string
  readonly kind: WatchdogKind
  readonly severity: WatchdogSeverity
  readonly detail?: string
  readonly actionTaken?: WatchdogAction
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

/** Validate an externally reachable observation input. */
function validateObserve(input: ObserveInput): string | null {
  if (input === null || typeof input !== 'object') return 'input: expected an object'
  if (!isOneOf(input.target, WATCHDOG_TARGETS)) return 'target: unknown watchdog target'
  if (typeof input.targetId !== 'string' || input.targetId.length < 1 || input.targetId.length > 128) {
    return 'targetId: must be 1-128 characters'
  }
  if (!isOneOf(input.kind, WATCHDOG_KINDS)) return 'kind: unknown watchdog kind'
  if (!isOneOf(input.severity, WATCHDOG_SEVERITIES)) return 'severity: unknown watchdog severity'
  if (input.detail !== undefined && (typeof input.detail !== 'string' || input.detail.length > 2_000)) {
    return 'detail: must be at most 2000 characters'
  }
  if (input.actionTaken !== undefined && !isOneOf(input.actionTaken, WATCHDOG_ACTIONS)) {
    return 'actionTaken: unknown watchdog action'
  }
  return null
}

function toView(row: {
  id: string
  target: string
  targetId: string
  kind: string
  severity: string
  detail: string
  actionTaken: string
  observedAt: number
  resolvedAt: number | null
}): WatchdogView {
  const severity: WatchdogSeverity =
    row.severity === 'critical' || row.severity === 'info' ? row.severity : 'warning'
  const action: WatchdogAction = isOneOf(row.actionTaken, WATCHDOG_ACTIONS) ? row.actionTaken : 'none'
  return {
    id: row.id,
    target: row.target,
    targetId: row.targetId,
    kind: row.kind,
    severity,
    detail: row.detail,
    actionTaken: action,
    observedAt: row.observedAt,
    resolvedAt: row.resolvedAt,
  }
}

/** djb2 string hash — stable signatures for the deadlock heuristic. */
function shortSignatureHash(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) & 0xffffffff
  }
  return (hash >>> 0).toString(16)
}

/** Install the scheduler heartbeat probe. */
export function setSchedulerProbe(probe: (() => number | null) | null): void {
  watchdog.setSchedulerProbe(probe)
}

export const watchdog = {
  /** Record a liveness beat; never touches the database. */
  heartbeat(target: WatchdogTarget, targetId: string): void {
    if (typeof target !== 'string' || target.length === 0) return
    if (typeof targetId !== 'string' || targetId.length === 0) return
    lastBeatMap().set(beatKey(target, targetId), currentTime())
  },

  /**
   * Install a probe returning the scheduler's last tick as epoch ms (null when
   * it has never ticked). Kept injectable so the watchdog need not import the
   * module it monitors.
   */
  setSchedulerProbe(probe: (() => number | null) | null): void {
    if (probe !== null && typeof probe !== 'function') return
    watchdogState().schedulerProbe = probe
  },

  /** Persist a watchdog observation in the audit trail. */
  async observe(input: ObserveInput): Promise<Result<void>> {
    const issue = validateObserve(input)
    if (issue !== null) return err(domainError('INVALID_INPUT', `Watchdog observation rejected: ${issue}`))
    try {
      await reliabilityRepositories().watchdogRecords.create(
        {
          target: input.target,
          targetId: input.targetId,
          kind: input.kind,
          severity: input.severity,
          detail: input.detail ?? '',
          actionTaken: input.actionTaken ?? 'none',
        },
        currentTime(),
      )
      return ok(undefined)
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Watchdog observation failed to persist: ${message}`, { retryable: true }))
    }
  },

  /** One scan pass; each sub-sweep is idempotent and deduplicated. */
  async sweep(): Promise<Result<{ stalled: number; recovered: number; aborted: number }>> {
    const runSweep = await watchdog.sweepRuns()
    if (!runSweep.ok) return err(runSweep.error)

    const schedulerSweep = await watchdog.sweepSchedulerHeartbeat()
    if (!schedulerSweep.ok) return err(schedulerSweep.error)

    const backlogSweep = await watchdog.sweepQueueBacklog()
    if (!backlogSweep.ok) return err(backlogSweep.error)

    const deadlockSweep = await watchdog.sweepDeadlockSuspects()
    if (!deadlockSweep.ok) return err(deadlockSweep.error)

    return ok(runSweep.value)
  },

  /**
   * Stall detection. Liveness is max(row update, in-memory heartbeat). At the
   * warn threshold a critical observation is written once; at the abort
   * threshold the run is failed with a system message and a WATCHDOG_ABORTED
   * observation. Previously stalled runs that resume are resolved.
   */
  async sweepRuns(): Promise<Result<{ stalled: number; recovered: number; aborted: number }>> {
    const now = currentTime()
    let stalled = 0
    let recovered = 0
    let aborted = 0

    try {
      const store = reliabilityRepositories()
      const staleRuns = await store.runs.listInFlight(IN_FLIGHT_RUN_STATUSES, MAX_RUNS_PER_SWEEP)

      for (const run of staleRuns) {
        const beat = lastBeatMap().get(beatKey('run', run.id)) ?? 0
        const silentMs = now - Math.max(run.updatedAt, beat)

        if (silentMs >= WATCHDOG_STALL_ABORT_MS) {
          const observed = await watchdog.observe({
            target: 'run',
            targetId: run.id,
            kind: 'stall',
            severity: 'critical',
            detail: `watchdog: stalled — run '${run.id}' (status '${run.status}') silent for ${Math.round(silentMs / 60_000)} min; aborted`,
            actionTaken: 'aborted',
          })
          if (!observed.ok) continue
          await store.runs.fail(run.id, now)
          await store.runs.addSystemMessage(run.id, 'watchdog: stalled')
          lastBeatMap().delete(beatKey('run', run.id))
          aborted += 1
          continue
        }

        if (silentMs >= WATCHDOG_STALL_WARN_MS) {
          const existing = await store.watchdogRecords.findOpen('run', run.id, 'stall')
          if (existing !== null) continue
          const observed = await watchdog.observe({
            target: 'run',
            targetId: run.id,
            kind: 'stall',
            severity: 'critical',
            detail: `run '${run.id}' (status '${run.status}') silent for ${Math.round(silentMs / 60_000)} min — no heartbeats or row updates`,
            actionTaken: 'notified',
          })
          if (observed.ok) stalled += 1
        }
      }

      const unresolved = await store.watchdogRecords.listOpenStalls(MAX_UNRESOLVED_PER_SWEEP)
      for (const record of unresolved) {
        const run = await store.runs.find(record.targetId)
        if (run === null) {
          await store.watchdogRecords.update(record.id, { resolvedAt: now })
          continue
        }
        const beat = lastBeatMap().get(beatKey('run', run.id)) ?? 0
        if (now - Math.max(run.updatedAt, beat) < WATCHDOG_STALL_WARN_MS) {
          await store.watchdogRecords.update(record.id, { resolvedAt: now })
          const observed = await watchdog.observe({
            target: 'run',
            targetId: run.id,
            kind: 'stall',
            severity: 'info',
            detail: `run '${run.id}' resumed progress after a stall`,
            actionTaken: 'recovered',
          })
          if (observed.ok) recovered += 1
        }
      }

      return ok({ stalled, recovered, aborted })
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Watchdog run sweep failed: ${message}`, { retryable: true }))
    }
  },

  /** Raise one deduplicated heartbeat-missed warning when a probe goes quiet. */
  async sweepSchedulerHeartbeat(): Promise<Result<void>> {
    try {
      const probe = watchdogState().schedulerProbe
      if (probe === null || probe === undefined) return ok(undefined)
      const lastTick = probe()
      if (lastTick === null) return ok(undefined)

      const silentMs = currentTime() - lastTick
      if (silentMs <= WATCHDOG_SCHEDULER_MISS_FACTOR * WATCHDOG_SCHEDULER_TICK_MS) return ok(undefined)

      const store = reliabilityRepositories()
      const existing = await store.watchdogRecords.findOpen('scheduler', 'scheduler', 'heartbeat_missed')
      if (existing !== null) return ok(undefined)

      return await watchdog.observe({
        target: 'scheduler',
        targetId: 'scheduler',
        kind: 'heartbeat_missed',
        severity: 'warning',
        detail: `scheduler silent for ${Math.round(silentMs / 1000)}s (expected tick every ${WATCHDOG_SCHEDULER_TICK_MS / 1000}s)`,
        actionTaken: 'notified',
      })
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Watchdog scheduler sweep failed: ${message}`, { retryable: true }))
    }
  },

  /** Flag trigger and dead-letter backlogs above their thresholds. */
  async sweepQueueBacklog(): Promise<Result<void>> {
    try {
      const store = reliabilityRepositories()
      const pendingTriggers = await store.triggerEvents.countPending()
      if (pendingTriggers > WATCHDOG_TRIGGER_BACKLOG_THRESHOLD) {
        const existing = await store.watchdogRecords.findOpen('trigger_poll', 'composio_triggers', 'queue_backlog')
        if (existing === null) {
          const observed = await watchdog.observe({
            target: 'trigger_poll',
            targetId: 'composio_triggers',
            kind: 'queue_backlog',
            severity: 'warning',
            detail: `${pendingTriggers} pending trigger events (threshold ${WATCHDOG_TRIGGER_BACKLOG_THRESHOLD}) — the drain loop is falling behind`,
            actionTaken: 'notified',
          })
          if (!observed.ok) return observed
        }
      }

      const pendingDeadLetters = await store.deadLetters.countPending()
      if (pendingDeadLetters > WATCHDOG_DLQ_BACKLOG_THRESHOLD) {
        const existing = await store.watchdogRecords.findOpen('scheduler', 'dead_letter_queue', 'queue_backlog')
        if (existing === null) {
          const observed = await watchdog.observe({
            target: 'scheduler',
            targetId: 'dead_letter_queue',
            kind: 'queue_backlog',
            severity: 'warning',
            detail: `${pendingDeadLetters} dead-letter entries pending (threshold ${WATCHDOG_DLQ_BACKLOG_THRESHOLD}) — replay is not keeping up`,
            actionTaken: 'notified',
          })
          if (!observed.ok) return observed
        }
      }
      return ok(undefined)
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Watchdog backlog sweep failed: ${message}`, { retryable: true }))
    }
  },

  /**
   * Detect a tool loop: one exact tool+args signature appearing at least
   * SUSPECT_MIN times in the recent window raises one deduplicated warning per
   * run while unresolved.
   */
  async sweepDeadlockSuspects(): Promise<Result<void>> {
    try {
      const cutoff = currentTime() - 15 * 60_000
      const recent = await reliabilityRepositories().runSteps.listRecentToolSteps(cutoff, WATCHDOG_DEADLOCK_WINDOW)
      if (recent.length < WATCHDOG_DEADLOCK_MIN_STEPS) return ok(undefined)

      const counts = new Map<string, { count: number; runId: string; toolName: string }>()
      for (const step of recent) {
        const signature = `${step.toolName}:${shortSignatureHash(step.argsJson)}`
        const entry = counts.get(signature) ?? { count: 0, runId: step.runId, toolName: step.toolName }
        entry.count += 1
        counts.set(signature, entry)
      }
      for (const [signature, entry] of counts) {
        if (entry.count < WATCHDOG_DEADLOCK_SUSPECT_MIN) continue
        const existing = await reliabilityRepositories().watchdogRecords.findOpen('run', entry.runId, 'deadlock_suspect')
        if (existing !== null) continue
        const observed = await watchdog.observe({
          target: 'run',
          targetId: entry.runId,
          kind: 'deadlock_suspect',
          severity: 'warning',
          detail: `tool '${entry.toolName}' repeated ${entry.count}/${recent.length} times with identical arguments (signature ${signature.slice(0, 24)}) — possible tool loop`,
          actionTaken: 'notified',
        })
        if (!observed.ok) return observed
      }
      return ok(undefined)
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Watchdog deadlock sweep failed: ${message}`, { retryable: true }))
    }
  },

  /** Recent observations, newest first, for the ops timeline. */
  async listRecent(limit?: number, severity?: WatchdogSeverity): Promise<Result<WatchdogView[]>> {
    const safeLimit =
      typeof limit === 'number' && Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.floor(limit))) : 50
    try {
      const rows = await reliabilityRepositories().watchdogRecords.listRecent(safeLimit, severity)
      return ok(rows.map(toView))
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      return err(domainError('INTERNAL', `Watchdog listRecent failed: ${message}`, { retryable: true }))
    }
  },
} as const

/**
 * Scheduler liveness summary. Healthy requires an installed probe whose last
 * tick is within the missed-tick budget; an uninstrumented scheduler reports
 * unhealthy on purpose.
 */
export function runLiveness(): { healthy: boolean; lastTickAt: number | null } {
  const probe = watchdogState().schedulerProbe
  if (probe === null || probe === undefined) return { healthy: false, lastTickAt: null }
  const lastTickAt = probe()
  if (lastTickAt === null) return { healthy: false, lastTickAt: null }
  const healthy = currentTime() - lastTickAt <= WATCHDOG_SCHEDULER_MISS_FACTOR * WATCHDOG_SCHEDULER_TICK_MS
  return { healthy, lastTickAt }
}
