/**
 * Routine schedule preview.
 *
 * A routine is a playbook plus a cron expression. This module turns a set of
 * routines into a human-readable schedule: what is due now, what is next, and
 * a stable ordering. Pure over `Routine` records - the same routines and the
 * same `now` always produce the same preview.
 */

import type { Routine } from '@co-think/contracts'

export interface RoutineScheduleEntry {
  readonly routine: Routine
  /** Milliseconds until nextRunAt (negative if overdue). Null when no next run. */
  readonly untilNextMs: number | null
  readonly overdue: boolean
}

export interface RoutineSchedule {
  readonly total: number
  readonly enabled: number
  readonly disabled: number
  /** Enabled routines whose nextRunAt has arrived (<= now). */
  readonly due: readonly RoutineScheduleEntry[]
  /** All enabled routines, soonest next run first. */
  readonly upcoming: readonly RoutineScheduleEntry[]
  readonly overdueCount: number
  readonly summary: string
}

function entry(routine: Routine, nowMs: number): RoutineScheduleEntry {
  const nextMs = routine.nextRunAt !== null ? Date.parse(routine.nextRunAt) : Number.NaN
  const untilNextMs = Number.isFinite(nextMs) ? nextMs - nowMs : null
  return {
    routine,
    untilNextMs,
    overdue: routine.enabled && untilNextMs !== null && untilNextMs <= 0
  }
}

function byNextRun(a: RoutineScheduleEntry, b: RoutineScheduleEntry): number {
  if (a.untilNextMs === null && b.untilNextMs === null) return a.routine.name.localeCompare(b.routine.name)
  if (a.untilNextMs === null) return 1
  if (b.untilNextMs === null) return -1
  return a.untilNextMs - b.untilNextMs
}

/**
 * Build a schedule preview from routines. Disabled routines are counted but
 * never appear in `due` or `upcoming` - they are not going to run.
 */
export function routineSchedule(routines: readonly Routine[], now: string): RoutineSchedule {
  const nowMs = Date.parse(now)
  const enabled = routines.filter((routine) => routine.enabled)
  const disabled = routines.length - enabled.length
  const entries = enabled.map((routine) => entry(routine, Number.isFinite(nowMs) ? nowMs : Date.now()))
  const due = entries.filter((e) => e.overdue).sort(byNextRun)
  const upcoming = [...entries].sort(byNextRun)
  const overdueCount = due.length

  const summary =
    routines.length === 0
      ? 'No routines scheduled.'
      : `${enabled.length} active · ${overdueCount} due now · ${disabled} paused`

  return { total: routines.length, enabled: enabled.length, disabled, due, upcoming, overdueCount, summary }
}

/** A one-line human description of when a routine next runs. */
export function describeNextRun(routine: Routine, now: string): string {
  if (!routine.enabled) return 'paused'
  if (routine.nextRunAt === null) return 'no next run scheduled'
  const nextMs = Date.parse(routine.nextRunAt)
  const nowMs = Date.parse(now)
  if (!Number.isFinite(nextMs) || !Number.isFinite(nowMs)) return 'scheduled'
  const deltaMs = nextMs - nowMs
  if (deltaMs <= 0) return 'due now'
  const minutes = Math.round(deltaMs / 60_000)
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `in ${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.round(hours / 24)
  return `in ${days} day${days === 1 ? '' : 's'}`
}

/** The single routine that will run next, or null when nothing is scheduled. */
export function nextRoutine(routines: readonly Routine[], now: string): RoutineScheduleEntry | null {
  return routineSchedule(routines, now).upcoming[0] ?? null
}

/** Group routines by the playbook they run, for a per-playbook schedule view. */
export function groupByPlaybook(
  routines: readonly Routine[]
): Readonly<Record<string, readonly Routine[]>> {
  const groups = new Map<string, Routine[]>()
  for (const routine of routines) {
    const list = groups.get(routine.playbookId) ?? []
    list.push(routine)
    groups.set(routine.playbookId, list)
  }
  const out: Record<string, readonly Routine[]> = {}
  for (const [playbookId, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out[playbookId] = list
  }
  return out
}