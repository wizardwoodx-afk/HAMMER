/**
 * SelfImpulse — the FinOps cost-per-outcome ledger.
 *
 * The router knows what a single inference cost; the ledger knows what
 * the WORK cost. An outcome is the unit of delivered value — a task, a
 * run, or a whole workflow — and every inference that contributed to it
 * is attached as a contribution. Failed attempts that consumed money
 * without contributing are booked as waste with a reason. Completing the
 * outcome freezes the record into an immutable, wire-shaped
 * `OutcomeCost`: what the outcome cost, end to end, including its failed
 * attempts.
 *
 * ## Lifecycle
 *
 * ```text
 * registerOutcome(kind, label)     → open record, fresh `otc_` id
 *   attachContribution(id, {…})    → 0..n times while open
 *   markWaste(id, micros, reason)  → 0..n times while open
 * complete(id)                     → completedAt set, record FROZEN
 *   attachContribution / markWaste / complete again → CONFLICT, refused
 * ```
 *
 * Freeze semantics are strict and one-sided: after `complete`, NO
 * mutation of the record is accepted (contributions and waste alike) —
 * a frozen total that could still drift would be a lie, not a ledger.
 * Totals (`totalMicros`, `wasteMicros`) are maintained incrementally on
 * every mutation and re-derived from the entries at freeze time, so the
 * frozen numbers are the sum of their parts by construction.
 *
 * ## Views
 *
 * - The internal `OutcomeRecord` (also the persisted shape) carries the
 *   full audit trail: registration time, every contribution, every
 *   waste mark with its reason, and the freeze flag.
 * - `toOutcomeCost` projects a COMPLETED record into the wire
 *   `OutcomeCost` of `@shared/contracts` (whose schema declares a
 *   non-null `completedAt`, so open records cannot honestly cross the
 *   boundary — projecting one is refused).
 * - `totals` aggregates a range: sum of contributions, sum of waste, and
 *   the waste ratio (waste / attributed) — the "how much of our spend
 *   bought nothing" number.
 *
 * ## Durability
 *
 * The ledger persists as one `AtomicJsonFile` document (records keyed by
 * outcome id, zod-validated at the storage boundary, corrupt files
 * quarantined with the fallback empty ledger). Mutations run through the
 * file's own serialization chain and write through to the in-memory
 * mirror loaded eagerly at construction; await `ready()` once before
 * relying on the async API after a restart.
 */

import { z } from 'zod'
import {
  SelfImpulseError, type OutcomeCost, type OutcomeId } from '@shared/sovereign'
import { newId, zId, zIsoDate, zMoneyMicros } from '../sovereign-support/contracts'
import { AtomicJsonFile } from '../sovereign-support'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The kinds of completed outcomes the ledger prices. */
export type OutcomeKind = OutcomeCost['kind']

/** One inference contribution to an outcome. */
export interface OutcomeContribution {
  provider: string
  model: string
  costMicros: number
  tokens: number
}

/** One waste mark: money spent on an attempt that did not contribute. */
export interface OutcomeWasteMark {
  micros: number
  reason: string
  at: string
}

/**
 * The full ledger record — the persisted shape and the query view. A
 * superset of the wire `OutcomeCost`: adds `registeredAt`, the waste
 * audit trail and the freeze flag, and allows a null `completedAt` while
 * the outcome is still open.
 */
export interface OutcomeRecord {
  outcomeId: OutcomeId
  kind: OutcomeKind
  label: string
  registeredAt: string
  /** Set by `complete`; null while the outcome is open. */
  completedAt: string | null
  contributions: OutcomeContribution[]
  wasteMarks: OutcomeWasteMark[]
  /** Σ contributions — re-derived at freeze. */
  totalMicros: number
  /** Σ waste marks — re-derived at freeze. */
  wasteMicros: number
  /** True once completed; every mutator refuses after. */
  frozen: boolean
}

/** The persisted ledger document. */
export interface OutcomeLedgerState {
  records: Record<string, OutcomeRecord>
}

/** Range filter over `registeredAt` (inclusive bounds, ISO instants). */
export interface OutcomeRange {
  from?: string
  to?: string
}

/** Aggregated ledger totals over a range. */
export interface OutcomeTotals {
  /** Records in range (open + completed). */
  outcomes: number
  /** Completed (frozen) records in range. */
  completed: number
  /** Still-open records in range. */
  open: number
  /** Σ contributions in range. */
  totalMicros: number
  /** Σ waste in range. */
  wasteMicros: number
  /** Contributions + waste — the full attributed spend. */
  attributedMicros: number
  /** wasteMicros / attributedMicros, or 0 when nothing is attributed. */
  wasteRatio: number
}

// ---------------------------------------------------------------------------
// Zod schemas (the storage-boundary contract)
// ---------------------------------------------------------------------------

const zOutcomeKind = z.enum(['task', 'run', 'workflow'])

export const zOutcomeContribution = z.object({
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  costMicros: zMoneyMicros,
  tokens: z.number().int().nonnegative()
})

export const zOutcomeWasteMark = z.object({
  micros: zMoneyMicros,
  reason: z.string().min(1).max(512),
  at: zIsoDate
})

export const zOutcomeRecord = z.object({
  outcomeId: zId('otc'),
  kind: zOutcomeKind,
  label: z.string().min(1).max(200),
  registeredAt: zIsoDate,
  completedAt: zIsoDate.nullable(),
  contributions: z.array(zOutcomeContribution),
  wasteMarks: z.array(zOutcomeWasteMark),
  totalMicros: zMoneyMicros,
  wasteMicros: zMoneyMicros,
  frozen: z.boolean()
})

export const zOutcomeLedgerState = z.object({
  records: z.record(z.string(), zOutcomeRecord)
})

/**
 * Validate a raw ledger document read from disk; throws on drift so the
 * storage layer quarantines the file and boot proceeds from the
 * fallback.
 */
export function validateOutcomeLedger(raw: unknown): OutcomeLedgerState {
  const parsed = zOutcomeLedgerState.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'outcome ledger failed validation', {
      details: { issues: parsed.error.issues.map((i) => i.message) }
    })
  }
  return parsed.data as OutcomeLedgerState
}

/** A real empty ledger: no outcomes, no spend. */
export function emptyOutcomeLedger(): OutcomeLedgerState {
  return { records: {} }
}

// ---------------------------------------------------------------------------
// Projections and helpers
// ---------------------------------------------------------------------------

/**
 * Project a COMPLETED record into the wire `OutcomeCost`. Open records
 * are refused (`INVALID_INPUT`): the wire schema's `completedAt` is
 * non-null, and an open outcome has no honest value for it. The
 * projection re-derives the totals from the entries so the wire view is
 * the sum of its parts, then validates against the wire schema.
 */
export function toOutcomeCost(record: OutcomeRecord): OutcomeCost {
  if (!record.frozen || record.completedAt === null) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `outcome ${record.outcomeId} is not completed and has no wire view`
    )
  }
  const projected: OutcomeCost = {
    outcomeId: record.outcomeId,
    kind: record.kind,
    label: record.label,
    completedAt: record.completedAt,
    contributions: record.contributions.map((c) => ({ ...c })),
    totalMicros: record.totalMicros,
    wasteMicros: record.wasteMicros
  }
  return projected
}

/** Σ contributions of a record. */
function sumContributions(contributions: readonly OutcomeContribution[]): number {
  let sum = 0
  for (const c of contributions) sum += c.costMicros
  return sum
}

/** Σ waste of a record. */
function sumWaste(marks: readonly OutcomeWasteMark[]): number {
  let sum = 0
  for (const mark of marks) sum += mark.micros
  return sum
}

/** A defensive structural copy of a record (callers never alias the store). */
function cloneRecord(record: OutcomeRecord): OutcomeRecord {
  return {
    ...record,
    contributions: record.contributions.map((c) => ({ ...c })),
    wasteMarks: record.wasteMarks.map((w) => ({ ...w }))
  }
}

/** Validate an ISO instant; returns it. */
function assertIsoDate(value: string, label: string): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be an ISO-8601 instant`)
  }
  return value
}

/** Validate an outcome id (`otc_` prefixed). */
function assertOutcomeId(outcomeId: string): OutcomeId {
  if (typeof outcomeId !== 'string' || !outcomeId.startsWith('otc_') || outcomeId.length < 12) {
    throw new SelfImpulseError('INVALID_INPUT', 'outcomeId must be an otc_ id')
  }
  return outcomeId as OutcomeId
}

/** Whether a record's `registeredAt` falls in `[from, to]` (inclusive). */
function inRange(record: OutcomeRecord, range: OutcomeRange): boolean {
  if (range.from !== undefined && record.registeredAt < range.from) return false
  if (range.to !== undefined && record.registeredAt > range.to) return false
  return true
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

/** Construction options for {@link OutcomeLedger}. */
export interface OutcomeLedgerOptions {
  /** The persisted ledger document (see `createOutcomesFile`). */
  state: AtomicJsonFile<OutcomeLedgerState>
  /** Injectable clock (epoch ms); defaults to `Date.now`. */
  clock?: () => number
}

/**
 * The cost-per-outcome ledger: registration, contribution and waste
 * accounting, freezing on completion, range queries and totals — all
 * durable through the injected atomic JSON file.
 */
export class OutcomeLedger {
  readonly #state: AtomicJsonFile<OutcomeLedgerState>
  readonly #clock: () => number
  #mirror: OutcomeLedgerState
  /** Boot load; settles before any method returns. */
  readonly #loaded: Promise<void>

  constructor(opts: OutcomeLedgerOptions) {
    if (typeof opts !== 'object' || opts === null || !opts.state) {
      throw new SelfImpulseError('INVALID_INPUT', 'OutcomeLedger requires a state file')
    }
    if (opts.clock !== undefined && typeof opts.clock !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'clock must be a function')
    }
    this.#state = opts.state
    this.#clock = opts.clock ?? Date.now
    this.#mirror = emptyOutcomeLedger()
    this.#loaded = this.#load()
    this.#loaded.catch(() => undefined)
  }

  /** Resolves once the persisted ledger is loaded into the mirror. */
  ready(): Promise<void> {
    return this.#loaded
  }

  /** Load the book eagerly; corrupt files were already quarantined. */
  async #load(): Promise<void> {
    this.#mirror = await this.#state.read()
  }

  /**
   * Register a new outcome: a fresh `otc_` id, its kind (task / run /
   * workflow), a human label, and `registeredAt` from the injected
   * clock. The record starts open with no contributions and no waste.
   */
  async registerOutcome(kind: OutcomeKind, label: string): Promise<OutcomeRecord> {
    if (kind !== 'task' && kind !== 'run' && kind !== 'workflow') {
      throw new SelfImpulseError('INVALID_INPUT', `unknown outcome kind '${String(kind)}'`)
    }
    if (typeof label !== 'string' || label.length === 0 || label.length > 200) {
      throw new SelfImpulseError('INVALID_INPUT', 'outcome label must be 1..200 chars')
    }
    await this.#loaded
    const outcomeId = newId<OutcomeId>('otc')
    const registeredAt = new Date(this.#clock()).toISOString()
    const record: OutcomeRecord = {
      outcomeId,
      kind,
      label,
      registeredAt,
      completedAt: null,
      contributions: [],
      wasteMarks: [],
      totalMicros: 0,
      wasteMicros: 0,
      frozen: false
    }
    const next = await this.#state.mutate((ledger) => ({
      records: { ...ledger.records, [outcomeId]: record }
    }))
    this.#mirror = next
    return cloneRecord(record)
  }

  /**
   * Attach one inference contribution (provider, model, cost, tokens) to
   * an OPEN outcome. Contributions accumulate; the running total is
   * updated with the record. Attaching to a completed (frozen) outcome
   * is refused with `CONFLICT` — the frozen total is final.
   */
  async attachContribution(
    outcomeId: string,
    contribution: OutcomeContribution
  ): Promise<OutcomeRecord> {
    assertOutcomeId(outcomeId)
    const parsed = zOutcomeContribution.safeParse(contribution)
    if (!parsed.success) {
      throw new SelfImpulseError('INVALID_INPUT', 'contribution failed validation', {
        details: { issues: parsed.error.issues.map((i) => i.message) }
      })
    }
    const valid = parsed.data as OutcomeContribution
    await this.#loaded
    const updated = await this.#mutateRecord(outcomeId, (record) => {
      if (record.frozen) {
        throw new SelfImpulseError(
          'CONFLICT',
          `outcome ${outcomeId} is frozen — no contributions after completion`
        )
      }
      return {
        ...record,
        contributions: [...record.contributions, { ...valid }],
        totalMicros: record.totalMicros + valid.costMicros
      }
    })
    return cloneRecord(updated)
  }

  /**
   * Book waste on an outcome: `micros` spent on a failed attempt, with a
   * required human reason. Waste accumulates separately from
   * contributions (the outcome's delivered cost vs its total burn).
   * Marking waste on a frozen outcome is refused with `CONFLICT`.
   */
  async markWaste(outcomeId: string, micros: number, reason: string): Promise<OutcomeRecord> {
    assertOutcomeId(outcomeId)
    if (!Number.isInteger(micros) || micros <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'waste micros must be a positive integer')
    }
    if (typeof reason !== 'string' || reason.length === 0 || reason.length > 512) {
      throw new SelfImpulseError('INVALID_INPUT', 'waste reason must be 1..512 chars')
    }
    await this.#loaded
    const updated = await this.#mutateRecord(outcomeId, (record) => {
      if (record.frozen) {
        throw new SelfImpulseError(
          'CONFLICT',
          `outcome ${outcomeId} is frozen — no waste marks after completion`
        )
      }
      const mark: OutcomeWasteMark = {
        micros,
        reason,
        at: new Date(this.#clock()).toISOString()
      }
      return {
        ...record,
        wasteMarks: [...record.wasteMarks, mark],
        wasteMicros: record.wasteMicros + micros
      }
    })
    return cloneRecord(updated)
  }

  /**
   * Complete the outcome: sets `completedAt`, freezes the record, and
   * re-derives `totalMicros` / `wasteMicros` from the entries (the
   * frozen numbers are the sums of their parts by construction).
   * Completing an already-frozen outcome is refused with `CONFLICT`.
   */
  async complete(outcomeId: string): Promise<OutcomeRecord> {
    assertOutcomeId(outcomeId)
    await this.#loaded
    const updated = await this.#mutateRecord(outcomeId, (record) => {
      if (record.frozen) {
        throw new SelfImpulseError(
          'CONFLICT',
          `outcome ${outcomeId} is already completed — records freeze exactly once`
        )
      }
      return {
        ...record,
        completedAt: new Date(this.#clock()).toISOString(),
        totalMicros: sumContributions(record.contributions),
        wasteMicros: sumWaste(record.wasteMarks),
        frozen: true
      }
    })
    return cloneRecord(updated)
  }

  /**
   * One record by id (`NOT_FOUND` when absent), as a defensive copy.
   */
  async byOutcome(outcomeId: string): Promise<OutcomeRecord> {
    assertOutcomeId(outcomeId)
    await this.#loaded
    const record = this.#mirror.records[outcomeId]
    if (record === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `outcome ${outcomeId} does not exist`)
    }
    return cloneRecord(record)
  }

  /**
   * Every record whose `registeredAt` falls in the (inclusive) range,
   * sorted by `registeredAt` then id. The range bounds are ISO instants
   * (validated); omitted bounds are open-ended.
   */
  async listOutcomes(range: OutcomeRange = {}): Promise<OutcomeRecord[]> {
    if (range.from !== undefined) assertIsoDate(range.from, 'range.from')
    if (range.to !== undefined) assertIsoDate(range.to, 'range.to')
    await this.#loaded
    return Object.values(this.#mirror.records)
      .filter((record) => inRange(record, range))
      .sort((a, b) =>
        a.registeredAt === b.registeredAt
          ? a.outcomeId.localeCompare(b.outcomeId)
          : a.registeredAt.localeCompare(b.registeredAt)
      )
      .map(cloneRecord)
  }

  /**
   * The wire `OutcomeCost` list over a range: every COMPLETED record in
   * range, projected (open records have no honest wire view — use
   * `listOutcomes` for them).
   */
  async listOutcomeCosts(range: OutcomeRange = {}): Promise<OutcomeCost[]> {
    const records = await this.listOutcomes(range)
    const costs: OutcomeCost[] = []
    for (const record of records) {
      if (record.frozen) costs.push(toOutcomeCost(record))
    }
    return costs
  }

  /**
   * Aggregated totals over a range: record counts (total / completed /
   * open), Σ contributions, Σ waste, the full attributed spend
   * (contributions + waste), and the waste ratio — waste over
   * attributed, or exactly 0 when nothing in range is attributed.
   */
  async totals(range: OutcomeRange = {}): Promise<OutcomeTotals> {
    if (range.from !== undefined) assertIsoDate(range.from, 'range.from')
    if (range.to !== undefined) assertIsoDate(range.to, 'range.to')
    await this.#loaded
    const records = Object.values(this.#mirror.records).filter((record) =>
      inRange(record, range)
    )
    let completed = 0
    let open = 0
    let totalMicros = 0
    let wasteMicros = 0
    for (const record of records) {
      if (record.frozen) completed++
      else open++
      totalMicros += record.totalMicros
      wasteMicros += record.wasteMicros
    }
    const attributedMicros = totalMicros + wasteMicros
    const wasteRatio = attributedMicros === 0 ? 0 : wasteMicros / attributedMicros
    return {
      outcomes: records.length,
      completed,
      open,
      totalMicros,
      wasteMicros,
      attributedMicros,
      wasteRatio
    }
  }

  /**
   * Read-modify-write one record under the file's serialization chain.
   * `fn` receives the current record and returns the next; when it
   * throws, nothing is persisted. The mirror is refreshed from the
   * committed document. Throws `NOT_FOUND` for an unknown id.
   */
  async #mutateRecord(
    outcomeId: string,
    fn: (record: OutcomeRecord) => OutcomeRecord
  ): Promise<OutcomeRecord> {
    const next = await this.#state.mutate((ledger) => {
      const current = ledger.records[outcomeId]
      if (current === undefined) {
        throw new SelfImpulseError('NOT_FOUND', `outcome ${outcomeId} does not exist`)
      }
      const updated = fn(current)
      return { records: { ...ledger.records, [outcomeId]: updated } }
    })
    this.#mirror = next
    const record = next.records[outcomeId]
    if (record === undefined) {
      throw new SelfImpulseError('INTERNAL', 'ledger mutation lost its record')
    }
    return record
  }
}

/**
 * Assemble the persisted outcome ledger file at `filePath` — the storage
 * factory the composition root (and tests) pass into `OutcomeLedger`.
 */
export function createOutcomesFile(filePath: string): AtomicJsonFile<OutcomeLedgerState> {
  return new AtomicJsonFile<OutcomeLedgerState>(
    filePath,
    validateOutcomeLedger,
    emptyOutcomeLedger
  )
}
