/**
 * SelfImpulse — the suspension ledger: runs parked at zero compute.
 *
 * A durable run that needs the world to move — a human approval, a wall-clock
 * delay, an external event, a contended resource — does not spin, does not
 * hold a timer, does not keep an agent process alive. It *suspends*: the
 * ledger records where the run parked (`afterSeq`, the exact journal frame
 * it stopped after) and what it is waiting for (`reason`), and the process
 * is free to exit.
 *
 * Zero-compute semantics, exactly:
 *
 * - **No timers are held in-process.** `due(now)` is a pure query — the
 *   host polls it (on boot, on focus, on its own scheduler tick) and wakes
 *   the suspensions whose `wakeAt` has elapsed. Nothing in this module
 *   schedules, sleeps or counts down.
 * - **External events queue, they never poll.** `deliver` accepts a signal
 *   for a run; if a matching open suspension exists it is resumed
 *   immediately, otherwise the signal is parked in the pending queue. When
 *   a suspension is later created, the queue is consulted — a signal that
 *   arrived *before* the suspension existed still wakes it (create returns
 *   the suspension already resumed, with the delivery recorded and
 *   retrievable via `deliveryFor`). Nothing is lost to ordering.
 * - **Resume is a state transition, not a continuation.** `resume` stamps
 *   `resumedAt`; the host re-enters the run at its recorded `afterSeq`.
 *
 * Persistence is a single `AtomicJsonFile` at
 * `<storeDir>/suspension/ledger.json` holding the suspensions, the pending
 * signal queue and bounded delivery history.
 *
 * Public surface: `SuspensionInput`, `ExternalSignal`,
 * `SuspensionLedgerState`, `SuspensionLedger`, `suspensionLedgerFileFor`.
 */
import { join } from 'node:path'
import { SelfImpulseError } from '@shared/sovereign'
import { isId, newId } from '../sovereign-support/contracts'
import type { GraphId, RunId, Suspension, SuspensionId, WakeId } from '@shared/sovereign'
import { isRecord } from '../sovereign-support/fs-utils'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/** The creation input for a suspension. */
export interface SuspensionInput {
  runId: RunId
  reason: Suspension['reason']
  /** ISO instant; required for `timer` suspensions, forbidden otherwise. */
  wakeAt?: string | null
  /** The journal seq the run parked after (positive integer). */
  afterSeq: number
  /** Owning graph, when the suspension came from a graph node. */
  graphId?: GraphId | null
  /** Owning node id, when the suspension came from a graph node. */
  nodeId?: string | null
}

/** A signal from the outside world, matched to suspensions by run/node. */
export interface ExternalSignal {
  /** Wake identifier (`wak_…`) of this signal. */
  id: string
  runId: string
  nodeId: string | null
  payload: unknown
  receivedAt: string
}

/** The persisted ledger document. */
export interface SuspensionLedgerState {
  suspensions: Suspension[]
  pendingSignals: ExternalSignal[]
  /** Deliveries matched to suspensions, keyed by suspension id (bounded). */
  deliveries: Record<string, ExternalSignal>
}

/** Path of the suspension ledger file inside a durable store directory. */
export function suspensionLedgerFileFor(storeDir: string): string {
  return join(storeDir, 'suspension', 'ledger.json')
}

/** Cap on remembered deliveries so the ledger cannot grow without bound. */
const MAX_DELIVERIES = 1024

const SUSPENSION_REASONS: readonly Suspension['reason'][] = ['human_approval', 'timer', 'external_event', 'resource']

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Validate a decoded suspension; throws INVALID_INPUT naming the field. */
function assertSuspension(value: unknown, label: string): Suspension {
  if (!isRecord(value)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a plain object`)
  }
  if (!isId(value.id, 'sus')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.id must be a sus_ identifier`)
  }
  if (!isId(value.runId, 'srun')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.runId must be an srun_ identifier`)
  }
  if (value.graphId !== null && !isId(value.graphId, 'grf')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.graphId must be a grf_ identifier or null`)
  }
  if (value.nodeId !== null && (typeof value.nodeId !== 'string' || value.nodeId.length === 0 || value.nodeId.length > 64)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.nodeId must be a 1..64 character string or null`)
  }
  if (!SUSPENSION_REASONS.includes(value.reason as Suspension['reason'])) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.reason "${String(value.reason)}" is not a suspension reason`)
  }
  if (value.wakeAt !== null && (typeof value.wakeAt !== 'string' || Number.isNaN(Date.parse(value.wakeAt)))) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.wakeAt must be an ISO instant or null`)
  }
  if (typeof value.afterSeq !== 'number' || !Number.isInteger(value.afterSeq) || value.afterSeq <= 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.afterSeq must be a positive integer`)
  }
  if (typeof value.suspendedAt !== 'string' || Number.isNaN(Date.parse(value.suspendedAt))) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.suspendedAt must be an ISO instant`)
  }
  if (value.resumedAt !== null && (typeof value.resumedAt !== 'string' || Number.isNaN(Date.parse(value.resumedAt)))) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.resumedAt must be an ISO instant or null`)
  }
  return value as Suspension
}

/** Validate a decoded external signal; throws INVALID_INPUT. */
function assertExternalSignal(value: unknown, label: string): ExternalSignal {
  if (!isRecord(value)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a plain object`)
  }
  if (!isId(value.id, 'wak')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.id must be a wak_ identifier`)
  }
  if (!isId(value.runId, 'srun')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.runId must be an srun_ identifier`)
  }
  if (value.nodeId !== null && (typeof value.nodeId !== 'string' || value.nodeId.length === 0 || value.nodeId.length > 64)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.nodeId must be a 1..64 character string or null`)
  }
  if (typeof value.receivedAt !== 'string' || Number.isNaN(Date.parse(value.receivedAt))) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.receivedAt must be an ISO instant`)
  }
  if (!('payload' in value)) {
    throw new SelfImpulseError('INVALID_INPUT', `${label}.payload is required`)
  }
  return value as unknown as ExternalSignal
}

/** Validate a whole ledger document; throws INVALID_INPUT. */
function assertLedgerState(raw: unknown): SuspensionLedgerState {
  if (!isRecord(raw) || !Array.isArray(raw.suspensions) || !Array.isArray(raw.pendingSignals) || !isRecord(raw.deliveries)) {
    throw new SelfImpulseError('INVALID_INPUT', 'suspension ledger is malformed')
  }
  raw.suspensions.forEach((s, i) => assertSuspension(s, `suspensions[${i}]`))
  raw.pendingSignals.forEach((s, i) => assertExternalSignal(s, `pendingSignals[${i}]`))
  for (const [key, delivery] of Object.entries(raw.deliveries)) {
    if (!isId(key, 'sus')) {
      throw new SelfImpulseError('INVALID_INPUT', `deliveries key ${key} is not a sus_ identifier`)
    }
    assertExternalSignal(delivery, `deliveries.${key}`)
  }
  return raw as unknown as SuspensionLedgerState
}

/** Does `signal` match `suspension`? Run must match; node must match when the signal targets one. */
function signalMatches(signal: ExternalSignal, suspension: Suspension): boolean {
  if (suspension.resumedAt !== null) return false
  if (signal.runId !== suspension.runId) return false
  if (signal.nodeId !== null && signal.nodeId !== suspension.nodeId) return false
  return true
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

/**
 * The suspension ledger. All operations are serialized through the
 * underlying `AtomicJsonFile`'s write chain, so concurrent creates,
 * deliveries and resumes in one process are strictly ordered.
 */
export class SuspensionLedger {
  private readonly file: AtomicJsonFile<SuspensionLedgerState>

  /**
   * @param storeDir root durable-store directory; the ledger persists at
   * `<storeDir>/suspension/ledger.json`.
   */
  constructor(storeDir: string) {
    this.file = new AtomicJsonFile<SuspensionLedgerState>(
      suspensionLedgerFileFor(storeDir),
      (raw): SuspensionLedgerState => assertLedgerState(raw),
      (): SuspensionLedgerState => ({ suspensions: [], pendingSignals: [], deliveries: {} })
    )
  }

  /**
   * Create a suspension. `timer` suspensions must carry a future-or-present
   * `wakeAt`; every other reason must not carry one (`INVALID_INPUT`
   * otherwise). After creation the pending-signal queue is consulted: if a
   * matching external signal already arrived, the suspension is created
   * already-resumed and the delivery is recorded (retrieve it with
   * `deliveryFor`).
   */
  async create(input: SuspensionInput): Promise<Suspension> {
    if (!isRecord(input)) {
      throw new SelfImpulseError('INVALID_INPUT', 'create: input must be a plain object')
    }
    if (!isId(input.runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'create: runId must be an srun_ identifier')
    }
    if (!SUSPENSION_REASONS.includes(input.reason)) {
      throw new SelfImpulseError('INVALID_INPUT', `create: reason "${String(input.reason)}" is not a suspension reason`)
    }
    if (input.reason === 'timer') {
      if (typeof input.wakeAt !== 'string' || Number.isNaN(Date.parse(input.wakeAt))) {
        throw new SelfImpulseError('INVALID_INPUT', 'create: timer suspensions require a parseable wakeAt ISO instant')
      }
    } else if (input.wakeAt !== null && input.wakeAt !== undefined) {
      throw new SelfImpulseError('INVALID_INPUT', `create: ${input.reason} suspensions must not carry wakeAt`)
    }
    if (typeof input.afterSeq !== 'number' || !Number.isInteger(input.afterSeq) || input.afterSeq <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'create: afterSeq must be a positive integer')
    }
    if (input.graphId !== null && input.graphId !== undefined && !isId(input.graphId, 'grf')) {
      throw new SelfImpulseError('INVALID_INPUT', 'create: graphId must be a grf_ identifier or null')
    }
    if (input.nodeId !== null && input.nodeId !== undefined && (typeof input.nodeId !== 'string' || input.nodeId.length === 0 || input.nodeId.length > 64)) {
      throw new SelfImpulseError('INVALID_INPUT', 'create: nodeId must be a 1..64 character string or null')
    }
    const nodeId = input.nodeId ?? null
    const state = await this.file.mutate((current): SuspensionLedgerState => {
      const suspension: Suspension = {
        id: newId<SuspensionId>('sus'),
        runId: input.runId,
        graphId: input.graphId ?? null,
        nodeId,
        reason: input.reason,
        wakeAt: input.reason === 'timer' ? (input.wakeAt as string) : null,
        afterSeq: input.afterSeq,
        suspendedAt: new Date().toISOString(),
        resumedAt: null
      }
      // Match against signals that arrived before the suspension existed.
      const matchIndex = current.pendingSignals.findIndex((signal) => signalMatches(signal, suspension))
      if (matchIndex < 0) {
        return { ...current, suspensions: [...current.suspensions, suspension] }
      }
      const signal = current.pendingSignals[matchIndex]
      const pendingSignals = current.pendingSignals.filter((_, i) => i !== matchIndex)
      const resumed: Suspension = { ...suspension, resumedAt: new Date().toISOString() }
      const deliveries = boundDeliveries({
        ...current.deliveries,
        [resumed.id]: signal
      })
      return { suspensions: [...current.suspensions, resumed], pendingSignals, deliveries }
    })
    const created = state.suspensions[state.suspensions.length - 1]
    if (created === undefined) {
      throw new SelfImpulseError('INTERNAL', 'suspension create lost its record')
    }
    return created
  }

  /**
   * Resume a suspension (a human approved, a timer fired via `due`, an
   * external event arrived via `deliver`, a resource freed). Double
   * resume is a `CONFLICT`; unknown ids are `NOT_FOUND`.
   */
  async resume(id: SuspensionId): Promise<Suspension> {
    if (!isId(id, 'sus')) {
      throw new SelfImpulseError('INVALID_INPUT', 'resume: id must be a sus_ identifier')
    }
    const state = await this.file.mutate((current): SuspensionLedgerState => {
      const index = current.suspensions.findIndex((s) => s.id === id)
      if (index < 0) {
        throw new SelfImpulseError('NOT_FOUND', `resume: suspension ${id} not found`)
      }
      const existing = current.suspensions[index]
      if (existing.resumedAt !== null) {
        throw new SelfImpulseError('CONFLICT', `resume: suspension ${id} was already resumed at ${existing.resumedAt}`)
      }
      const suspensions = [...current.suspensions]
      suspensions[index] = { ...existing, resumedAt: new Date().toISOString() }
      return { ...current, suspensions }
    })
    const resumed = state.suspensions.find((s) => s.id === id)
    if (resumed === undefined) {
      throw new SelfImpulseError('INTERNAL', 'resume lost its record')
    }
    return resumed
  }

  /** One suspension by id, or `null`. */
  async get(id: SuspensionId): Promise<Suspension | null> {
    if (!isId(id, 'sus')) {
      throw new SelfImpulseError('INVALID_INPUT', 'get: id must be a sus_ identifier')
    }
    const state = await this.file.read()
    return state.suspensions.find((s) => s.id === id) ?? null
  }

  /** Every suspension, oldest first. */
  async list(): Promise<readonly Suspension[]> {
    const state = await this.file.read()
    return [...state.suspensions]
  }

  /** Suspensions that have not been resumed yet. */
  async open(): Promise<readonly Suspension[]> {
    const state = await this.file.read()
    return state.suspensions.filter((s) => s.resumedAt === null)
  }

  /**
   * Timer suspensions whose `wakeAt` has elapsed at `now` and that are
   * still open. This is a pure query — the host polls it; the ledger never
   * schedules anything (zero-compute semantics).
   *
   * @param now the poll instant: epoch ms, an ISO string, or `undefined`
   * for the current wall clock.
   */
  async due(now?: number | string): Promise<readonly Suspension[]> {
    const state = await this.file.read()
    const nowMs = now === undefined ? Date.now() : typeof now === 'number' ? now : Date.parse(now)
    if (Number.isNaN(nowMs)) {
      throw new SelfImpulseError('INVALID_INPUT', 'due: now must be epoch milliseconds or an ISO instant')
    }
    return state.suspensions.filter((s) => s.reason === 'timer' && s.resumedAt === null && s.wakeAt !== null && Date.parse(s.wakeAt) <= nowMs)
  }

  /**
   * Deliver an external signal. If an open suspension matches (same run,
   * and the same node when the signal targets one) it is resumed
   * immediately and the delivery is recorded — the returned suspension is
   * the one that woke. Otherwise the signal is parked in the pending
   * queue and matched by a later `create`.
   */
  async deliver(signal: {
    runId: RunId
    nodeId?: string | null
    payload?: unknown
  }): Promise<{ matched: boolean; suspension: Suspension | null; signal: ExternalSignal }> {
    if (!isId(signal?.runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'deliver: runId must be an srun_ identifier')
    }
    if (signal.nodeId !== null && signal.nodeId !== undefined && (typeof signal.nodeId !== 'string' || signal.nodeId.length === 0 || signal.nodeId.length > 64)) {
      throw new SelfImpulseError('INVALID_INPUT', 'deliver: nodeId must be a 1..64 character string or null')
    }
    const external: ExternalSignal = {
      id: newId<WakeId>('wak'),
      runId: signal.runId,
      nodeId: signal.nodeId ?? null,
      payload: signal.payload ?? null,
      receivedAt: new Date().toISOString()
    }
    let matchedId: string | null = null
    const state = await this.file.mutate((current): SuspensionLedgerState => {
      const matchIndex = current.suspensions.findIndex((s) => signalMatches(external, s))
      if (matchIndex < 0) {
        return { ...current, pendingSignals: [...current.pendingSignals, external] }
      }
      const suspensions = [...current.suspensions]
      const target = suspensions[matchIndex]
      suspensions[matchIndex] = { ...target, resumedAt: new Date().toISOString() }
      matchedId = target.id
      return {
        ...current,
        suspensions,
        deliveries: boundDeliveries({ ...current.deliveries, [target.id]: external })
      }
    })
    const matched = matchedId === null ? null : state.suspensions.find((s) => s.id === matchedId) ?? null
    return { matched: matched !== null, suspension: matched, signal: external }
  }

  /** The signal that woke a suspension (via `deliver` or create-time
   *  matching), or `null`. */
  async deliveryFor(id: SuspensionId): Promise<ExternalSignal | null> {
    if (!isId(id, 'sus')) {
      throw new SelfImpulseError('INVALID_INPUT', 'deliveryFor: id must be a sus_ identifier')
    }
    const state = await this.file.read()
    return state.deliveries[id] ?? null
  }

  /** Signals parked in the queue, oldest first. */
  async pendingSignals(): Promise<readonly ExternalSignal[]> {
    const state = await this.file.read()
    return [...state.pendingSignals]
  }
}

/**
 * Keep the deliveries map bounded: when it exceeds `MAX_DELIVERIES`, the
 * oldest entries (by insertion order of the JSON object) are dropped.
 */
function boundDeliveries(deliveries: Record<string, ExternalSignal>): Record<string, ExternalSignal> {
  const keys = Object.keys(deliveries)
  if (keys.length <= MAX_DELIVERIES) return deliveries
  const bounded: Record<string, ExternalSignal> = {}
  for (const key of keys.slice(keys.length - MAX_DELIVERIES)) {
    bounded[key] = deliveries[key]
  }
  return bounded
}
