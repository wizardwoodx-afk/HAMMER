/**
 * Durable Timers (`durable_timers`) replacing in-memory `sleep()`, plus a
 * policy-complete Recurring Cron Scheduler supporting:
 * - `timeBasis`: `'utc' | 'iana'` (DST-safe via `Intl.DateTimeFormat`)
 * - `overlap`: `'forbid' | 'queue' | 'cancel_previous'`
 * - `misfire`: `'coalesce' | 'skip' | 'backfill'`
 * - jitter and SQLite-backed tenant rate limit tracking
 * - atomic claim `pending -> fired` so duplicate polls never wake twice
 */
import { randomInt } from 'node:crypto'
import type { DurableControlStore } from './store'
import { isTerminalState } from './stateMachine'
import {
  DurableExecutionError,
  type CronMisfirePolicy,
  type CronOverlapPolicy,
  type CronScheduleRecord,
  type CronTimeBasis,
  type DurableTimerRecord,
  type DurableTimerStatus
} from './types'

interface RawTimerRow {
  timer_id: string
  run_id: string
  tenant_id: string
  kind: string
  wake_at: number
  status: DurableTimerStatus
  payload_ref: string | null
  schedule_id: string | null
  fired_at: number | null
  created_at: number
  updated_at: number
}

interface RawScheduleRow {
  schedule_id: string
  tenant_id: string
  workflow_name: string
  workflow_version: string
  cron_expr: string
  time_basis: CronTimeBasis
  timezone: string
  overlap_policy: CronOverlapPolicy
  misfire_policy: CronMisfirePolicy
  jitter_ms: number
  rate_limit_per_window: number
  rate_limit_window_ms: number
  enabled: number
  next_run_at: number
  last_run_at: number | null
  active_run_id: string | null
  queued_slots: number
  payload_ref: string | null
  created_at: number
  updated_at: number
}

function mapTimer(row: RawTimerRow): DurableTimerRecord {
  return {
    timerId: row.timer_id,
    runId: row.run_id,
    tenantId: row.tenant_id,
    kind: row.kind,
    wakeAt: row.wake_at,
    status: row.status,
    payloadRef: row.payload_ref,
    scheduleId: row.schedule_id,
    firedAt: row.fired_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapSchedule(row: RawScheduleRow): CronScheduleRecord {
  return {
    scheduleId: row.schedule_id,
    tenantId: row.tenant_id,
    workflowName: row.workflow_name,
    workflowVersion: row.workflow_version,
    cronExpr: row.cron_expr,
    timeBasis: row.time_basis,
    timezone: row.timezone,
    overlapPolicy: row.overlap_policy,
    misfirePolicy: row.misfire_policy,
    jitterMs: row.jitter_ms,
    rateLimitPerWindow: row.rate_limit_per_window,
    rateLimitWindowMs: row.rate_limit_window_ms,
    enabled: row.enabled === 1,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    activeRunId: row.active_run_id,
    queuedSlots: row.queued_slots,
    payloadRef: row.payload_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

// ---------------------------------------------------------------------------
// 5-field Cron Expression Parser (UTC & IANA DST-aware)
// ---------------------------------------------------------------------------

interface ParsedCron {
  minutes: Set<number>
  hours: Set<number>
  daysOfMonth: Set<number>
  months: Set<number>
  daysOfWeek: Set<number>
  domWildcard: boolean
  dowWildcard: boolean
}

function parseField(
  field: string,
  min: number,
  max: number,
  label: string,
  allowSevenAsSunday = false
): { values: Set<number>; wildcard: boolean } {
  const trimmed = field.trim()
  if (trimmed === '*') {
    const all = new Set<number>()
    for (let i = min; i <= max; i++) all.add(i)
    return { values: all, wildcard: true }
  }

  const values = new Set<number>()
  for (const part of trimmed.split(',')) {
    const segment = part.trim()
    if (!segment) {
      throw new DurableExecutionError(
        'INVALID_CRON_EXPRESSION',
        `Empty token in cron ${label} field: "${field}"`
      )
    }
    const [rangePart, stepPart] = segment.split('/')
    const step = stepPart !== undefined ? Number(stepPart) : 1
    if (!Number.isInteger(step) || step <= 0) {
      throw new DurableExecutionError(
        'INVALID_CRON_EXPRESSION',
        `Invalid step "${stepPart}" in cron ${label} field: "${field}"`
      )
    }

    let start: number
    let end: number
    if (rangePart === '*') {
      start = min
      end = max
    } else if (rangePart.includes('-')) {
      const [sRaw, eRaw] = rangePart.split('-')
      start = Number(sRaw)
      end = Number(eRaw)
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
        throw new DurableExecutionError(
          'INVALID_CRON_EXPRESSION',
          `Invalid range "${rangePart}" in cron ${label} field: "${field}"`
        )
      }
    } else {
      const single = Number(rangePart)
      if (!Number.isInteger(single)) {
        throw new DurableExecutionError(
          'INVALID_CRON_EXPRESSION',
          `Invalid value "${rangePart}" in cron ${label} field: "${field}"`
        )
      }
      start = single
      end = single
    }

    for (let v = start; v <= end; v += step) {
      const normalized = allowSevenAsSunday && v === 7 ? 0 : v
      if (normalized < min || normalized > max) {
        throw new DurableExecutionError(
          'INVALID_CRON_EXPRESSION',
          `Value ${v} out of range [${min}, ${max}] for cron ${label} field`
        )
      }
      values.add(normalized)
    }
  }

  if (values.size === 0) {
    throw new DurableExecutionError(
      'INVALID_CRON_EXPRESSION',
      `Cron ${label} field produced no valid values: "${field}"`
    )
  }
  return { values, wildcard: false }
}

export function parseCronExpression(cronExpr: string): ParsedCron {
  const parts = cronExpr.trim().split(/\s+/)
  if (parts.length !== 5) {
    throw new DurableExecutionError(
      'INVALID_CRON_EXPRESSION',
      `Expected 5-field cron expression, got ${parts.length}: "${cronExpr}"`
    )
  }
  const minute = parseField(parts[0], 0, 59, 'minute')
  const hour = parseField(parts[1], 0, 23, 'hour')
  const dom = parseField(parts[2], 1, 31, 'dayOfMonth')
  const month = parseField(parts[3], 1, 12, 'month')
  const dow = parseField(parts[4], 0, 6, 'dayOfWeek', true)
  return {
    minutes: minute.values,
    hours: hour.values,
    daysOfMonth: dom.values,
    months: month.values,
    daysOfWeek: dow.values,
    domWildcard: dom.wildcard,
    dowWildcard: dow.wildcard
  }
}

export function assertValidTimezone(timeBasis: CronTimeBasis, timezone: string): void {
  if (timeBasis === 'utc') return
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0))
  } catch {
    throw new DurableExecutionError(
      'INVALID_TIMEZONE',
      `Invalid IANA timezone "${timezone}"`,
      { timezone }
    )
  }
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
}

interface ZonedParts {
  minute: number
  hour: number
  day: number
  month: number
  weekday: number
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getZonedParts(epochMs: number, timeBasis: CronTimeBasis, timezone: string): ZonedParts {
  if (timeBasis === 'utc') {
    const d = new Date(epochMs)
    return {
      minute: d.getUTCMinutes(),
      hour: d.getUTCHours(),
      day: d.getUTCDate(),
      month: d.getUTCMonth() + 1,
      weekday: d.getUTCDay()
    }
  }

  let fmt = formatterCache.get(timezone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
      hourCycle: 'h23'
    })
    formatterCache.set(timezone, fmt)
  }
  const parts = fmt.formatToParts(new Date(epochMs))
  const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  const rawHour = Number(pick('hour'))
  return {
    minute: Number(pick('minute')),
    hour: rawHour === 24 ? 0 : rawHour,
    day: Number(pick('day')),
    month: Number(pick('month')),
    weekday: WEEKDAY_INDEX[pick('weekday')] ?? 0
  }
}

function matchesCron(parsed: ParsedCron, p: ZonedParts): boolean {
  if (!parsed.months.has(p.month)) return false
  if (!parsed.hours.has(p.hour)) return false
  if (!parsed.minutes.has(p.minute)) return false

  const domMatch = parsed.daysOfMonth.has(p.day)
  const dowMatch = parsed.daysOfWeek.has(p.weekday)
  if (!parsed.domWildcard && !parsed.dowWildcard) {
    return domMatch || dowMatch
  }
  return domMatch && dowMatch
}

/**
 * Computes the next cron occurrence strictly after `afterMs`.
 * Scans minute-by-minute up to 366 days (+1 day buffer) so IANA DST
 * transitions (spring-forward / fall-back) are exact with zero offset guessing.
 */
export function computeNextCronTime(
  cronExpr: string,
  afterMs: number,
  timeBasis: CronTimeBasis = 'utc',
  timezone = 'UTC'
): number {
  assertValidTimezone(timeBasis, timezone)
  const parsed = parseCronExpression(cronExpr)
  const minuteMs = 60_000
  let cursor = (Math.floor(afterMs / minuteMs) + 1) * minuteMs
  const maxIterations = 367 * 24 * 60

  for (let i = 0; i < maxIterations; i++) {
    const parts = getZonedParts(cursor, timeBasis, timezone)
    if (matchesCron(parsed, parts)) {
      return cursor
    }
    // Fast-forward whole hour when possible in UTC to keep scans cheap
    if (timeBasis === 'utc' && !parsed.hours.has(parts.hour) && parts.minute === 0) {
      cursor += 60 * minuteMs
      i += 59
      continue
    }
    cursor += minuteMs
  }

  throw new DurableExecutionError(
    'INVALID_CRON_EXPRESSION',
    `No occurrence found for cron "${cronExpr}" within 367 days after ${new Date(afterMs).toISOString()}`
  )
}

export function computeMissedCronTimes(
  cronExpr: string,
  firstDueMs: number,
  upToMs: number,
  timeBasis: CronTimeBasis = 'utc',
  timezone = 'UTC',
  maxSlots = 100
): { slots: number[]; nextRunAfterUpTo: number } {
  assertValidTimezone(timeBasis, timezone)
  const slots: number[] = []
  let candidate = firstDueMs
  const cap = Math.max(1, maxSlots)

  while (candidate <= upToMs && slots.length < cap) {
    slots.push(candidate)
    candidate = computeNextCronTime(cronExpr, candidate, timeBasis, timezone)
  }

  if (candidate <= upToMs) {
    candidate = computeNextCronTime(cronExpr, upToMs, timeBasis, timezone)
  }

  return { slots, nextRunAfterUpTo: candidate }
}

// ---------------------------------------------------------------------------
// Durable Timer Manager
// ---------------------------------------------------------------------------

export interface ScheduleTimerInput {
  timerId?: string
  runId: string
  tenantId: string
  kind: string
  wakeAt: number
  payloadRef?: string | null
  scheduleId?: string | null
}

export class TimerManager {
  constructor(private readonly store: DurableControlStore) {}

  scheduleTimer(input: ScheduleTimerInput): DurableTimerRecord {
    const now = this.store.now()
    const timerId = input.timerId ?? this.store.newId('tmr')
    this.store.db
      .prepare(
        `INSERT INTO durable_timers (
          timer_id, run_id, tenant_id, kind, wake_at, status,
          payload_ref, schedule_id, fired_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, ?, ?)`
      )
      .run(
        timerId,
        input.runId,
        input.tenantId,
        input.kind,
        input.wakeAt,
        input.payloadRef ?? null,
        input.scheduleId ?? null,
        now,
        now
      )
    return this.getTimer(timerId)!
  }

  getTimer(timerId: string): DurableTimerRecord | null {
    const row = this.store.db
      .prepare(`SELECT * FROM durable_timers WHERE timer_id = ?`)
      .get(timerId) as RawTimerRow | undefined
    return row ? mapTimer(row) : null
  }

  listTimers(filter?: {
    runId?: string
    status?: DurableTimerStatus
    kind?: string
  }): DurableTimerRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter?.runId) {
      clauses.push('run_id = ?')
      params.push(filter.runId)
    }
    if (filter?.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    if (filter?.kind) {
      clauses.push('kind = ?')
      params.push(filter.kind)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.store.db
      .prepare(`SELECT * FROM durable_timers ${where} ORDER BY wake_at ASC`)
      .all(...params) as RawTimerRow[]
    return rows.map(mapTimer)
  }

  cancelTimer(timerId: string): boolean {
    const now = this.store.now()
    const info = this.store.db
      .prepare(
        `UPDATE durable_timers
         SET status = 'cancelled', updated_at = ?
         WHERE timer_id = ? AND status = 'pending'`
      )
      .run(now, timerId)
    return info.changes === 1
  }

  cancelTimersForRun(runId: string, kind?: string): number {
    const now = this.store.now()
    if (kind) {
      return this.store.db
        .prepare(
          `UPDATE durable_timers
           SET status = 'cancelled', updated_at = ?
           WHERE run_id = ? AND kind = ? AND status = 'pending'`
        )
        .run(now, runId, kind).changes
    }
    return this.store.db
      .prepare(
        `UPDATE durable_timers
         SET status = 'cancelled', updated_at = ?
         WHERE run_id = ? AND status = 'pending'`
      )
      .run(now, runId).changes
  }

  /**
   * Atomically claims due timers (`pending -> fired`).
   * Uses a guarded conditional `UPDATE ... WHERE status = 'pending'` inside a
   * transaction so duplicate polls never wake the same timer twice.
   */
  claimDueTimers(nowMs?: number, limit = 100): DurableTimerRecord[] {
    const now = nowMs ?? this.store.now()
    return this.store.transaction(() => {
      const candidates = this.store.db
        .prepare(
          `SELECT * FROM durable_timers
           WHERE status = 'pending' AND wake_at <= ?
           ORDER BY wake_at ASC
           LIMIT ?`
        )
        .all(now, Math.max(1, Math.floor(limit))) as RawTimerRow[]

      const updateStmt = this.store.db.prepare(
        `UPDATE durable_timers
         SET status = 'fired', fired_at = ?, updated_at = ?
         WHERE timer_id = ? AND status = 'pending'`
      )

      const claimed: DurableTimerRecord[] = []
      for (const row of candidates) {
        const info = updateStmt.run(now, now, row.timer_id)
        if (info.changes === 1) {
          const lagMs = Math.max(0, now - row.wake_at)
          this.store.incrementMetric('timer_total_lag_ms', lagMs)
          this.store.incrementMetric('timer_fire_count', 1)
          this.store.setMetricMax('timer_max_lag_ms', lagMs)
          claimed.push(mapTimer({ ...row, status: 'fired', fired_at: now, updated_at: now }))
        }
      }
      return claimed
    })
  }

  claimTimerById(timerId: string, nowMs?: number): DurableTimerRecord | null {
    const now = nowMs ?? this.store.now()
    return this.store.transaction(() => {
      const row = this.store.db
        .prepare(`SELECT * FROM durable_timers WHERE timer_id = ? AND status = 'pending'`)
        .get(timerId) as RawTimerRow | undefined
      if (!row || row.wake_at > now) return null

      const info = this.store.db
        .prepare(
          `UPDATE durable_timers
           SET status = 'fired', fired_at = ?, updated_at = ?
           WHERE timer_id = ? AND status = 'pending'`
        )
        .run(now, now, timerId)
      if (info.changes !== 1) return null

      const lagMs = Math.max(0, now - row.wake_at)
      this.store.incrementMetric('timer_total_lag_ms', lagMs)
      this.store.incrementMetric('timer_fire_count', 1)
      this.store.setMetricMax('timer_max_lag_ms', lagMs)
      return mapTimer({ ...row, status: 'fired', fired_at: now, updated_at: now })
    })
  }
}

// ---------------------------------------------------------------------------
// Policy-Aware Recurring Cron Scheduler
// ---------------------------------------------------------------------------

export interface RegisterScheduleInput {
  scheduleId?: string
  tenantId: string
  workflowName: string
  workflowVersion: string
  cronExpr: string
  timeBasis?: CronTimeBasis
  timezone?: string
  overlapPolicy?: CronOverlapPolicy
  misfirePolicy?: CronMisfirePolicy
  jitterMs?: number
  rateLimitPerWindow?: number
  rateLimitWindowMs?: number
  enabled?: boolean
  startAt?: number
  payloadRef?: string | null
}

export interface ScheduleTickOutcome {
  scheduleId: string
  action: 'fired' | 'queued' | 'skipped_misfire' | 'forbidden_overlap' | 'rate_limited' | 'frozen'
  triggeredRunIds: string[]
  cancelledRunIds: string[]
  skippedSlots: number
  timerIds: string[]
}

export interface CronSchedulerOptions {
  jitterFn?: (maxMs: number) => number
  maxBackfillSlots?: number
}

export class CronScheduler {
  private readonly timers: TimerManager
  private readonly jitterFn: (maxMs: number) => number
  private readonly maxBackfillSlots: number

  constructor(
    private readonly store: DurableControlStore,
    timers?: TimerManager,
    options?: CronSchedulerOptions
  ) {
    this.timers = timers ?? new TimerManager(store)
    this.jitterFn =
      options?.jitterFn ?? ((maxMs) => (maxMs > 0 ? randomInt(0, Math.floor(maxMs) + 1) : 0))
    this.maxBackfillSlots = Math.max(1, options?.maxBackfillSlots ?? 50)
  }

  registerSchedule(input: RegisterScheduleInput): CronScheduleRecord {
    const timeBasis: CronTimeBasis = input.timeBasis ?? 'utc'
    const timezone = input.timezone ?? (timeBasis === 'utc' ? 'UTC' : 'UTC')
    assertValidTimezone(timeBasis, timezone)
    parseCronExpression(input.cronExpr)

    const now = this.store.now()
    const scheduleId = input.scheduleId ?? this.store.newId('sched')
    const baseTime = input.startAt ?? now
    const nextRunAt = computeNextCronTime(input.cronExpr, baseTime - 1, timeBasis, timezone)
    const jitterMs = Math.max(0, Math.floor(input.jitterMs ?? 0))
    const rateLimitPerWindow = Math.max(1, Math.floor(input.rateLimitPerWindow ?? 60))
    const rateLimitWindowMs = Math.max(1000, Math.floor(input.rateLimitWindowMs ?? 60_000))

    this.store.db
      .prepare(
        `INSERT INTO cron_schedules (
          schedule_id, tenant_id, workflow_name, workflow_version, cron_expr,
          time_basis, timezone, overlap_policy, misfire_policy, jitter_ms,
          rate_limit_per_window, rate_limit_window_ms, enabled, next_run_at,
          last_run_at, active_run_id, queued_slots, payload_ref, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, ?)`
      )
      .run(
        scheduleId,
        input.tenantId,
        input.workflowName,
        input.workflowVersion,
        input.cronExpr,
        timeBasis,
        timezone,
        input.overlapPolicy ?? 'forbid',
        input.misfirePolicy ?? 'coalesce',
        jitterMs,
        rateLimitPerWindow,
        rateLimitWindowMs,
        input.enabled === false ? 0 : 1,
        nextRunAt,
        input.payloadRef ?? null,
        now,
        now
      )
    return this.getSchedule(scheduleId)!
  }

  getSchedule(scheduleId: string): CronScheduleRecord | null {
    const row = this.store.db
      .prepare(`SELECT * FROM cron_schedules WHERE schedule_id = ?`)
      .get(scheduleId) as RawScheduleRow | undefined
    return row ? mapSchedule(row) : null
  }

  listSchedules(tenantId?: string): CronScheduleRecord[] {
    const rows = tenantId
      ? (this.store.db
          .prepare(`SELECT * FROM cron_schedules WHERE tenant_id = ? ORDER BY created_at ASC`)
          .all(tenantId) as RawScheduleRow[])
      : (this.store.db
          .prepare(`SELECT * FROM cron_schedules ORDER BY created_at ASC`)
          .all() as RawScheduleRow[])
    return rows.map(mapSchedule)
  }

  setScheduleEnabled(scheduleId: string, enabled: boolean): CronScheduleRecord {
    const now = this.store.now()
    const info = this.store.db
      .prepare(`UPDATE cron_schedules SET enabled = ?, updated_at = ? WHERE schedule_id = ?`)
      .run(enabled ? 1 : 0, now, scheduleId)
    if (info.changes !== 1) {
      throw new DurableExecutionError('SCHEDULE_NOT_FOUND', `Schedule "${scheduleId}" not found`)
    }
    return this.getSchedule(scheduleId)!
  }

  releaseScheduleRun(scheduleId: string, runId: string): void {
    this.store.db
      .prepare(
        `UPDATE cron_schedules
         SET active_run_id = NULL, updated_at = ?
         WHERE schedule_id = ? AND active_run_id = ?`
      )
      .run(this.store.now(), scheduleId, runId)
  }

  private isScheduleFrozen(scheduleId: string): boolean {
    const row = this.store.db
      .prepare(
        `SELECT 1 FROM kill_switches
         WHERE active = 1
           AND ((scope = 'schedule' AND target_id = ?)
             OR (scope = 'global_mutations' AND target_id = '*'))
         LIMIT 1`
      )
      .get(scheduleId)
    return row !== undefined
  }

  private hasTenantRateCapacity(schedule: CronScheduleRecord, now: number): boolean {
    const windowStart = now - schedule.rateLimitWindowMs
    const row = this.store.db
      .prepare(
        `SELECT COUNT(*) AS count FROM schedule_rate_hits
         WHERE tenant_id = ? AND schedule_id = ? AND hit_at >= ?`
      )
      .get(schedule.tenantId, schedule.scheduleId, windowStart) as { count: number }
    return row.count < schedule.rateLimitPerWindow
  }

  private recordRateHit(tenantId: string, scheduleId: string, now: number): void {
    this.store.db
      .prepare(`INSERT INTO schedule_rate_hits (tenant_id, schedule_id, hit_at) VALUES (?, ?, ?)`)
      .run(tenantId, scheduleId, now)
  }

  private isActiveRunStillLive(activeRunId: string | null): boolean {
    if (!activeRunId) return false
    const run = this.store.getRun(activeRunId)
    return run !== null && !isTerminalState(run.state)
  }

  /**
   * Evaluates all enabled schedules against `nowMs`, enforcing freeze
   * kill-switches, misfire policy (`coalesce | skip | backfill`), overlap
   * policy (`forbid | queue | cancel_previous`), jitter, and tenant rate limits.
   */
  evaluateDueSchedules(nowMs?: number): ScheduleTickOutcome[] {
    const now = nowMs ?? this.store.now()
    const schedules = this.store.db
      .prepare(
        `SELECT * FROM cron_schedules
         WHERE enabled = 1 AND (next_run_at <= ? OR queued_slots > 0)
         ORDER BY next_run_at ASC`
      )
      .all(now) as RawScheduleRow[]

    const outcomes: ScheduleTickOutcome[] = []

    for (const raw of schedules) {
      const outcome = this.store.transaction(() => {
        const schedule = this.getSchedule(raw.schedule_id)
        if (!schedule || !schedule.enabled) return null

        if (this.isScheduleFrozen(schedule.scheduleId)) {
          return {
            scheduleId: schedule.scheduleId,
            action: 'frozen' as const,
            triggeredRunIds: [],
            cancelledRunIds: [],
            skippedSlots: 0,
            timerIds: []
          }
        }

        const isDue = schedule.nextRunAt <= now
        let slotsToLaunch = 0
        let skippedSlots = 0
        let nextRunAt = schedule.nextRunAt
        let queuedSlots = schedule.queuedSlots

        if (isDue) {
          const computed = computeMissedCronTimes(
            schedule.cronExpr,
            schedule.nextRunAt,
            now,
            schedule.timeBasis,
            schedule.timezone,
            this.maxBackfillSlots
          )
          nextRunAt = computed.nextRunAfterUpTo

          if (schedule.misfirePolicy === 'skip') {
            skippedSlots = computed.slots.length
            slotsToLaunch = 0
          } else if (schedule.misfirePolicy === 'coalesce') {
            skippedSlots = Math.max(0, computed.slots.length - 1)
            slotsToLaunch = computed.slots.length > 0 ? 1 : 0
          } else {
            // backfill
            slotsToLaunch = computed.slots.length
          }
        }

        const activeLive = this.isActiveRunStillLive(schedule.activeRunId)
        if (!activeLive && queuedSlots > 0) {
          slotsToLaunch += 1
          queuedSlots -= 1
        }

        if (slotsToLaunch === 0) {
          this.store.db
            .prepare(
              `UPDATE cron_schedules
               SET next_run_at = ?, queued_slots = ?,
                   active_run_id = CASE WHEN ? = 1 THEN active_run_id ELSE NULL END,
                   updated_at = ?
               WHERE schedule_id = ?`
            )
            .run(nextRunAt, queuedSlots, activeLive ? 1 : 0, now, schedule.scheduleId)
          return {
            scheduleId: schedule.scheduleId,
            action: 'skipped_misfire' as const,
            triggeredRunIds: [],
            cancelledRunIds: [],
            skippedSlots,
            timerIds: []
          }
        }

        const triggeredRunIds: string[] = []
        const cancelledRunIds: string[] = []
        const timerIds: string[] = []
        let activeRunId = activeLive ? schedule.activeRunId : null

        if (activeRunId) {
          if (schedule.overlapPolicy === 'forbid') {
            this.store.db
              .prepare(`UPDATE cron_schedules SET next_run_at = ?, updated_at = ? WHERE schedule_id = ?`)
              .run(nextRunAt, now, schedule.scheduleId)
            return {
              scheduleId: schedule.scheduleId,
              action: 'forbidden_overlap' as const,
              triggeredRunIds: [],
              cancelledRunIds: [],
              skippedSlots,
              timerIds: []
            }
          }
          if (schedule.overlapPolicy === 'queue') {
            queuedSlots += slotsToLaunch
            this.store.db
              .prepare(
                `UPDATE cron_schedules
                 SET next_run_at = ?, queued_slots = ?, updated_at = ?
                 WHERE schedule_id = ?`
              )
              .run(nextRunAt, queuedSlots, now, schedule.scheduleId)
            return {
              scheduleId: schedule.scheduleId,
              action: 'queued' as const,
              triggeredRunIds: [],
              cancelledRunIds: [],
              skippedSlots,
              timerIds: []
            }
          }
          if (schedule.overlapPolicy === 'cancel_previous') {
            this.store.transitionRun({
              runId: activeRunId,
              toState: 'CANCELLED',
              eventType: 'schedule_overlap_cancelled',
              summary: `Cancelled previous run due to cancel_previous overlap policy on schedule ${schedule.scheduleId}`,
              systemOverride: true,
              payload: { scheduleId: schedule.scheduleId }
            })
            this.timers.cancelTimersForRun(activeRunId)
            cancelledRunIds.push(activeRunId)
            activeRunId = null
          }
        }

        let rateLimited = false
        for (let i = 0; i < slotsToLaunch; i++) {
          if (!this.hasTenantRateCapacity(schedule, now)) {
            rateLimited = true
            queuedSlots += slotsToLaunch - i
            break
          }
          const run = this.store.createRun({
            tenantId: schedule.tenantId,
            workflowName: schedule.workflowName,
            workflowVersion: schedule.workflowVersion,
            initialState: 'SCHEDULED',
            metadata: {
              scheduleId: schedule.scheduleId,
              payloadRef: schedule.payloadRef,
              slotIndex: i
            }
          })
          const jitterOffset = schedule.jitterMs > 0 ? Math.max(0, Math.min(schedule.jitterMs, this.jitterFn(schedule.jitterMs))) : 0
          const timer = this.timers.scheduleTimer({
            runId: run.runId,
            tenantId: schedule.tenantId,
            kind: 'schedule_wake',
            wakeAt: now + jitterOffset,
            payloadRef: schedule.payloadRef,
            scheduleId: schedule.scheduleId
          })
          this.recordRateHit(schedule.tenantId, schedule.scheduleId, now)
          triggeredRunIds.push(run.runId)
          timerIds.push(timer.timerId)
          activeRunId = run.runId
        }

        this.store.db
          .prepare(
            `UPDATE cron_schedules
             SET next_run_at = ?, last_run_at = CASE WHEN ? > 0 THEN ? ELSE last_run_at END,
                 active_run_id = ?, queued_slots = ?, updated_at = ?
             WHERE schedule_id = ?`
          )
          .run(
            nextRunAt,
            triggeredRunIds.length,
            now,
            activeRunId,
            queuedSlots,
            now,
            schedule.scheduleId
          )

        return {
          scheduleId: schedule.scheduleId,
          action: rateLimited && triggeredRunIds.length === 0 ? ('rate_limited' as const) : ('fired' as const),
          triggeredRunIds,
          cancelledRunIds,
          skippedSlots,
          timerIds
        }
      })

      if (outcome) outcomes.push(outcome)
    }

    return outcomes
  }
}
