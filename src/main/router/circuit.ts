/**
 * SelfImpulse — the sovereign router's runaway-spend circuit breakers.
 *
 * Every cloud send is billed to scopes the caller names — a workflow, an
 * agent (coworker), and/or the day itself — and each scope carries a spend
 * cap. When committed spend on a scope reaches its cap the breaker TRIPS
 * (`open`), and every further send on that scope is refused until the
 * window resets or a human intervenes. This is the second line of defense
 * behind the pre-flight budget gate: even a prompt-injected loop that
 * keeps issuing paid calls is cut off at the cap, per scope.
 *
 * ## Scopes and windows
 *
 * - `daily` — resets at the next UTC day boundary (midnight UTC). The
 *   cap refreshes with the calendar; a tripped daily breaker self-heals
 *   at midnight.
 * - `agent` — a 24-hour window anchored at the breaker's first activity
 *   in its current window (a rolling per-agent day, not a UTC one). When
 *   the anchor lapses, the window rolls fresh.
 * - `workflow` — no time boundary. The window resets only through an
 *   explicit completion (`completeWorkflow`) or a manual `reset`.
 *
 * ## States
 *
 * - `closed` — normal: sends allowed, spend tracked, trips at
 *   `spent ≥ cap`.
 * - `open` — tripped: `assertAllowed` refuses every send on the scope
 *   with `SelfImpulseError('BUDGET_EXCEEDED')` carrying the breaker
 *   details (the error taxonomy has no dedicated BREAKER_OPEN code, so
 *   the spend family's user-actionable code carries it — see the module
 *   deviations note in `router/index.ts`). Receipts from sends that were
 *   already in flight when the breaker tripped are still booked — the
 *   accounting must never lose real money.
 * - `half-open` — after a manual `reset` (or `completeWorkflow`): a
 *   fresh window with a ONE-request probe allowance. The first send is
 *   allowed; if its spend re-crosses the cap the breaker opens again,
 *   otherwise the breaker closes. Subsequent sends before the probe lands
 *   are refused (the allowance is exhausted).
 *
 * ## Durability
 *
 * Breaker records persist in an `AtomicJsonFile` book (validated with
 * zod at the storage boundary). Mutations run under the file's own
 * serialization chain and write through to the in-memory mirror loaded
 * eagerly at construction; await `ready()` once before relying on the
 * async API after a restart. A breaker that has never been seen is
 * simply closed — queries return its would-be state without creating a
 * record, so probing a scope with `assertAllowed` never dirties the
 * book.
 *
 * The wire view (`BreakerState` from `@shared/contracts`) carries
 * `resetsAt` as a non-nullable instant; a workflow breaker has no
 * scheduled boundary, so its wire projection carries the documented
 * `MANUAL_RESET_SENTINEL` (the maximum ISO instant — "resets only by
 * hand", never auto).
 */

import { z } from 'zod'
import {
  SelfImpulseError, zBreakerState, type BreakerState } from '@shared/sovereign'
import { zMoneyMicros } from '../sovereign-support/contracts'
import { AtomicJsonFile } from '../sovereign-support'

// ---------------------------------------------------------------------------
// Constants and types
// ---------------------------------------------------------------------------

/** One day in milliseconds (UTC days have no leap seconds). */
export const DAY_MS = 86_400_000

/**
 * The wire instant used for a workflow breaker's `resetsAt`: workflow
 * windows reset only by completion or manual reset, never by time, so the
 * "resets at" instant is the maximum representable ISO date — a real,
 * documented sentinel meaning "no scheduled boundary".
 */
export const MANUAL_RESET_SENTINEL = '9999-12-31T23:59:59.999Z'

/** The three breaker scopes. */
export type BreakerScope = BreakerState['scope']

/** The internal status of one breaker (richer than the wire's boolean). */
export type BreakerStatus = 'closed' | 'open' | 'half-open'

/** Default caps per scope kind, in micros ($1 = 1,000,000 micros). */
export interface BreakerCaps {
  /** Per-workflow cap. Default $5. */
  workflowMicros: number
  /** Per-agent (coworker) cap per 24h window. Default $10. */
  agentMicros: number
  /** Per-UTC-day cap across everything. Default $25. */
  dailyMicros: number
}

/** Default caps: workflow $5, agent $10 (24h), daily $25 (UTC day). */
export const DEFAULT_BREAKER_CAPS: Readonly<BreakerCaps> = {
  workflowMicros: 5_000_000,
  agentMicros: 10_000_000,
  dailyMicros: 25_000_000
}

/** The persisted breaker record (epoch-ms timestamps, full status). */
export interface BreakerRecord {
  scope: BreakerScope
  /** The scope's reference id (workflow id, coworker id, `day`). */
  ref: string
  /** Cap in force for this breaker (per-ref overrides allowed). */
  capMicros: number
  /** Committed spend inside the current window. */
  spentMicros: number
  /** closed / open / half-open (the wire's `open` boolean is `status === 'open'`). */
  status: BreakerStatus
  /** When the breaker tripped (current window), or null. */
  trippedAtMs: number | null
  /** When the current window opened. */
  windowStartMs: number
  /** When the window auto-resets, or null for workflow (manual only). */
  resetsAtMs: number | null
  /** Remaining probe allowance while half-open. */
  probesRemaining: number
}

/** The persisted book: records keyed by `breakerKey(scope, ref)`. */
export interface BreakerBook {
  records: Record<string, BreakerRecord>
}

/** The zod schema of one persisted record (the storage-boundary contract). */
export const zBreakerRecord = z.object({
  scope: z.enum(['workflow', 'agent', 'daily']),
  ref: z.string().min(1).max(160),
  capMicros: zMoneyMicros,
  spentMicros: zMoneyMicros,
  status: z.enum(['closed', 'open', 'half-open']),
  trippedAtMs: z.number().int().nonnegative().nullable(),
  windowStartMs: z.number().int().nonnegative(),
  resetsAtMs: z.number().int().nonnegative().nullable(),
  probesRemaining: z.number().int().nonnegative()
})

/** The zod schema of the whole persisted book. */
export const zBreakerBook = z.object({
  records: z.record(z.string(), zBreakerRecord)
})

/**
 * The composite key of one breaker. `ref` for the daily scope is
 * conventionally the literal `day` (the scope already carries "today");
 * workflow and agent refs are the workflow / coworker ids.
 */
export function breakerKey(scope: BreakerScope, ref: string): string {
  assertScope(scope)
  assertRef(ref)
  return `${scope}:${ref}`
}

/** Throw unless `scope` is one of the three scopes. */
function assertScope(scope: BreakerScope): void {
  if (scope !== 'workflow' && scope !== 'agent' && scope !== 'daily') {
    throw new SelfImpulseError('INVALID_INPUT', `unknown breaker scope '${String(scope)}'`)
  }
}

/** Throw unless `ref` fits the wire contract (1..160 chars, no null bytes). */
function assertRef(ref: string): void {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 160) {
    throw new SelfImpulseError('INVALID_INPUT', 'breaker ref must be 1..160 chars')
  }
  if (ref.includes('\0')) {
    throw new SelfImpulseError('INVALID_INPUT', 'breaker ref must not contain null bytes')
  }
}

// ---------------------------------------------------------------------------
// UTC window math
// ---------------------------------------------------------------------------

/** The epoch ms of the UTC midnight that starts `ms`'s day. */
export function startOfUtcDay(ms: number): number {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'ms must be a non-negative number')
  }
  const day = Math.floor(ms / DAY_MS)
  return day * DAY_MS
}

/** The epoch ms of the NEXT UTC midnight strictly after `ms`. */
export function nextUtcMidnight(ms: number): number {
  return startOfUtcDay(ms) + DAY_MS
}

// ---------------------------------------------------------------------------
// Wire projection
// ---------------------------------------------------------------------------

/** Render epoch ms as an ISO-8601 UTC instant. */
function isoOf(ms: number): string {
  return new Date(ms).toISOString()
}

/**
 * Project a record into the wire `BreakerState`. The wire's `open` is
 * `status === 'open'` (a half-open breaker allows its one probe, so it is
 * not open in wire terms); `resetsAt` for a manual-only (workflow)
 * breaker carries `MANUAL_RESET_SENTINEL`. The projection is validated
 * against the wire schema before it leaves the module.
 */
export function toBreakerState(record: BreakerRecord): BreakerState {
  const state: BreakerState = {
    scope: record.scope,
    ref: record.ref,
    capMicros: record.capMicros,
    spentMicros: record.spentMicros,
    open: record.status === 'open',
    trippedAt: record.trippedAtMs === null ? null : isoOf(record.trippedAtMs),
    resetsAt:
      record.resetsAtMs === null ? MANUAL_RESET_SENTINEL : isoOf(record.resetsAtMs)
  }
  const parsed = zBreakerState.safeParse(state)
  if (!parsed.success) {
    throw new SelfImpulseError('INTERNAL', 'breaker state failed its wire contract', {
      details: { issues: parsed.error.issues.map((i) => i.message) }
    })
  }
  return parsed.data as BreakerState
}

/**
 * Validate a raw book read from disk; throws on drift so the
 * `AtomicJsonFile` layer quarantines the file and the boot path rebuilds
 * from the fallback.
 */
export function validateBreakerBook(raw: unknown): BreakerBook {
  const parsed = zBreakerBook.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'breaker book failed validation', {
      details: { issues: parsed.error.issues.map((i) => i.message) }
    })
  }
  return parsed.data as BreakerBook
}

/** A real empty book: no breakers tripped, nothing spent. */
export function emptyBreakerBook(): BreakerBook {
  return { records: {} }
}

// ---------------------------------------------------------------------------
// Window mechanics
// ---------------------------------------------------------------------------

/**
 * Roll the record's window forward when its auto-reset boundary has
 * passed (daily and agent scopes). A rolled record is a FRESH window:
 * zero spend, closed status, no trip, recomputed boundary. Workflow
 * records have `resetsAtMs === null` and never roll here.
 */
export function rollIfExpired(record: BreakerRecord, nowMs: number): BreakerRecord {
  if (record.resetsAtMs === null) return record
  if (nowMs < record.resetsAtMs) return record
  if (record.scope === 'daily') {
    return {
      ...record,
      spentMicros: 0,
      status: 'closed',
      trippedAtMs: null,
      probesRemaining: 0,
      windowStartMs: startOfUtcDay(nowMs),
      resetsAtMs: nextUtcMidnight(nowMs)
    }
  }
  return {
    ...record,
    spentMicros: 0,
    status: 'closed',
    trippedAtMs: null,
    probesRemaining: 0,
    windowStartMs: nowMs,
    resetsAtMs: nowMs + DAY_MS
  }
}

/**
 * The default window anchors for a brand-new breaker of `scope` at
 * `nowMs`: daily anchors to the current UTC day, agent anchors at `now`
 * (its rolling 24h), workflow has no boundary (manual only).
 */
function freshWindow(scope: BreakerScope, nowMs: number): {
  windowStartMs: number
  resetsAtMs: number | null
} {
  if (scope === 'daily') {
    return { windowStartMs: startOfUtcDay(nowMs), resetsAtMs: nextUtcMidnight(nowMs) }
  }
  if (scope === 'agent') {
    return { windowStartMs: nowMs, resetsAtMs: nowMs + DAY_MS }
  }
  return { windowStartMs: nowMs, resetsAtMs: null }
}

/** The configured cap for a scope, honoring per-ref overrides. */
function capFor(
  scope: BreakerScope,
  ref: string,
  caps: Readonly<BreakerCaps>,
  overrides: Readonly<Record<string, number>>
): number {
  const overridden = overrides[breakerKey(scope, ref)]
  if (overridden !== undefined) return overridden
  if (scope === 'workflow') return caps.workflowMicros
  if (scope === 'agent') return caps.agentMicros
  return caps.dailyMicros
}

// ---------------------------------------------------------------------------
// SpendBreakers
// ---------------------------------------------------------------------------

/** Construction options for {@link SpendBreakers}. */
export interface SpendBreakersOptions {
  /** The persisted breaker book (see `createBreakersFile`). */
  state: AtomicJsonFile<BreakerBook>
  /** Default caps per scope kind. */
  caps: Readonly<BreakerCaps>
  /** Per-`breakerKey` cap overrides. */
  perRefCaps?: Readonly<Record<string, number>>
  /** Injectable clock (epoch ms); defaults to `Date.now`. */
  clock?: () => number
}

/**
 * The runaway-spend circuit breakers: per-scope caps, live-receipt spend
 * tracking, refusal while open, window resets, half-open probing after
 * manual reset, and durable persistence.
 *
 * - `record` books real spend from inference receipts (creates the
 *   breaker on first spend, trips at `spent ≥ cap`).
 * - `assertAllowed` is the send gate — it throws while a breaker is open
 *   (or a half-open breaker's probe allowance is exhausted) and consumes
 *   the single probe when it allows.
 * - `reset` / `completeWorkflow` open a fresh window in the half-open
 *   probe state.
 */
export class SpendBreakers {
  readonly #state: AtomicJsonFile<BreakerBook>
  readonly #caps: Readonly<BreakerCaps>
  readonly #overrides: Readonly<Record<string, number>>
  readonly #clock: () => number
  #mirror: BreakerBook
  /** Boot load; settles before any method returns. */
  readonly #loaded: Promise<void>

  constructor(opts: SpendBreakersOptions) {
    if (typeof opts !== 'object' || opts === null || !opts.state) {
      throw new SelfImpulseError('INVALID_INPUT', 'SpendBreakers requires a state file')
    }
    validateCaps(opts.caps ?? DEFAULT_BREAKER_CAPS)
    this.#state = opts.state
    this.#caps = opts.caps ?? DEFAULT_BREAKER_CAPS
    this.#overrides = { ...(opts.perRefCaps ?? {}) }
    if (opts.clock !== undefined && typeof opts.clock !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'clock must be a function')
    }
    this.#clock = opts.clock ?? Date.now
    this.#mirror = emptyBreakerBook()
    this.#loaded = this.#load()
    this.#loaded.catch(() => undefined)
  }

  /** Resolves once the persisted book is loaded into the mirror. */
  ready(): Promise<void> {
    return this.#loaded
  }

  /** Load the book eagerly; corrupt files were already quarantined. */
  async #load(): Promise<void> {
    this.#mirror = await this.#state.read()
  }

  /**
   * Book real spend from a live inference receipt onto `scope:ref`.
   * Creates the breaker on first spend with the configured cap, rolls the
   * window if its boundary passed, adds the micros, and trips when
   * `spent ≥ cap`. A record arriving while `half-open` closes the probe
   * (its spend landing under the cap closes the breaker; at/over cap it
   * re-trips). Returns the post-record wire state.
   */
  async record(scope: BreakerScope, ref: string, micros: number): Promise<BreakerState> {
    assertScope(scope)
    assertRef(ref)
    if (!Number.isInteger(micros) || micros < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'micros must be a non-negative integer')
    }
    await this.#loaded
    const key = breakerKey(scope, ref)
    const next = await this.#state.mutate((book) => {
      const now = this.#clock()
      const existing = book.records[key] ?? null
      const rolled = existing === null ? null : rollIfExpired(existing, now)
      const base: BreakerRecord =
        rolled ??
        ({
          scope,
          ref,
          capMicros: capFor(scope, ref, this.#caps, this.#overrides),
          spentMicros: 0,
          status: 'closed',
          trippedAtMs: null,
          ...freshWindow(scope, now),
          probesRemaining: 0
        } satisfies BreakerRecord)
      let updated: BreakerRecord
      if (base.status === 'half-open') {
        // The probe landed: real spend booked; re-trip check decides.
        updated = { ...base, spentMicros: base.spentMicros + micros, probesRemaining: 0 }
      } else {
        updated = { ...base, spentMicros: base.spentMicros + micros }
      }
      if (updated.status === 'half-open') updated = { ...updated, status: 'closed' }
      if (updated.status === 'closed' && updated.spentMicros >= updated.capMicros) {
        updated = { ...updated, status: 'open', trippedAtMs: now }
      }
      return { records: { ...book.records, [key]: updated } }
    })
    this.#mirror = next
    return toBreakerState(next.records[key])
  }

  /**
   * The send gate for one scope. Throws `SelfImpulseError('BUDGET_EXCEEDED')`
   * when the breaker is open (or half-open with its probe already spent)
   * — the refusal details carry the scope, ref, cap and committed spend so
   * callers and the renderer can render exactly which breaker fired. A
   * scope with no record yet is allowed (nothing spent, nothing tripped);
   * probing never creates state. Consuming a probe is the only state this
   * gate ever writes — the common closed case reads the mirror and
   * returns without touching disk.
   */
  async assertAllowed(scope: BreakerScope, ref: string): Promise<void> {
    assertScope(scope)
    assertRef(ref)
    await this.#loaded
    const key = breakerKey(scope, ref)
    const now = this.#clock()
    const existing = this.#mirror.records[key]
    if (existing === undefined) return
    const rolled = rollIfExpired(existing, now)
    if (rolled.status === 'closed') return
    if (rolled.status === 'open') throw openRefusal(rolled)
    // half-open: the single probe allowance
    if (rolled.probesRemaining <= 0) throw probeExhaustedRefusal(rolled)
    const next = await this.#state.mutate((book) => {
      const reNow = this.#clock()
      const record = book.records[key]
      if (record === undefined) return book
      const reRolled = rollIfExpired(record, reNow)
      if (reRolled.status !== 'half-open' || reRolled.probesRemaining <= 0) return book
      const consumed: BreakerRecord = {
        ...reRolled,
        probesRemaining: reRolled.probesRemaining - 1
      }
      return { records: { ...book.records, [key]: consumed } }
    })
    this.#mirror = next
  }

  /**
   * The wire state of one breaker, window-rolled as of the injected
   * clock. A never-seen scope returns its would-be state (closed, the
   * configured cap, zero spent, its scheduled boundary) WITHOUT creating
   * or persisting a record.
   */
  async state(scope: BreakerScope, ref: string): Promise<BreakerState> {
    assertScope(scope)
    assertRef(ref)
    await this.#loaded
    const now = this.#clock()
    const key = breakerKey(scope, ref)
    const existing = this.#mirror.records[key]
    if (existing === undefined) {
      const { windowStartMs, resetsAtMs } = freshWindow(scope, now)
      return toBreakerState({
        scope,
        ref,
        capMicros: capFor(scope, ref, this.#caps, this.#overrides),
        spentMicros: 0,
        status: 'closed',
        trippedAtMs: null,
        windowStartMs,
        resetsAtMs,
        probesRemaining: 0
      })
    }
    return toBreakerState(rollIfExpired(existing, now))
  }

  /**
   * Whether the NEXT send on this scope would be refused: true when the
   * breaker is open, or half-open with its probe allowance already spent.
   * A pure peek — consumes no probe, creates no record, persists nothing.
   * The hybrid router uses it to degrade the cloud lane to local BEFORE
   * any probe is consumed; the dispatch path's hard gate remains
   * `assertAllowed`.
   */
  async willRefuse(scope: BreakerScope, ref: string): Promise<boolean> {
    assertScope(scope)
    assertRef(ref)
    await this.#loaded
    const now = this.#clock()
    const record = this.#mirror.records[breakerKey(scope, ref)]
    if (record === undefined) return false
    const rolled = rollIfExpired(record, now)
    if (rolled.status === 'open') return true
    return rolled.status === 'half-open' && rolled.probesRemaining <= 0
  }

  /** Every persisted breaker as a wire state, window-rolled to now. */
  async list(): Promise<BreakerState[]> {
    await this.#loaded
    const now = this.#clock()
    return Object.values(this.#mirror.records)
      .map((record) => toBreakerState(rollIfExpired(record, now)))
      .sort((a, b) =>
        a.scope === b.scope ? a.ref.localeCompare(b.ref) : a.scope.localeCompare(b.scope)
      )
  }

  /**
   * Manual reset: open a FRESH window for the scope in the half-open
   * probe state (spent zeroed, trip cleared, one probe allowed). Resetting
   * a never-seen scope returns its would-be closed state without creating
   * a record. For workflow scopes this is the operator's reset; the
   * natural-path reset is `completeWorkflow`.
   */
  async reset(scope: BreakerScope, ref: string): Promise<BreakerState> {
    assertScope(scope)
    assertRef(ref)
    await this.#loaded
    const key = breakerKey(scope, ref)
    if (this.#mirror.records[key] === undefined) {
      return this.state(scope, ref)
    }
    const next = await this.#state.mutate((book) => {
      const now = this.#clock()
      const existing = book.records[key]
      if (existing === undefined) return book
      const { windowStartMs, resetsAtMs } = freshWindow(scope, now)
      const fresh: BreakerRecord = {
        ...existing,
        spentMicros: 0,
        status: 'half-open',
        trippedAtMs: null,
        windowStartMs,
        resetsAtMs,
        probesRemaining: 1
      }
      return { records: { ...book.records, [key]: fresh } }
    })
    this.#mirror = next
    const record = next.records[key]
    if (record === undefined) {
      throw new SelfImpulseError('INTERNAL', 'manual reset lost its record')
    }
    return toBreakerState(record)
  }

  /**
   * Complete a workflow: the natural-path window reset for the `workflow`
   * scope — a fresh half-open window with one probe (the next run under
   * this workflow id is its first send). Behaves like `reset` and is
   * named for the completion path the engine calls.
   */
  async completeWorkflow(ref: string): Promise<BreakerState> {
    return this.reset('workflow', ref)
  }

  /**
   * Override the cap of one breaker (per-ref). Creates the breaker record
   * if the scope was never seen (pre-configuring a workflow's cap before
   * it starts is legitimate). If committed spend already meets the new
   * lower cap the breaker trips immediately.
   */
  async setCap(scope: BreakerScope, ref: string, capMicros: number): Promise<BreakerState> {
    assertScope(scope)
    assertRef(ref)
    if (!Number.isInteger(capMicros) || capMicros <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'capMicros must be a positive integer')
    }
    await this.#loaded
    const key = breakerKey(scope, ref)
    const next = await this.#state.mutate((book) => {
      const now = this.#clock()
      const existing = book.records[key] ?? null
      const rolled = existing === null ? null : rollIfExpired(existing, now)
      const base: BreakerRecord =
        rolled ??
        ({
          scope,
          ref,
          capMicros,
          spentMicros: 0,
          status: 'closed',
          trippedAtMs: null,
          ...freshWindow(scope, now),
          probesRemaining: 0
        } satisfies BreakerRecord)
      let updated: BreakerRecord = { ...base, capMicros }
      if (updated.status === 'closed' && updated.spentMicros >= capMicros) {
        updated = { ...updated, status: 'open', trippedAtMs: now }
      }
      return { records: { ...book.records, [key]: updated } }
    })
    this.#mirror = next
    const record = next.records[key]
    if (record === undefined) {
      throw new SelfImpulseError('INTERNAL', 'setCap lost its record')
    }
    return toBreakerState(record)
  }
}

/** The refusal error for an open breaker. */
function openRefusal(record: BreakerRecord): SelfImpulseError {
  return new SelfImpulseError(
    'BUDGET_EXCEEDED',
    `spend circuit breaker open on ${record.scope}:${record.ref} — all sends refused until the window resets`,
    {
      details: {
        breakerScope: record.scope,
        breakerRef: record.ref,
        capMicros: record.capMicros,
        spentMicros: record.spentMicros,
        status: 'open'
      }
    }
  )
}

/** The refusal error for a half-open breaker whose probe was spent. */
function probeExhaustedRefusal(record: BreakerRecord): SelfImpulseError {
  return new SelfImpulseError(
    'BUDGET_EXCEEDED',
    `spend circuit breaker half-open on ${record.scope}:${record.ref} — probe allowance already spent`,
    {
      details: {
        breakerScope: record.scope,
        breakerRef: record.ref,
        capMicros: record.capMicros,
        spentMicros: record.spentMicros,
        status: 'half-open'
      }
    }
  )
}

/** Validate a caps document. */
function validateCaps(caps: Readonly<BreakerCaps>): void {
  if (typeof caps !== 'object' || caps === null) {
    throw new SelfImpulseError('INVALID_INPUT', 'caps must be an object')
  }
  for (const [name, value] of [
    ['workflowMicros', caps.workflowMicros],
    ['agentMicros', caps.agentMicros],
    ['dailyMicros', caps.dailyMicros]
  ] as const) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', `caps.${name} must be a positive integer`)
    }
  }
}

/**
 * Assemble the persisted breaker book file at `filePath` — the storage
 * factory the composition root (and tests) pass into
 * `SpendBreakers`.
 */
export function createBreakersFile(filePath: string): AtomicJsonFile<BreakerBook> {
  return new AtomicJsonFile<BreakerBook>(filePath, validateBreakerBook, emptyBreakerBook)
}
