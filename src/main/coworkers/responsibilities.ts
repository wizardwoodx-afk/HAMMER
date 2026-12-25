/**
 * SelfImpulse — the responsibility ledger (coworkEngine).
 *
 * A **responsibility** is a standing commitment a coworker is hired to carry:
 * an area of work, one sentence stating what "good" means, a metric kind and
 * target, and a lifecycle:
 *
 * ```text
 * propose ──▶ proposed ──┬─ activate ──▶ active ──┬─ letGo ──▶ let_go   (terminal)
 *                        └─ letGo ─────▶ dismissed (terminal)
 * ```
 *
 * - `proposed` — drafted, not yet part of the coworker's commitments.
 * - `active` — the coworker carries it; measurements land against it.
 * - `let_go` — an active responsibility that was consciously dropped.
 * - `dismissed` — a proposal that was never taken up.
 *
 * Releasing (`letGo`) therefore means two different terminal states
 * depending on where the responsibility was in its life: an active one is
 * *let go*, a merely proposed one is *dismissed*. Re-activating or re-proposing
 * means creating a new responsibility — history is never rewritten.
 *
 * ## Metric kinds and health
 *
 * `health(coworkerId)` evaluates every **active** responsibility:
 *
 * | kind | target means | on track when |
 * |------|--------------|----------------|
 * | `volume` | at least N | `current ≥ target` |
 * | `percentage` | at least P% | `current ≥ target` |
 * | `yes_no` | binary outcome (1 = yes) | `current = target` |
 * | `range` | at most N (a ceiling) | `current ≤ target` |
 *
 * `gapToTarget` is always `target − current` (signed, negative = ahead of
 * target); an unmeasured responsibility (`metricCurrent === null`) is not on
 * track and its gap is the full target.
 *
 * ## Persistence
 *
 * Event-sourced like the rest of the engine: every mutation appends an event
 * to the `responsibilities` stream of the injected `EventStore`, then mirrors
 * the durable record map in the injected atomic JSON state file (shape
 * `{ areas: Record<coworkerId, Responsibility[]> }` — one bucket per
 * coworker, insertion-ordered, cloned on read). The ledger keys by coworker
 * id but does not know the registry: coworker existence is the composition
 * root's coordination concern.
 *
 * ## Ids
 *
 * `Responsibility.id` is a plain string in the shared record shape, and the
 * shared id-prefix vocabulary has no responsibility prefix. Ids are minted
 * locally in the exact `newId` format (`resp_` + 10 base-31 timestamp chars +
 * 14 random chars) so they remain sortable by creation time and
 * collision-resistant without squatting another entity's prefix.
 */

import {
  SelfImpulseError,
  isId,
  zIsoDate,
  type CoworkerId
} from '@shared/contracts'
import { z } from 'zod'
import type { AtomicJsonFile, EventStore } from './ports'

/** Event stream the ledger appends its audit trail to. */
const RESPONSIBILITIES_STREAM = 'responsibilities'

/** Longest allowed area label. */
const MAX_AREA_CHARS = 64
/** Longest allowed responsibility sentence. */
const MAX_SENTENCE_CHARS = 500
/** Maximum responsibilities one coworker may carry at once (active + proposed). */
const MAX_PER_COWORKER = 64

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const RESP_ID_RANDOM_LEN = 14

/**
 * Mint a responsibility id in the `newId` format with a `resp_` prefix:
 * 10 chars of base-31 milliseconds + 14 chars of cryptographic randomness.
 */
function newResponsibilityId(now: number): string {
  let ts = ''
  let t = now
  for (let i = 0; i < 10; i++) {
    ts = ALPHABET[t % 31] + ts
    t = Math.floor(t / 31)
  }
  const bytes = new Uint8Array(RESP_ID_RANDOM_LEN)
  globalThis.crypto.getRandomValues(bytes)
  let rnd = ''
  for (let i = 0; i < RESP_ID_RANDOM_LEN; i++) {
    rnd += ALPHABET[bytes[i] % 31]
  }
  return `resp_${ts}${rnd}`
}

// ---------------------------------------------------------------------------
// Record shape + persisted state schema
// ---------------------------------------------------------------------------

/** How a responsibility's target is interpreted and evaluated. */
export type ResponsibilityMetricKind = 'volume' | 'percentage' | 'yes_no' | 'range'

/** The responsibility lifecycle. */
export type ResponsibilityStatus = 'proposed' | 'active' | 'let_go' | 'dismissed'

/** One standing commitment carried (or once carried) by a coworker. */
export interface Responsibility {
  /** `resp_…` identifier, unique within the ledger. */
  id: string
  /** Short area label, e.g. "support", "release-notes", "data-quality". */
  area: string
  /** One sentence stating what carrying this responsibility means. */
  sentence: string
  metricKind: ResponsibilityMetricKind
  /** Target value; interpretation depends on `metricKind` (see above). */
  metricTarget: number
  /** Latest measurement, or null before the first one lands. */
  metricCurrent: number | null
  status: ResponsibilityStatus
  updatedAt: string
}

/** The input to `propose`: everything except id, status and updatedAt. */
export type ResponsibilityInput = Omit<Responsibility, 'id' | 'status' | 'updatedAt'>

/** Persisted state shape: one bucket of responsibilities per coworker id. */
export interface ResponsibilitiesFileState {
  areas: Record<string, Responsibility[]>
}

const zResponsibilityMetricKind = z.enum(['volume', 'percentage', 'yes_no', 'range'])
const zResponsibilityStatus = z.enum(['proposed', 'active', 'let_go', 'dismissed'])

/** Runtime contract for one responsibility record. */
export const zResponsibility = z.object({
  id: z.string().regex(/^resp_[0-9a-z]{10,32}$/),
  area: z.string().min(1).max(MAX_AREA_CHARS),
  sentence: z.string().min(1).max(MAX_SENTENCE_CHARS),
  metricKind: zResponsibilityMetricKind,
  metricTarget: z.number().finite().nonnegative(),
  metricCurrent: z.number().finite().nonnegative().nullable(),
  status: zResponsibilityStatus,
  updatedAt: zIsoDate
})

/** Runtime contract for the whole ledger state file. */
export const zResponsibilitiesFileState = z.object({
  areas: z.record(z.string(), z.array(zResponsibility))
})

/** Parse and validate the persisted ledger state (for the storage boundary). */
export function validateResponsibilitiesFileState(raw: unknown): ResponsibilitiesFileState {
  const parsed = zResponsibilitiesFileState.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'responsibility ledger state failed validation', {
      details: { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/** The real empty state: no coworker carries any responsibility yet. */
export function emptyResponsibilitiesFileState(): ResponsibilitiesFileState {
  return { areas: {} }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function assertCoworkerId(coworkerId: string): CoworkerId {
  if (!isId(coworkerId, 'cwk')) {
    throw new SelfImpulseError('INVALID_INPUT', 'coworkerId must be a cwk_-prefixed id', {
      details: { coworkerId: String(coworkerId) }
    })
  }
  return coworkerId as CoworkerId
}

function normalizeArea(input: string): string {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'area must be a string')
  }
  const normalized = input.trim()
  if (normalized.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'area must not be empty')
  }
  if (normalized.length > MAX_AREA_CHARS) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `area exceeds ${MAX_AREA_CHARS} characters (is ${normalized.length})`
    )
  }
  return normalized
}

function normalizeSentence(input: string): string {
  if (typeof input !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'sentence must be a string')
  }
  const normalized = input.trim()
  if (normalized.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'sentence must not be empty')
  }
  if (normalized.length > MAX_SENTENCE_CHARS) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `sentence exceeds ${MAX_SENTENCE_CHARS} characters (is ${normalized.length})`
    )
  }
  return normalized
}

function assertMetricKind(kind: string): ResponsibilityMetricKind {
  const parsed = zResponsibilityMetricKind.safeParse(kind)
  if (!parsed.success) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `metricKind must be volume|percentage|yes_no|range (got "${String(kind)}")`
    )
  }
  return parsed.data
}

/**
 * Validate a metric value against its kind: `percentage` targets live in
 * 0..100, `yes_no` is strictly 0 or 1, `volume`/`range` allow any
 * non-negative finite number.
 */
function assertMetricValue(
  kind: ResponsibilityMetricKind,
  value: number,
  label: string
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a finite number`)
  }
  if (value < 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must not be negative`, {
      details: { [label]: value }
    })
  }
  if (kind === 'percentage' && value > 100) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} for a percentage metric must be within 0..100`, {
      details: { [label]: value }
    })
  }
  if (kind === 'yes_no' && value !== 0 && value !== 1) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} for a yes_no metric must be 0 or 1`, {
      details: { [label]: value }
    })
  }
  return value
}

/** One health row as returned by `health()`. */
export interface ResponsibilityHealth {
  responsibilityId: string
  area: string
  onTrack: boolean
  gapToTarget: number
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

/**
 * Owns the responsibility lifecycle for every coworker. Construct with the
 * engine's `EventStore` and an `AtomicJsonFile<ResponsibilitiesFileState>`
 * (see `validateResponsibilitiesFileState` / `emptyResponsibilitiesFileState`
 * for the storage boundary hooks).
 *
 * Async methods await the initial state load; `health` is synchronous over
 * the loaded mirror — await `ready()` first in fresh processes.
 */
export class ResponsibilityLedger {
  readonly #store: EventStore
  readonly #state: AtomicJsonFile<ResponsibilitiesFileState>
  readonly #now: () => number
  readonly #loaded: Promise<void>
  /** coworkerId -> responsibilities, insertion-ordered; frozen records. */
  readonly #mirror = new Map<string, Responsibility[]>()
  /** Serializes mutations so event-append + state-mirror pairs never interleave. */
  #tail: Promise<unknown> = Promise.resolve()

  constructor(opts: {
    store: EventStore
    state: AtomicJsonFile<ResponsibilitiesFileState>
    now?: () => number
  }) {
    if (!opts || !opts.store || !opts.state) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'ResponsibilityLedger requires an event store and a state file'
      )
    }
    this.#store = opts.store
    this.#state = opts.state
    this.#now = opts.now ?? Date.now
    this.#loaded = this.#load()
    this.#loaded.catch(() => undefined)
  }

  /** Resolves once the persisted state has been loaded into the mirror. */
  ready(): Promise<void> {
    return this.#loaded
  }

  /**
   * Draft a new responsibility for a coworker. It starts `proposed` — it
   * becomes a commitment only when activated. `metricCurrent` may be given
   * (an opening measurement) or null.
   */
  async propose(
    coworkerId: CoworkerId,
    input: ResponsibilityInput
  ): Promise<Responsibility> {
    const id = assertCoworkerId(coworkerId)
    await this.#loaded
    if (!input || typeof input !== 'object') {
      throw new SelfImpulseError('INVALID_INPUT', 'responsibility input must be an object')
    }
    const area = normalizeArea(input.area)
    const sentence = normalizeSentence(input.sentence)
    const metricKind = assertMetricKind(input.metricKind)
    const metricTarget = assertMetricValue(metricKind, input.metricTarget, 'metricTarget')
    const metricCurrent =
      input.metricCurrent === null
        ? null
        : assertMetricValue(metricKind, input.metricCurrent, 'metricCurrent')

    return this.#enqueue(async () => {
      const bucket = this.#mirror.get(id) ?? []
      if (bucket.length >= MAX_PER_COWORKER) {
        throw new SelfImpulseError(
          'CONFLICT',
          `coworker already carries the maximum of ${MAX_PER_COWORKER} responsibilities`
        )
      }
      const record: Responsibility = {
        id: newResponsibilityId(this.#now()),
        area,
        sentence,
        metricKind,
        metricTarget,
        metricCurrent,
        status: 'proposed',
        updatedAt: new Date(this.#now()).toISOString()
      }
      await this.#store.append(RESPONSIBILITIES_STREAM, 'responsibility_proposed', {
        coworkerId: id,
        responsibilityId: record.id,
        area: record.area,
        metricKind: record.metricKind,
        metricTarget: record.metricTarget
      })
      await this.#writeBucket(id, [...bucket, record])
      return this.#clone(record)
    })
  }

  /** Promote a `proposed` responsibility to `active`. */
  async activate(coworkerId: CoworkerId, responsibilityId: string): Promise<Responsibility> {
    const id = assertCoworkerId(coworkerId)
    await this.#loaded
    return this.#enqueue(async () => {
      const record = this.#requireInBucket(id, responsibilityId)
      if (record.status !== 'proposed') {
        throw new SelfImpulseError(
          'CONFLICT',
          `only a proposed responsibility can be activated (this one is ${record.status})`,
          { details: { responsibilityId, from: record.status } }
        )
      }
      const updated: Responsibility = {
        ...record,
        status: 'active',
        updatedAt: new Date(this.#now()).toISOString()
      }
      await this.#store.append(RESPONSIBILITIES_STREAM, 'responsibility_activated', {
        coworkerId: id,
        responsibilityId
      })
      await this.#replaceInBucket(id, updated)
      return this.#clone(updated)
    })
  }

  /** Land a measurement against an `active` responsibility. */
  async record(
    coworkerId: CoworkerId,
    responsibilityId: string,
    metricCurrent: number
  ): Promise<Responsibility> {
    const id = assertCoworkerId(coworkerId)
    await this.#loaded
    return this.#enqueue(async () => {
      const record = this.#requireInBucket(id, responsibilityId)
      if (record.status !== 'active') {
        throw new SelfImpulseError(
          'CONFLICT',
          `measurements land on active responsibilities only (this one is ${record.status})`,
          { details: { responsibilityId, status: record.status } }
        )
      }
      const value = assertMetricValue(record.metricKind, metricCurrent, 'metricCurrent')
      const updated: Responsibility = {
        ...record,
        metricCurrent: value,
        updatedAt: new Date(this.#now()).toISOString()
      }
      await this.#store.append(RESPONSIBILITIES_STREAM, 'responsibility_recorded', {
        coworkerId: id,
        responsibilityId,
        metricCurrent: value
      })
      await this.#replaceInBucket(id, updated)
      return this.#clone(updated)
    })
  }

  /**
   * Release a responsibility: an `active` one is *let go*, a merely
   * `proposed` one is *dismissed*. Both terminal states are final — releasing
   * a released responsibility throws `CONFLICT`.
   */
  async letGo(coworkerId: CoworkerId, responsibilityId: string): Promise<Responsibility> {
    const id = assertCoworkerId(coworkerId)
    await this.#loaded
    return this.#enqueue(async () => {
      const record = this.#requireInBucket(id, responsibilityId)
      if (record.status !== 'active' && record.status !== 'proposed') {
        throw new SelfImpulseError(
          'CONFLICT',
          `a ${record.status} responsibility is already released`,
          { details: { responsibilityId, status: record.status } }
        )
      }
      const toStatus: ResponsibilityStatus = record.status === 'active' ? 'let_go' : 'dismissed'
      const updated: Responsibility = {
        ...record,
        status: toStatus,
        updatedAt: new Date(this.#now()).toISOString()
      }
      await this.#store.append(RESPONSIBILITIES_STREAM, 'responsibility_released', {
        coworkerId: id,
        responsibilityId,
        fromStatus: record.status,
        toStatus
      })
      await this.#replaceInBucket(id, updated)
      return this.#clone(updated)
    })
  }

  /**
   * All responsibilities a coworker has ever carried, insertion-ordered,
   * every lifecycle status included. Unknown coworkers get a real empty
   * list.
   */
  async list(coworkerId: CoworkerId): Promise<Responsibility[]> {
    const id = assertCoworkerId(coworkerId)
    await this.#loaded
    return this.#mirror.get(id)?.map((r) => this.#clone(r)) ?? []
  }

  /**
   * Health snapshot over the coworker's **active** responsibilities (see the
   * metric table in the module doc). Synchronous over the loaded mirror —
   * await `ready()` before the first call in a fresh process.
   */
  health(coworkerId: CoworkerId): ResponsibilityHealth[] {
    const id = assertCoworkerId(coworkerId)
    const bucket = this.#mirror.get(id) ?? []
    const out: ResponsibilityHealth[] = []
    for (const record of bucket) {
      if (record.status !== 'active') continue
      const current = record.metricCurrent
      const onTrack =
        current === null
          ? false
          : record.metricKind === 'range'
            ? current <= record.metricTarget
            : record.metricKind === 'yes_no'
              ? current === record.metricTarget
              : current >= record.metricTarget
      out.push({
        responsibilityId: record.id,
        area: record.area,
        onTrack,
        gapToTarget: current === null ? record.metricTarget : record.metricTarget - current
      })
    }
    return out
  }

  // -------------------------------------------------------------------------
  // internals
  // -------------------------------------------------------------------------

  async #load(): Promise<void> {
    const state = await this.#state.read()
    this.#mirror.clear()
    for (const [coworkerId, bucket] of Object.entries(state.areas)) {
      this.#mirror.set(coworkerId, bucket.map((r) => Object.freeze({ ...r })))
    }
  }

  #requireInBucket(coworkerId: string, responsibilityId: string): Responsibility {
    const bucket = this.#mirror.get(coworkerId)
    const record = bucket?.find((r) => r.id === responsibilityId)
    if (!record) {
      throw new SelfImpulseError(
        'NOT_FOUND',
        `no responsibility ${String(responsibilityId)} for coworker ${coworkerId}`,
        { details: { coworkerId, responsibilityId: String(responsibilityId) } }
      )
    }
    return record
  }

  #replaceInBucket(coworkerId: string, updated: Responsibility): Promise<void> {
    const bucket = this.#mirror.get(coworkerId) ?? []
    const next = bucket.map((r) => (r.id === updated.id ? Object.freeze({ ...updated }) : r))
    return this.#writeBucket(coworkerId, next)
  }

  /** Mirror the new bucket into the durable state file and the in-memory map. */
  async #writeBucket(coworkerId: string, bucket: Responsibility[]): Promise<void> {
    const next = await this.#state.mutate((current) => ({
      areas: { ...current.areas, [coworkerId]: bucket }
    }))
    this.#mirror.set(coworkerId, next.areas[coworkerId].map((r) => Object.freeze({ ...r })))
  }

  #clone(record: Responsibility): Responsibility {
    return structuredClone(record)
  }

  #enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(fn)
    this.#tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}
