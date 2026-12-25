/**
 * Flight Recorder — a tamper-evident, replayable, auditor-exportable
 * in-memory record of a run, plus the Cost Guard that halts a run when
 * its per-task ceilings are exceeded.
 *
 * This is the sealing/export layer over the run timeline. It does not
 * persist anything (no fs): durable per-task storage lives in the step
 * journal; this recorder keeps the same timeline concept in memory so a
 * run can be verified, replayed, budgeted, and handed to an auditor as a
 * self-contained bundle.
 *
 * Hash chain: events are appended in order, `seq` starts at 0, the first
 * event has prevHash '' (the genesis link), and each event is sealed as
 *
 *   hash = sha256(prevHash + stable(record without `hash`))
 *
 * computed over stable (key-sorted) JSON, so an auditor can recompute the
 * whole chain offline from an exported bundle alone. Edits, deletions,
 * and reorders all break the chain at a reportable seq. Hashing stays
 * cheap: sha256 of one bounded record per event.
 *
 * Bounds: `maxEvents` (default 10000) is a hard cap — recording beyond it
 * throws FlightRecorderError rather than silently dropping the trail.
 * `detail` longer than `maxDetailChars` (default 2000) is stored as its
 * first `maxDetailChars` characters followed by the truncation marker
 * `...[truncated]`, so a truncated detail is always visibly truncated
 * (stored length is then maxDetailChars + marker length).
 *
 * Replay decision: `replay()` returns *all* events in stored order plus
 * `verified` and, when the chain is broken, `brokenAtSeq` — an auditor
 * sees the whole record and exactly where it diverged, rather than a
 * silently shortened prefix.
 *
 * Cost Guard: `observe()` accumulates steps (one per call), wall-clock
 * milliseconds, simulated dollars, and tokens, and breaches when any
 * cumulative total *exceeds* its limit (landing exactly on a limit is
 * still allowed). Breach detection order is steps, then time, then cost,
 * then tokens. A breach is sticky: every later verdict stays denied with
 * the first breach kind until `reset()`. `checkStep()` is a pure
 * pre-step gate (no accumulation, and its steps verdict does not stick),
 * and `wouldExceed()` previews cost/token spend against the remaining
 * budget without mutating anything. When a guard breaches, the caller
 * records the verdict in the trail as a `budget` event, so the halt
 * itself is part of the sealed record.
 */
import { createHash } from 'node:crypto'

export class FlightRecorderError extends Error {
  override readonly name: string = 'FlightRecorderError'
}

export type FlightEventKind = 'run' | 'step' | 'tool' | 'model' | 'approval' | 'note' | 'budget'

export interface FlightEventInput {
  kind: FlightEventKind
  name: string
  taskId?: string
  runId?: string
  /** The acting agent, when the caller knows it. Carried so a flight event
   *  can be joined to the governance record and receipt for the same action
   *  (attribution was previously only expressible inside `detail` text). */
  agentId?: string
  /** The governed action this event belongs to, when there is one. Joins the
   *  flight timeline to the gate decision and the signed receipt pair. */
  actionId?: string
  status?: 'started' | 'completed' | 'failed' | 'skipped'
  detail?: string
  costUsd?: number
  tokens?: number
}

export interface FlightRecord extends FlightEventInput {
  seq: number
  at: string
  prevHash: string
  hash: string
}

export const FLIGHT_RECORDER_FORMAT = 'flight-recorder-bundle'

export interface FlightBundle {
  format: typeof FLIGHT_RECORDER_FORMAT
  version: 1
  exportedAt: string
  eventCount: number
  tipHash: string
  verified: boolean
  events: FlightRecord[]
}

export interface CostLimits {
  maxSteps: number
  maxWallMs: number
  maxCostUsd: number
  maxTokens: number
}

export const DEFAULT_COST_LIMITS: CostLimits = {
  maxSteps: 200,
  maxWallMs: 30 * 60 * 1000,
  maxCostUsd: 25,
  maxTokens: 2_000_000
}

export type CostBreachKind = 'steps' | 'time' | 'cost' | 'tokens'

export interface CostVerdict {
  allowed: boolean
  breach?: CostBreachKind
  reason: string
  spent: { steps: number; elapsedMs: number; costUsd: number; tokens: number }
  limits: CostLimits
}

const DEFAULT_MAX_EVENTS = 10000
const DEFAULT_MAX_DETAIL_CHARS = 2000
const TRUNCATION_MARKER = '...[truncated]'

const EVENT_KINDS: ReadonlySet<string> = new Set([
  'run',
  'step',
  'tool',
  'model',
  'approval',
  'note',
  'budget'
])
const EVENT_STATUSES: ReadonlySet<string> = new Set(['started', 'completed', 'failed', 'skipped'])
const COST_LIMIT_KEYS = ['maxSteps', 'maxWallMs', 'maxCostUsd', 'maxTokens'] as const

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Stable (key-sorted) JSON; circular references collapse to a marker. */
function stableJson(value: unknown): string {
  const seen = new Set<object>()
  const canonicalize = (input: unknown): unknown => {
    if (Array.isArray(input)) {
      if (seen.has(input)) return '[Circular]'
      seen.add(input)
      const out = input.map(canonicalize)
      seen.delete(input)
      return out
    }
    if (input !== null && typeof input === 'object') {
      if (input instanceof Date) return input.toISOString()
      if (seen.has(input)) return '[Circular]'
      seen.add(input)
      const out: Record<string, unknown> = {}
      for (const key of Object.keys(input).sort()) {
        out[key] = canonicalize((input as Record<string, unknown>)[key])
      }
      seen.delete(input)
      return out
    }
    if (typeof input === 'bigint') return `${input.toString()}n`
    return input
  }
  const text = JSON.stringify(canonicalize(value))
  return text ?? String(value)
}

function hashForRecord(record: Omit<FlightRecord, 'hash'>): string {
  return sha256Hex(record.prevHash + stableJson(record))
}

function assertFiniteNonNegative(label: string, field: string, value: unknown): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new FlightRecorderError(
      `${label}: ${field} must be a finite number >= 0, got ${String(value)}.`
    )
  }
}

function isFlightRecord(value: unknown): value is FlightRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Partial<FlightRecord>
  return (
    typeof record.seq === 'number' &&
    Number.isFinite(record.seq) &&
    typeof record.at === 'string' &&
    typeof record.kind === 'string' &&
    typeof record.name === 'string' &&
    typeof record.prevHash === 'string' &&
    typeof record.hash === 'string'
  )
}

/**
 * Re-walk a chain: seq position, prevHash link, and recomputed hash must
 * all check out for every event. Reports the seq of the first event that
 * fails instead of throwing, so tampered data can be inspected.
 */
function checkChain(
  records: readonly FlightRecord[]
): { ok: boolean; brokenAtSeq?: number; reason?: string } {
  let prevHash = ''
  for (let index = 0; index < records.length; index += 1) {
    const candidate: unknown = records[index]
    if (!isFlightRecord(candidate)) {
      const seq = (candidate as Partial<FlightRecord> | null)?.seq
      return {
        ok: false,
        brokenAtSeq: typeof seq === 'number' && Number.isFinite(seq) ? seq : index,
        reason: `malformed event at position ${index}`
      }
    }
    if (candidate.seq !== index) {
      return {
        ok: false,
        brokenAtSeq: candidate.seq,
        reason: `seq mismatch at position ${index}: expected ${index}, got ${candidate.seq}`
      }
    }
    if (candidate.prevHash !== prevHash) {
      return {
        ok: false,
        brokenAtSeq: candidate.seq,
        reason: `prevHash link broken at seq ${candidate.seq}`
      }
    }
    const { hash, ...withoutHash } = candidate
    if (hashForRecord(withoutHash) !== hash) {
      return {
        ok: false,
        brokenAtSeq: candidate.seq,
        reason: `hash mismatch at seq ${candidate.seq}`
      }
    }
    prevHash = candidate.hash
  }
  return { ok: true }
}

export class FlightRecorder {
  private readonly nowFn: () => Date
  private readonly maxEvents: number
  private readonly maxDetailChars: number
  private readonly records: FlightRecord[] = []

  constructor(opts?: { now?: () => Date; maxEvents?: number; maxDetailChars?: number }) {
    const maxEvents = opts?.maxEvents ?? DEFAULT_MAX_EVENTS
    if (!Number.isInteger(maxEvents) || maxEvents < 0) {
      throw new FlightRecorderError(
        `Flight Recorder: maxEvents must be a non-negative integer, got ${String(maxEvents)}.`
      )
    }
    const maxDetailChars = opts?.maxDetailChars ?? DEFAULT_MAX_DETAIL_CHARS
    if (!Number.isInteger(maxDetailChars) || maxDetailChars < 0) {
      throw new FlightRecorderError(
        `Flight Recorder: maxDetailChars must be a non-negative integer, got ${String(maxDetailChars)}.`
      )
    }
    if (opts?.now !== undefined && typeof opts.now !== 'function') {
      throw new FlightRecorderError('Flight Recorder: now must be a function returning a Date.')
    }
    this.nowFn = opts?.now ?? (() => new Date())
    this.maxEvents = maxEvents
    this.maxDetailChars = maxDetailChars
  }

  private nowIso(): string {
    const value = this.nowFn()
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new FlightRecorderError('Flight Recorder: now() must return a valid Date.')
    }
    return value.toISOString()
  }

  /**
   * Validate, bound, seal, and append one event. Throws
   * FlightRecorderError on an empty name, an unknown kind/status,
   * negative or non-finite cost/tokens, or when the recorder already
   * holds maxEvents events — the trail is never silently dropped. The
   * returned record is a copy; mutating it cannot alter the sealed chain.
   */
  record(input: FlightEventInput): FlightRecord {
    if (!input || typeof input !== 'object') {
      throw new FlightRecorderError('Flight Recorder: an event input object is required.')
    }
    if (typeof input.kind !== 'string' || !EVENT_KINDS.has(input.kind)) {
      throw new FlightRecorderError(
        `Flight Recorder: event kind must be one of ${[...EVENT_KINDS].join(', ')}, got ${String(input.kind)}.`
      )
    }
    if (typeof input.name !== 'string' || input.name.trim().length === 0) {
      throw new FlightRecorderError('Flight Recorder: event name must be a non-empty string.')
    }
    if (input.status !== undefined && !EVENT_STATUSES.has(input.status)) {
      throw new FlightRecorderError(
        `Flight Recorder: event status must be one of ${[...EVENT_STATUSES].join(', ')}, got ${String(input.status)}.`
      )
    }
    if (input.taskId !== undefined && typeof input.taskId !== 'string') {
      throw new FlightRecorderError('Flight Recorder: taskId must be a string.')
    }
    if (input.runId !== undefined && typeof input.runId !== 'string') {
      throw new FlightRecorderError('Flight Recorder: runId must be a string.')
    }
    if (input.agentId !== undefined && typeof input.agentId !== 'string') {
      throw new FlightRecorderError('Flight Recorder: agentId must be a string.')
    }
    if (input.actionId !== undefined && typeof input.actionId !== 'string') {
      throw new FlightRecorderError('Flight Recorder: actionId must be a string.')
    }
    if (input.detail !== undefined && typeof input.detail !== 'string') {
      throw new FlightRecorderError('Flight Recorder: detail must be a string.')
    }
    if (input.costUsd !== undefined) assertFiniteNonNegative('Flight Recorder', 'costUsd', input.costUsd)
    if (input.tokens !== undefined) assertFiniteNonNegative('Flight Recorder', 'tokens', input.tokens)
    if (this.records.length >= this.maxEvents) {
      throw new FlightRecorderError(
        `Flight Recorder: maxEvents (${this.maxEvents}) reached — refusing to drop the trail.`
      )
    }

    // Truncate on code-point boundaries: slicing UTF-16 units can split a
    // surrogate pair and seal a lone surrogate into the record.
    const storedDetail =
      input.detail === undefined
        ? undefined
        : [...input.detail].length > this.maxDetailChars
          ? [...input.detail].slice(0, this.maxDetailChars).join('') + TRUNCATION_MARKER
          : input.detail

    const last = this.records[this.records.length - 1]
    const base: Omit<FlightRecord, 'hash'> = {
      seq: this.records.length,
      at: this.nowIso(),
      prevHash: last?.hash ?? '',
      kind: input.kind,
      name: input.name,
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.actionId !== undefined ? { actionId: input.actionId } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(storedDetail !== undefined ? { detail: storedDetail } : {}),
      ...(input.costUsd !== undefined ? { costUsd: input.costUsd } : {}),
      ...(input.tokens !== undefined ? { tokens: input.tokens } : {})
    }
    const sealed: FlightRecord = { ...base, hash: hashForRecord(base) }
    this.records.push(sealed)
    return { ...sealed }
  }

  /** Every sealed event, in order. Copies — mutating them is harmless. */
  events(): FlightRecord[] {
    return this.records.map((record) => ({ ...record }))
  }

  /** Events for one task (or all events when taskId is omitted), in order. */
  timeline(taskId?: string): FlightRecord[] {
    const all = this.events()
    return taskId === undefined ? all : all.filter((record) => record.taskId === taskId)
  }

  /** Recompute the chain; reports the first divergent seq instead of throwing. */
  verify(): { ok: boolean; brokenAtSeq?: number; reason?: string } {
    return checkChain(this.records)
  }

  /**
   * Export the sealed trail as an auditor bundle. `verified` reflects the
   * chain state at export time; `tipHash` is the last event hash, or ''
   * for an empty recorder.
   */
  exportBundle(): FlightBundle {
    const events = this.events()
    const last = events[events.length - 1]
    return {
      format: FLIGHT_RECORDER_FORMAT,
      version: 1,
      exportedAt: this.nowIso(),
      eventCount: events.length,
      tipHash: last?.hash ?? '',
      verified: this.verify().ok,
      events
    }
  }

  /**
   * Deterministic ordered read of the trail. Returns all events even when
   * the chain is broken, with `verified: false` and `brokenAtSeq` marking
   * where it diverged (see the header for why nothing is truncated here).
   */
  replay(): { events: FlightRecord[]; verified: boolean; brokenAtSeq?: number } {
    const verdict = this.verify()
    if (verdict.ok) return { events: this.events(), verified: true }
    return {
      events: this.events(),
      verified: false,
      ...(verdict.brokenAtSeq !== undefined ? { brokenAtSeq: verdict.brokenAtSeq } : {})
    }
  }

  /**
   * The offline auditor door: verify an exported bundle with no recorder
   * involved — format and version, eventCount against the events present,
   * the full hash chain recomputed from genesis, and tipHash against the
   * last event. Never throws on malformed bundles; it reports a reason.
   */
  static verifyBundle(bundle: FlightBundle): { ok: boolean; reason?: string } {
    if (!bundle || typeof bundle !== 'object') {
      return { ok: false, reason: 'bundle is missing or not an object' }
    }
    if (bundle.format !== FLIGHT_RECORDER_FORMAT) {
      return {
        ok: false,
        reason: `unexpected bundle format "${String(bundle.format)}" (expected "${FLIGHT_RECORDER_FORMAT}")`
      }
    }
    if (bundle.version !== 1) {
      return { ok: false, reason: `unsupported bundle version ${String(bundle.version)} (expected 1)` }
    }
    if (!Array.isArray(bundle.events)) {
      return { ok: false, reason: 'bundle events are missing or not an array' }
    }
    if (bundle.eventCount !== bundle.events.length) {
      return {
        ok: false,
        reason: `eventCount mismatch: bundle claims ${String(bundle.eventCount)}, events contain ${bundle.events.length}`
      }
    }
    const chain = checkChain(bundle.events)
    if (!chain.ok) {
      return { ok: false, reason: chain.reason ?? 'hash chain broken' }
    }
    const last = bundle.events[bundle.events.length - 1]
    const tipHash = last?.hash ?? ''
    if (bundle.tipHash !== tipHash) {
      return {
        ok: false,
        reason: `tipHash mismatch: bundle claims ${String(bundle.tipHash)}, last event hashes to ${tipHash}`
      }
    }
    return { ok: true }
  }
}

export class CostGuard {
  private readonly limits: CostLimits
  private spent: CostVerdict['spent'] = { steps: 0, elapsedMs: 0, costUsd: 0, tokens: 0 }
  private breached: CostBreachKind | null = null
  private breachReason = ''

  constructor(limits?: Partial<CostLimits>) {
    const merged: CostLimits = { ...DEFAULT_COST_LIMITS }
    if (limits !== undefined) {
      if (!limits || typeof limits !== 'object') {
        throw new FlightRecorderError('Cost Guard: limits must be an object when provided.')
      }
      for (const key of COST_LIMIT_KEYS) {
        const value = limits[key]
        if (value !== undefined) merged[key] = value
      }
    }
    for (const key of COST_LIMIT_KEYS) {
      const value = merged[key]
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new FlightRecorderError(
          `Cost Guard: ${key} must be positive and finite, got ${String(value)}.`
        )
      }
    }
    this.limits = merged
  }

  private verdict(breach: CostBreachKind | null, reason: string): CostVerdict {
    return {
      allowed: breach === null,
      ...(breach !== null ? { breach } : {}),
      reason,
      spent: { ...this.spent },
      limits: { ...this.limits }
    }
  }

  private allowedReason(): string {
    return (
      `within limits: steps ${this.spent.steps}/${this.limits.maxSteps}, ` +
      `elapsedMs ${this.spent.elapsedMs}/${this.limits.maxWallMs}, ` +
      `costUsd ${this.spent.costUsd}/${this.limits.maxCostUsd}, ` +
      `tokens ${this.spent.tokens}/${this.limits.maxTokens}`
    )
  }

  private stickyVerdict(): CostVerdict {
    return this.verdict(this.breached, `sticky breach: ${this.breachReason}`)
  }

  /** First cumulative total past its limit, checked steps → time → cost → tokens. */
  private detectBreach(): { kind: CostBreachKind; reason: string } | null {
    if (this.spent.steps > this.limits.maxSteps) {
      return {
        kind: 'steps',
        reason: `steps limit breached: steps ${this.spent.steps} exceeds maxSteps ${this.limits.maxSteps}`
      }
    }
    if (this.spent.elapsedMs > this.limits.maxWallMs) {
      return {
        kind: 'time',
        reason: `time limit breached: elapsedMs ${this.spent.elapsedMs} exceeds maxWallMs ${this.limits.maxWallMs}`
      }
    }
    if (this.spent.costUsd > this.limits.maxCostUsd) {
      return {
        kind: 'cost',
        reason: `cost limit breached: costUsd ${this.spent.costUsd} exceeds maxCostUsd ${this.limits.maxCostUsd}`
      }
    }
    if (this.spent.tokens > this.limits.maxTokens) {
      return {
        kind: 'tokens',
        reason: `tokens limit breached: tokens ${this.spent.tokens} exceeds maxTokens ${this.limits.maxTokens}`
      }
    }
    return null
  }

  /**
   * Accumulate one step's spend/time and judge it. Steps increment by one
   * per call. A cumulative total exactly at its limit is still allowed;
   * exceeding any limit breaches. Once breached, the first breach kind
   * sticks — every later verdict stays denied with that kind until
   * `reset()` — while spend keeps accumulating so the final totals are
   * honest. Negative or non-finite inputs throw before anything mutates.
   */
  observe(input: { costUsd?: number; tokens?: number; elapsedMs?: number }): CostVerdict {
    if (!input || typeof input !== 'object') {
      throw new FlightRecorderError('Cost Guard: an observe input object is required.')
    }
    if (input.costUsd !== undefined) assertFiniteNonNegative('Cost Guard', 'costUsd', input.costUsd)
    if (input.tokens !== undefined) assertFiniteNonNegative('Cost Guard', 'tokens', input.tokens)
    if (input.elapsedMs !== undefined) {
      assertFiniteNonNegative('Cost Guard', 'elapsedMs', input.elapsedMs)
    }

    this.spent.steps += 1
    this.spent.costUsd += input.costUsd ?? 0
    this.spent.tokens += input.tokens ?? 0
    this.spent.elapsedMs += input.elapsedMs ?? 0

    if (this.breached !== null) return this.stickyVerdict()
    const detected = this.detectBreach()
    if (detected !== null) {
      this.breached = detected.kind
      this.breachReason = detected.reason
      return this.verdict(detected.kind, detected.reason)
    }
    return this.verdict(null, this.allowedReason())
  }

  /**
   * Pure pre-step gate: judges the *next* step (1-based `stepCount`)
   * against maxSteps without accumulating anything, and a steps verdict
   * here never sticks — the step has not run. An already-sticky breach
   * from `observe()` still denies every later verdict, per the sticky rule.
   */
  checkStep(stepCount: number): CostVerdict {
    assertFiniteNonNegative('Cost Guard', 'stepCount', stepCount)
    if (this.breached !== null) return this.stickyVerdict()
    if (stepCount > this.limits.maxSteps) {
      return this.verdict(
        'steps',
        `steps limit breached: next step ${stepCount} exceeds maxSteps ${this.limits.maxSteps}`
      )
    }
    return this.verdict(
      null,
      `within limits: next step ${stepCount}/${this.limits.maxSteps} (${this.allowedReason()})`
    )
  }

  /**
   * Preview cost/token spend against the remaining budget: true when the
   * accumulated total plus the previewed amount would *exceed* a limit
   * (landing exactly on the limit does not exceed). Pure arithmetic on
   * the cost/token ceilings — no mutation, and no steps/time judgement.
   */
  wouldExceed(input: { costUsd?: number; tokens?: number }): boolean {
    if (!input || typeof input !== 'object') {
      throw new FlightRecorderError('Cost Guard: a wouldExceed input object is required.')
    }
    if (input.costUsd !== undefined) assertFiniteNonNegative('Cost Guard', 'costUsd', input.costUsd)
    if (input.tokens !== undefined) assertFiniteNonNegative('Cost Guard', 'tokens', input.tokens)
    const costUsd = this.spent.costUsd + (input.costUsd ?? 0)
    const tokens = this.spent.tokens + (input.tokens ?? 0)
    return costUsd > this.limits.maxCostUsd || tokens > this.limits.maxTokens
  }

  /** Current accumulators, limits, and sticky breach kind (copies). */
  snapshot(): {
    spent: { steps: number; elapsedMs: number; costUsd: number; tokens: number }
    limits: CostLimits
    breached: CostBreachKind | null
  } {
    return {
      spent: { ...this.spent },
      limits: { ...this.limits },
      breached: this.breached
    }
  }

  /** Clear accumulators and any sticky breach (a new task starts clean). */
  reset(): void {
    this.spent = { steps: 0, elapsedMs: 0, costUsd: 0, tokens: 0 }
    this.breached = null
    this.breachReason = ''
  }
}
