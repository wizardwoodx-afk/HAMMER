/**
 * Wake Queue — the in-memory agent wake queue with coalescing and opt-in
 * timers, plus the Spend Budgets ledger behind it.
 *
 * The queue itself is in-memory only: entries live and die with this
 * process, and a fresh instance always starts with an empty queue. What
 * persists is the Spend Budgets ledger — budgets and spend, nothing else —
 * at:
 *
 *   <root>/spend-budgets.json
 *   { budgets: Record<key, { limitUsd }>,
 *     spend:   Record<key, Record<month, SpendMonthBucket>> }
 *     key = `${scopeKind}:${scopeId}`, month = `YYYY-MM` (UTC)
 *
 * The ledger is loaded lazily and synchronously on first budget use, and
 * every mutation rewrites it synchronously through the crash-safe atomic
 * writer (this API is synchronous, so it uses the sync twin). A ledger
 * file that exists but cannot be parsed is refused with a typed error and
 * left byte-for-byte unchanged — never silently reset to empty.
 *
 * Coalescing: a wake request for the same agent, reason and task that
 * lands while an earlier entry is still younger than the coalesce window
 * merges into that entry (count incremented, request time refreshed)
 * instead of stacking a duplicate wake.
 *
 * Timers are opt-in per agent: nothing fires unless setTimer() armed it.
 * A timer whose interval has elapsed is reported due exactly once per
 * interval by dueTimerAgents(), which marks it fired as it reports it.
 * Pending queue entries do not suppress a due timer — an agent with
 * queued wakes still counts as due when its timer comes around.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFileSync } from '../atomic'
import { newId } from '../util'

/* ── Exported shapes ───────────────────────────────────────────────────────── */

export type WakeReason =
  | 'timer'
  | 'assignment'
  | 'comment'
  | 'manual'
  | 'approval'
  | 'routine'
  | 'handoff'

export interface WakeEntry {
  id: string
  agentId: string
  reason: WakeReason
  taskId?: string
  detail?: string
  requestedAt: string
  coalescedCount: number
}

export type BudgetScopeKind = 'company' | 'agent' | 'project'

export interface SpendAssessment {
  scopeKind: BudgetScopeKind
  scopeId: string
  spentUsd: number
  estimatedUsd: number
  unpricedCount: number
  limitUsd: number | null
  pct: number | null
  state: 'ok' | 'warning' | 'paused' | 'unlimited'
}

/**
 * A what-if assessment: the current assessment with one hypothetical
 * spend added. Nothing is recorded — this is the pre-flight check a
 * planner runs before committing to expensive work.
 */
export interface SpendProjection extends SpendAssessment {
  /** The hypothetical additional spend this projection added. */
  projectedAddUsd: number
  /** True when the projected spend crosses into warning but today is ok. */
  wouldWarn: boolean
  /** True when the projected spend crosses into paused but today is not paused. */
  wouldPause: boolean
}

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class WakeQueueError extends Error {
  override readonly name: string = 'WakeQueueError'
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */

const WAKE_REASONS: ReadonlySet<string> = new Set([
  'timer',
  'assignment',
  'comment',
  'manual',
  'approval',
  'routine',
  'handoff'
])

const BUDGET_SCOPE_KINDS: ReadonlySet<string> = new Set(['company', 'agent', 'project'])

const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/

const DEFAULT_COALESCE_WINDOW_MS = 30_000

/** `YYYY-MM` in UTC for an epoch-ms value or a parseable date string. */
export function monthKey(isoOrMs: string | number): string {
  if (typeof isoOrMs === 'string') {
    const trimmed = isoOrMs.trim()
    if (MONTH_KEY_RE.test(trimmed)) return trimmed
  }
  const date = typeof isoOrMs === 'string' ? new Date(isoOrMs.trim()) : new Date(isoOrMs)
  if (!Number.isFinite(date.getTime())) {
    throw new WakeQueueError(
      `Wake Queue cannot derive a month from "${String(isoOrMs)}" — expected epoch milliseconds or a parseable date.`
    )
  }
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${month}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new WakeQueueError(`Wake Queue requires a non-empty ${field}.`)
  }
  return value
}

function requireNonNegativeAmount(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new WakeQueueError(`Wake Queue requires ${field} to be a finite number >= 0.`)
  }
  return value
}

function requireScopeKind(value: unknown): BudgetScopeKind {
  if (typeof value !== 'string' || !BUDGET_SCOPE_KINDS.has(value)) {
    throw new WakeQueueError(
      `Wake Queue budget scope kind must be one of "company", "agent" or "project"; got "${String(value)}".`
    )
  }
  return value as BudgetScopeKind
}

function scopeKeyOf(scopeKind: BudgetScopeKind, scopeId: string): string {
  return `${scopeKind}:${scopeId}`
}

/* ── Persisted ledger shapes ─────────────────────────────────────────────── */

interface SpendMonthBucket {
  usd: number
  estimatedUsd: number
  unpricedCount: number
  tokensIn: number
  tokensOut: number
}

interface PersistedLedger {
  budgets: Record<string, { limitUsd: number }>
  spend: Record<string, Record<string, SpendMonthBucket>>
}

interface TimerState {
  intervalSec: number
  lastFiredAtMs: number
}

function corruptLedger(detail: string): WakeQueueError {
  return new WakeQueueError(
    `Wake Queue Spend Budgets ledger is corrupt or unreadable (${detail}). It was left unchanged — nothing was deleted or overwritten.`
  )
}

function bucketNumberField(bucket: Record<string, unknown>, field: string): number {
  const value = bucket[field]
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw corruptLedger(`spend bucket field "${field}" is not a finite number >= 0`)
  }
  return value
}

function parseLedger(raw: string): PersistedLedger {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw corruptLedger('not valid JSON')
  }
  if (!isRecord(parsed)) throw corruptLedger('top level is not an object')
  const budgetsRaw = parsed.budgets ?? {}
  const spendRaw = parsed.spend ?? {}
  if (!isRecord(budgetsRaw)) throw corruptLedger('budgets is not an object')
  if (!isRecord(spendRaw)) throw corruptLedger('spend is not an object')

  const budgets: Record<string, { limitUsd: number }> = {}
  for (const [key, value] of Object.entries(budgetsRaw)) {
    if (!isRecord(value)) throw corruptLedger(`budget "${key}" is not an object`)
    const limitUsd = value.limitUsd
    if (typeof limitUsd !== 'number' || !Number.isFinite(limitUsd) || limitUsd < 0) {
      throw corruptLedger(`budget "${key}" has no valid limitUsd`)
    }
    budgets[key] = { limitUsd }
  }

  const spend: Record<string, Record<string, SpendMonthBucket>> = {}
  for (const [key, monthsRaw] of Object.entries(spendRaw)) {
    if (!isRecord(monthsRaw)) throw corruptLedger(`spend for "${key}" is not an object`)
    const months: Record<string, SpendMonthBucket> = {}
    for (const [month, bucketRaw] of Object.entries(monthsRaw)) {
      if (!MONTH_KEY_RE.test(month)) throw corruptLedger(`spend month "${month}" is not YYYY-MM`)
      if (!isRecord(bucketRaw)) throw corruptLedger(`spend bucket "${key}/${month}" is not an object`)
      months[month] = {
        usd: bucketNumberField(bucketRaw, 'usd'),
        estimatedUsd: bucketNumberField(bucketRaw, 'estimatedUsd'),
        unpricedCount: bucketNumberField(bucketRaw, 'unpricedCount'),
        tokensIn: bucketNumberField(bucketRaw, 'tokensIn'),
        tokensOut: bucketNumberField(bucketRaw, 'tokensOut')
      }
    }
    spend[key] = months
  }
  return { budgets, spend }
}

/* ── Wake Queue + Spend Budgets ──────────────────────────────────────────── */

export class WakeQueue {
  private readonly rootDirOverride?: string
  private resolvedRootDir: string | null = null
  private readonly nowFn: () => number
  private readonly coalesceWindowMs: number

  /** Per-agent FIFO lanes. In-memory only — never persisted. */
  private readonly queues = new Map<string, WakeEntry[]>()
  /** Opt-in per-agent timers. In-memory only. */
  private readonly timers = new Map<string, TimerState>()

  private loaded = false
  private budgets: Record<string, { limitUsd: number }> = {}
  private spend: Record<string, Record<string, SpendMonthBucket>> = {}

  constructor(opts?: { rootDir?: string; now?: () => number; coalesceWindowMs?: number }) {
    if (opts?.rootDir !== undefined) {
      this.rootDirOverride = requireId(opts.rootDir, 'rootDir')
    }
    if (opts?.now !== undefined && typeof opts.now !== 'function') {
      throw new WakeQueueError('Wake Queue requires the now option to be a function returning epoch milliseconds.')
    }
    this.nowFn = opts?.now ?? (() => Date.now())
    const window = opts?.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS
    if (typeof window !== 'number' || !Number.isFinite(window) || window < 0) {
      throw new WakeQueueError('Wake Queue requires coalesceWindowMs to be a finite number >= 0.')
    }
    this.coalesceWindowMs = window
  }

  /* ── Queue ─────────────────────────────────────────────────────────────── */

  /**
   * Queue a wake for an agent. When a pending entry for the same agent,
   * reason and task is younger than the coalesce window, the request
   * merges into it: its coalescedCount increments and its requestedAt
   * refreshes to now (so the window slides from the latest request).
   */
  enqueue(input: {
    agentId: string
    reason: WakeReason
    taskId?: string
    detail?: string
  }): { entry: WakeEntry; coalesced: boolean } {
    const agentId = requireId(input?.agentId, 'agentId')
    if (typeof input?.reason !== 'string' || !WAKE_REASONS.has(input.reason)) {
      throw new WakeQueueError(
        `Wake Queue wake reason must be one of ${[...WAKE_REASONS].join(', ')}; got "${String(input?.reason)}".`
      )
    }
    const reason = input.reason
    const taskId = input.taskId !== undefined ? requireId(input.taskId, 'taskId') : undefined
    if (input.detail !== undefined && typeof input.detail !== 'string') {
      throw new WakeQueueError('Wake Queue wake detail must be a string when provided.')
    }

    const atMs = this.nowMs()
    const requestedAt = new Date(atMs).toISOString()
    const lane = this.queues.get(agentId) ?? []

    for (let i = lane.length - 1; i >= 0; i -= 1) {
      const existing = lane[i]!
      if (existing.reason !== reason || existing.taskId !== taskId) continue
      const ageMs = atMs - Date.parse(existing.requestedAt)
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < this.coalesceWindowMs) {
        existing.coalescedCount += 1
        existing.requestedAt = requestedAt
        if (input.detail !== undefined) existing.detail = input.detail
        // Hand out a copy (like peek/drain): returning the live entry let a
        // caller rewrite coalescedCount/detail inside the queue.
        return { entry: { ...existing }, coalesced: true }
      }
    }

    const entry: WakeEntry = {
      id: newId('wake'),
      agentId,
      reason,
      ...(taskId !== undefined ? { taskId } : {}),
      ...(input.detail !== undefined ? { detail: input.detail } : {}),
      requestedAt,
      coalescedCount: 0
    }
    lane.push(entry)
    this.queues.set(agentId, lane)
    return { entry: { ...entry }, coalesced: false }
  }

  /** Remove and return up to `max` entries for an agent, oldest first. */
  drain(agentId: string, max?: number): WakeEntry[] {
    const lane = this.queues.get(agentId)
    if (!lane || lane.length === 0) return []
    let count = lane.length
    if (max !== undefined) {
      if (typeof max !== 'number' || !Number.isFinite(max)) {
        throw new WakeQueueError('Wake Queue drain max must be a finite number when provided.')
      }
      count = Math.max(0, Math.floor(max))
    }
    const removed = lane.splice(0, count)
    if (lane.length === 0) this.queues.delete(agentId)
    return removed.map((entry) => ({ ...entry }))
  }

  /** Pending entries for an agent, oldest first, without removing them. */
  peek(agentId: string): WakeEntry[] {
    return (this.queues.get(agentId) ?? []).map((entry) => ({ ...entry }))
  }

  pendingCount(agentId?: string): number {
    if (agentId !== undefined) return this.queues.get(agentId)?.length ?? 0
    let total = 0
    for (const lane of this.queues.values()) total += lane.length
    return total
  }

  /* ── Opt-in timers ─────────────────────────────────────────────────────── */

  /**
   * Arm (or, with null, disarm) an agent's wake timer. Arming starts the
   * clock now: the agent first becomes due one interval from this call.
   * Re-arming resets that clock.
   */
  setTimer(agentId: string, intervalSec: number | null): void {
    const id = requireId(agentId, 'agentId')
    if (intervalSec === null) {
      this.timers.delete(id)
      return
    }
    if (typeof intervalSec !== 'number' || !Number.isFinite(intervalSec) || intervalSec <= 0) {
      throw new WakeQueueError('Wake Queue timer intervalSec must be a finite number > 0, or null to disable.')
    }
    this.timers.set(id, { intervalSec, lastFiredAtMs: this.nowMs() })
  }

  /**
   * Agents whose timer interval has elapsed since they last fired.
   * Reporting an agent marks it fired at `atMs`, so it is not reported
   * again until another full interval passes. Agents with no timer are
   * never due — timers are opt-in only. Pending queue entries do not
   * suppress a due timer: an agent with queued wakes still counts as due.
   */
  dueTimerAgents(atMs?: number): string[] {
    const at = atMs === undefined ? this.nowMs() : atMs
    if (typeof at !== 'number' || !Number.isFinite(at)) {
      throw new WakeQueueError('Wake Queue dueTimerAgents requires a finite atMs when provided.')
    }
    const due: string[] = []
    for (const [agentId, timer] of this.timers) {
      if (at - timer.lastFiredAtMs >= timer.intervalSec * 1000) {
        due.push(agentId)
        timer.lastFiredAtMs = at
      }
    }
    return due
  }

  /* ── Spend Budgets ─────────────────────────────────────────────────────── */

  setBudget(scopeKind: BudgetScopeKind, scopeId: string, limitUsd: number): void {
    const key = this.requireScopeKey(scopeKind, scopeId)
    const limit = requireNonNegativeAmount(limitUsd, 'limitUsd')
    this.ensureLoaded()
    // Persist first, swap in-memory state only after the write lands: a
    // failed save must not leave a phantom budget the disk never held.
    const nextBudgets = { ...this.budgets, [key]: { limitUsd: limit } }
    this.persist(nextBudgets, this.spend)
    this.budgets = nextBudgets
  }

  /**
   * Install a budget for a scope only when none is configured yet, and
   * return the current-month assessment. This is how a declared engine cap
   * seeds the ledger without owning it: an existing budget (an operator
   * raise, an incident resolution) is never overwritten by the default.
   */
  ensureBudget(scopeKind: BudgetScopeKind, scopeId: string, limitUsd: number): SpendAssessment {
    const kind = requireScopeKind(scopeKind)
    const id = requireId(scopeId, 'scopeId')
    const limit = requireNonNegativeAmount(limitUsd, 'limitUsd')
    this.ensureLoaded()
    const key = scopeKeyOf(kind, id)
    if (this.budgets[key] === undefined) {
      // Same persist-then-swap law as setBudget.
      const nextBudgets = { ...this.budgets, [key]: { limitUsd: limit } }
      this.persist(nextBudgets, this.spend)
      this.budgets = nextBudgets
    }
    return this.buildAssessment(kind, id, monthKey(this.nowMs()))
  }

  /**
   * Record spend against a scope in the current UTC month and return the
   * updated assessment. Unpriced spend adds no dollars — it only raises
   * the unpriced count, which the assessment exposes so the unknown cost
   * stays visible. Estimated spend counts toward the total and is tracked
   * as the estimated subset of it. Token counts accumulate either way.
   */
  recordSpend(
    scopeKind: BudgetScopeKind,
    scopeId: string,
    usd: number,
    meta?: { estimated?: boolean; unpriced?: boolean; tokensIn?: number; tokensOut?: number }
  ): SpendAssessment {
    const kind = requireScopeKind(scopeKind)
    const key = this.requireScopeKey(kind, scopeId)
    const amount = requireNonNegativeAmount(usd, 'usd')
    const tokensIn = meta?.tokensIn !== undefined ? requireNonNegativeAmount(meta.tokensIn, 'tokensIn') : 0
    const tokensOut =
      meta?.tokensOut !== undefined ? requireNonNegativeAmount(meta.tokensOut, 'tokensOut') : 0

    this.ensureLoaded()
    const month = monthKey(this.nowMs())
    // Build the next ledger on copies and swap only after a successful
    // save, so a failed persist records no spend anywhere.
    const nextSpend: WakeQueue['spend'] = { ...this.spend }
    const months: Record<string, SpendMonthBucket> = { ...(nextSpend[key] ?? {}) }
    const existingBucket = months[month]
    const bucket: SpendMonthBucket = existingBucket
      ? { ...existingBucket }
      : { usd: 0, estimatedUsd: 0, unpricedCount: 0, tokensIn: 0, tokensOut: 0 }
    bucket.tokensIn += tokensIn
    bucket.tokensOut += tokensOut
    if (meta?.unpriced) {
      bucket.unpricedCount += 1
    } else {
      bucket.usd += amount
      if (meta?.estimated) bucket.estimatedUsd += amount
    }
    months[month] = bucket
    nextSpend[key] = months
    this.persist(this.budgets, nextSpend)
    this.spend = nextSpend
    return this.buildAssessment(kind, scopeId, month)
  }

  /** Current-month assessment: no limit → unlimited; >=100% → paused; >=80% → warning. */
  assessment(scopeKind: BudgetScopeKind, scopeId: string): SpendAssessment {
    const kind = requireScopeKind(scopeKind)
    this.ensureLoaded()
    return this.buildAssessment(kind, scopeId, monthKey(this.nowMs()))
  }

  /**
   * Every configured budget with its current-month assessment, sorted by
   * scope kind then scope id. The dashboard's spend table reads this; the
   * ledger itself stays the record (this is a view, never a write).
   */
  listBudgets(): SpendAssessment[] {
    this.ensureLoaded()
    const month = monthKey(this.nowMs())
    return Object.keys(this.budgets)
      .sort()
      .flatMap((key) => {
        const sep = key.indexOf(':')
        if (sep <= 0) return []
        const kind = key.slice(0, sep)
        if (!BUDGET_SCOPE_KINDS.has(kind)) return []
        return [this.buildAssessment(kind as BudgetScopeKind, key.slice(sep + 1), month)]
      })
  }

  isPaused(scopeKind: BudgetScopeKind, scopeId: string): boolean {
    return this.assessment(scopeKind, scopeId).state === 'paused'
  }

  /**
   * What-if assessment with `additionalUsd` of priced spend added to the
   * current month. Records nothing. Thresholds mirror buildAssessment
   * exactly (limit 0 with any spend reads 100%), so a projection that
   * says "paused" is the same pause recordSpend would produce.
   */
  projectedAssessment(
    scopeKind: BudgetScopeKind,
    scopeId: string,
    additionalUsd: number
  ): SpendProjection {
    const kind = requireScopeKind(scopeKind)
    if (typeof additionalUsd !== 'number' || !Number.isFinite(additionalUsd) || additionalUsd < 0) {
      throw new WakeQueueError(
        `Wake Queue projected spend must be a finite non-negative number; got "${String(additionalUsd)}".`
      )
    }
    const base = this.assessment(kind, scopeId)
    const spentUsd = base.spentUsd + additionalUsd
    const pct =
      base.limitUsd === null
        ? null
        : base.limitUsd === 0
          ? spentUsd > 0
            ? 100
            : 0
          : (spentUsd / base.limitUsd) * 100
    const state: SpendAssessment['state'] =
      base.limitUsd === null
        ? 'unlimited'
        : pct !== null && pct >= 100
          ? 'paused'
          : pct !== null && pct >= 80
            ? 'warning'
            : 'ok'
    const rank: Record<SpendAssessment['state'], number> = {
      unlimited: 0,
      ok: 0,
      warning: 1,
      paused: 2
    }
    return {
      ...base,
      spentUsd,
      pct,
      state,
      projectedAddUsd: additionalUsd,
      wouldWarn: rank[state] > rank[base.state] && state === 'warning',
      wouldPause: rank[state] > rank[base.state] && state === 'paused'
    }
  }

  spendInMonth(scopeKind: BudgetScopeKind, scopeId: string, monthKeyStr: string): number {
    const kind = requireScopeKind(scopeKind)
    if (typeof monthKeyStr !== 'string' || !MONTH_KEY_RE.test(monthKeyStr.trim())) {
      throw new WakeQueueError(
        `Wake Queue spend month must be a YYYY-MM month key; got "${String(monthKeyStr)}".`
      )
    }
    this.ensureLoaded()
    return this.spend[scopeKeyOf(kind, scopeId)]?.[monthKeyStr.trim()]?.usd ?? 0
  }

  /* ── Internals ─────────────────────────────────────────────────────────── */

  private nowMs(): number {
    const value = this.nowFn()
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new WakeQueueError('Wake Queue clock returned an invalid time.')
    }
    return value
  }

  private requireScopeKey(scopeKind: BudgetScopeKind, scopeId: string): string {
    const kind = requireScopeKind(scopeKind)
    return scopeKeyOf(kind, requireId(scopeId, 'scopeId'))
  }

  private buildAssessment(
    scopeKind: BudgetScopeKind,
    scopeId: string,
    month: string
  ): SpendAssessment {
    const key = scopeKeyOf(scopeKind, scopeId)
    const limitUsd = this.budgets[key]?.limitUsd ?? null
    const bucket = this.spend[key]?.[month]
    const spentUsd = bucket?.usd ?? 0
    const pct =
      limitUsd === null ? null : limitUsd === 0 ? (spentUsd > 0 ? 100 : 0) : (spentUsd / limitUsd) * 100
    const state: SpendAssessment['state'] =
      limitUsd === null ? 'unlimited' : pct !== null && pct >= 100 ? 'paused' : pct !== null && pct >= 80 ? 'warning' : 'ok'
    return {
      scopeKind,
      scopeId,
      spentUsd,
      estimatedUsd: bucket?.estimatedUsd ?? 0,
      unpricedCount: bucket?.unpricedCount ?? 0,
      limitUsd,
      pct,
      state
    }
  }

  private rootDir(): string {
    if (this.rootDirOverride !== undefined) return this.rootDirOverride
    this.resolvedRootDir ??= join(getPaths().root, 'wake-queue')
    return this.resolvedRootDir
  }

  private ledgerFile(): string {
    return join(this.rootDir(), 'spend-budgets.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    let raw: string
    try {
      raw = readFileSync(this.ledgerFile(), 'utf8')
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') {
        this.loaded = true
        return
      }
      throw corruptLedger(
        error instanceof Error ? error.message : 'unreadable ledger file'
      )
    }
    const parsed = parseLedger(raw)
    this.budgets = parsed.budgets
    this.spend = parsed.spend
    this.loaded = true
  }

  private persist(
    budgets: Record<string, { limitUsd: number }>,
    spend: Record<string, Record<string, SpendMonthBucket>>
  ): void {
    try {
      atomicWriteFileSync(
        this.ledgerFile(),
        JSON.stringify({ budgets, spend }, null, 2)
      )
    } catch (error) {
      throw new WakeQueueError(
        `Wake Queue Spend Budgets ledger could not be saved: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
}
