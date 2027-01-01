/**
 * SelfImpulse — deterministic replay of durable event streams.
 *
 * The journal is the record; replay is the rule that turns it back into
 * state. Every replayed event is applied at most once, and replaying the
 * whole stream twice is exactly replaying it once:
 *
 * - **Watermark.** Events carry a strictly increasing `seq` (a run's frame
 *   sequence in the journal, a transaction number in a store). An event with
 *   `seq` at or below the state's watermark was already applied and is
 *   skipped. A transaction group shares one seq across its events, so a group
 *   in flight is declared open (`openSeq`) while its events apply and closed
 *   afterwards: re-entering an open group applies, replaying a closed one
 *   skips.
 * - **Idempotency keys.** An event may carry a logical key; a key already
 *   applied is skipped even under a different seq. The key set is bounded
 *   (oldest evicted first) so a long-lived stream cannot grow without bound.
 * - **Registry validation.** Unknown event kinds and payloads rejected by the
 *   handler's validator are typed `INVALID_INPUT` failures, never silently
 *   dropped state.
 *
 * `snapshot` / `restore` serialize a state to a digest-verified JSON
 * document (byte values ride a tagged base64 form), so a checkpoint can be
 * trusted only when its digest matches.
 *
 * Public surface: `ReplayEvent`, `EventHandler`, `ReplayRegistry`,
 * `ReplayState`, `MutableReplayState`, `newReplayState`, `applyEvent`,
 * `applyEvents`, `framesToEvents`, `replayFrames`, `resumeFrom`, `snapshot`,
 * `restore`, `ReplaySnapshot`, `DEFAULT_IDEMPOTENCY_KEY_CAPACITY`.
 */
import { createHash } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { canonicalJson } from '../sovereign-support/contracts'
import { assertJsonSafe, isRecord } from '../sovereign-support/fs-utils'
import type { JournalFrame } from '@shared/sovereign'

/** One event of a durable stream. */
export interface ReplayEvent {
  /** Monotonic, gap-tolerant sequence number (group-shared). */
  seq: number
  /** ISO instant of the original record (diagnostics, never trusted for ordering). */
  at: string
  /** Event kind, resolved against the registry. */
  kind: string
  /** Kind-specific payload. */
  data: unknown
  /** Optional logical deduplication key. */
  idempotencyKey?: string
}

/** What the registry knows how to do with one event kind. */
export interface EventHandler<Data = unknown> {
  /** Validate (and narrow) the payload; throw `SelfImpulseError` to reject. */
  validate?(raw: unknown): Data
  /** Apply the validated payload to the state. Must be deterministic. */
  apply(state: MutableReplayState, data: Data, event: ReplayEvent): void
}

/** Kind → handler. */
export type ReplayRegistry = Record<string, EventHandler<never> | EventHandler<unknown>>

/** The read view of a replay state. */
export interface ReplayState {
  /** Materialized state (a run's context map, a store's key/value map). */
  readonly data: ReadonlyMap<string, unknown>
  /** Highest seq fully applied. */
  readonly watermark: number
  /** Idempotency keys applied so far (bounded). */
  readonly idempotencyKeys: ReadonlySet<string>
  /** The seq of the in-flight group, or null when no group is open. */
  readonly openSeqValue: number | null
}

/** The mutable state a registry's handlers write into. */
export interface MutableReplayState extends ReplayState {
  data: Map<string, unknown>
  watermark: number
  /** Record an idempotency key as applied (bounded, oldest evicted first). */
  noteIdempotencyKey(key: string): void
  /** Declare `seq` in flight so its group's events apply at the watermark. */
  openSeq(seq: number): void
  /** Close the in-flight group (later replays of its seq skip again). */
  closeSeq(): void
}

/** Default bound on remembered idempotency keys. */
export const DEFAULT_IDEMPOTENCY_KEY_CAPACITY = 4096

class MutableReplayStateImpl implements MutableReplayState {
  readonly data = new Map<string, unknown>()
  watermark: number
  private readonly keys: Set<string>
  private readonly keyCapacity: number
  private open: number | null = null

  constructor(watermark: number, keyCapacity: number) {
    if (!Number.isSafeInteger(watermark) || watermark < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'replay watermark must be a non-negative integer', {
        details: { watermark }
      })
    }
    if (!Number.isSafeInteger(keyCapacity) || keyCapacity < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'replay idempotency key capacity must be a positive integer')
    }
    this.watermark = watermark
    this.keys = new Set()
    this.keyCapacity = keyCapacity
  }

  get idempotencyKeys(): ReadonlySet<string> {
    return this.keys
  }

  get openSeqValue(): number | null {
    return this.open
  }

  noteIdempotencyKey(key: string): void {
    if (this.keys.size >= this.keyCapacity) {
      const oldest = this.keys.values().next().value
      if (typeof oldest === 'string') this.keys.delete(oldest)
    }
    this.keys.add(key)
  }

  openSeq(seq: number): void {
    if (!Number.isSafeInteger(seq) || seq < 1) {
      throw new SelfImpulseError('INVALID_INPUT', 'openSeq requires a positive integer seq', { details: { seq } })
    }
    this.open = seq
  }

  closeSeq(): void {
    this.open = null
  }
}

/** A fresh mutable replay state starting after `watermark`. */
export function newReplayState(
  watermark = 0,
  idempotencyKeyCapacity = DEFAULT_IDEMPOTENCY_KEY_CAPACITY
): MutableReplayState {
  return new MutableReplayStateImpl(watermark, idempotencyKeyCapacity)
}

/** Why an event did or did not change the state. */
export type ApplyStatus = 'applied' | 'skipped-watermark' | 'skipped-idempotency-key'

/** The outcome of applying one event. */
export interface ApplyResult {
  status: ApplyStatus
  seq: number
}

/** Resolve a handler from the registry, or fail with a typed error. */
function handlerFor(registry: ReplayRegistry, kind: string, seq: number): EventHandler<unknown> {
  const handler = registry[kind]
  if (handler === undefined) {
    throw new SelfImpulseError('INVALID_INPUT', `replay has no handler for event kind "${kind}"`, {
      details: { kind, seq, knownKinds: Object.keys(registry).sort() }
    })
  }
  return handler as EventHandler<unknown>
}

/**
 * Apply one event under watermark + idempotency-key + validation discipline.
 * Skipped events short-circuit BEFORE validation, so replaying a
 * checkpointed prefix never re-runs (or re-fails) its payloads.
 */
export function applyEvent(state: MutableReplayState, event: ReplayEvent, registry: ReplayRegistry): ApplyResult {
  if (!isRecord(event)) {
    throw new SelfImpulseError('INVALID_INPUT', 'replay event must be a plain object')
  }
  if (!Number.isSafeInteger(event.seq) || event.seq < 1) {
    throw new SelfImpulseError('INVALID_INPUT', 'replay event seq must be a positive integer', {
      details: { seq: event.seq }
    })
  }
  if (typeof event.kind !== 'string' || event.kind.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'replay event kind must be a non-empty string')
  }
  if (typeof event.at !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'replay event at must be an ISO string')
  }
  if (event.seq < state.watermark) {
    return { status: 'skipped-watermark', seq: event.seq }
  }
  if (event.seq === state.watermark && state.openSeqValue !== event.seq) {
    return { status: 'skipped-watermark', seq: event.seq }
  }
  if (event.idempotencyKey !== undefined && state.idempotencyKeys.has(event.idempotencyKey)) {
    return { status: 'skipped-idempotency-key', seq: event.seq }
  }
  const handler = handlerFor(registry, event.kind, event.seq)
  const data = handler.validate !== undefined ? handler.validate(event.data) : event.data
  handler.apply(state, data, event)
  state.watermark = event.seq
  if (event.idempotencyKey !== undefined) state.noteIdempotencyKey(event.idempotencyKey)
  return { status: 'applied', seq: event.seq }
}

/** Batch outcome. */
export interface ApplyEventsResult {
  applied: number
  skipped: number
  lastSeq: number
}

/**
 * Apply a batch. Runs of events sharing one seq are applied as one
 * transaction group (open while the run lasts, closed after). The first
 * failure throws the typed error; the group is closed first.
 */
export function applyEvents(state: MutableReplayState, events: readonly ReplayEvent[], registry: ReplayRegistry): ApplyEventsResult {
  let applied = 0
  let skipped = 0
  let lastSeq = state.watermark
  let openRun: number | null = null
  try {
    for (const event of events) {
      if (event.seq !== openRun) {
        if (openRun !== null) state.closeSeq()
        if (event.seq > state.watermark) state.openSeq(event.seq)
        openRun = event.seq
      }
      const result = applyEvent(state, event, registry)
      if (result.status === 'applied') applied += 1
      else skipped += 1
      lastSeq = Math.max(lastSeq, event.seq)
    }
  } finally {
    if (openRun !== null) state.closeSeq()
  }
  return { applied, skipped, lastSeq }
}

/** The seq the next event must carry to be applied (resume-from point). */
export function resumeFrom(state: ReplayState): number {
  return state.watermark + 1
}

// ---------------------------------------------------------------------------
// Journal frames → replay events
// ---------------------------------------------------------------------------

/**
 * The idempotency key a journal frame carries, if any: a string
 * `idempotencyKey` member of a record body. Convention, not contract.
 */
export function idempotencyKeyOfFrame(frame: JournalFrame): string | undefined {
  if (!isRecord(frame.body)) return undefined
  const key = frame.body.idempotencyKey
  return typeof key === 'string' && key.length > 0 ? key : undefined
}

/**
 * Project journal frames of ONE run (per-run seqs) into replay events.
 * `keyOf` overrides how an idempotency key is derived (default:
 * `idempotencyKeyOfFrame`).
 */
export function framesToEvents(frames: readonly JournalFrame[], keyOf: (frame: JournalFrame) => string | undefined = idempotencyKeyOfFrame): ReplayEvent[] {
  return frames.map((frame) => {
    const key = keyOf(frame)
    return {
      seq: frame.seq,
      at: frame.at,
      kind: frame.kind,
      data: frame.body,
      ...(key !== undefined ? { idempotencyKey: key } : {})
    }
  })
}

/**
 * Replay one run's frames (or a resumed subset) into a state. When `state`
 * is given, replay continues from its watermark; otherwise a fresh state
 * starts at `watermark`.
 */
export function replayFrames(
  frames: readonly JournalFrame[],
  registry: ReplayRegistry,
  options: { state?: MutableReplayState; watermark?: number; idempotencyKeyCapacity?: number } = {}
): { state: MutableReplayState; applied: number; skipped: number; lastSeq: number } {
  const state =
    options.state ?? newReplayState(options.watermark ?? 0, options.idempotencyKeyCapacity ?? DEFAULT_IDEMPOTENCY_KEY_CAPACITY)
  const result = applyEvents(state, framesToEvents(frames), registry)
  return { state, ...result }
}

// ---------------------------------------------------------------------------
// Digest-verified snapshots
// ---------------------------------------------------------------------------

/**
 * A serialized replay state. `data` values are JSON, with byte strings in
 * the tagged form `{ "siBytes": "<base64>" }`; `digest` is the SHA-256 hex
 * of the canonical JSON of everything but the digest itself.
 */
export interface ReplaySnapshot {
  siVersion: 1
  watermark: number
  data: Record<string, unknown>
  idempotencyKeys: string[]
  digest: string
}

/** Encode a value for snapshotting: bytes are tagged, the rest must be JSON-safe. */
function encodeSnapshotValue(value: unknown): unknown {
  if (value instanceof Uint8Array) return { siBytes: Buffer.from(value).toString('base64') }
  if (Array.isArray(value)) return value.map(encodeSnapshotValue)
  if (isRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) out[key] = encodeSnapshotValue(child)
    return out
  }
  assertJsonSafe(value, 'snapshot value')
  return value
}

/** Decode the tagged snapshot form back into values (bytes restored). */
function decodeSnapshotValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeSnapshotValue)
  if (isRecord(value)) {
    const keys = Object.keys(value)
    if (keys.length === 1 && keys[0] === 'siBytes' && typeof value.siBytes === 'string') {
      return new Uint8Array(Buffer.from(value.siBytes, 'base64'))
    }
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) out[key] = decodeSnapshotValue(child)
    return out
  }
  return value
}

/** SHA-256 hex of the canonical JSON of a snapshot's content (minus digest). */
function snapshotDigest(watermark: number, data: Record<string, unknown>, idempotencyKeys: readonly string[]): string {
  return createHash('sha256')
    .update(canonicalJson({ watermark, data, idempotencyKeys }), 'utf8')
    .digest('hex')
}

/** Serialize a state into a digest-stamped snapshot document. */
export function snapshot(state: ReplayState): ReplaySnapshot {
  const data: Record<string, unknown> = {}
  for (const key of [...state.data.keys()].sort()) data[key] = encodeSnapshotValue(state.data.get(key))
  const idempotencyKeys = [...state.idempotencyKeys].sort()
  return {
    siVersion: 1,
    watermark: state.watermark,
    data,
    idempotencyKeys,
    digest: snapshotDigest(state.watermark, data, idempotencyKeys)
  }
}

/**
 * Restore a state from a snapshot, verifying its digest first: a snapshot
 * whose content was edited (or torn) is `STORAGE_CORRUPT`, never a silently
 * wrong starting point.
 */
export function restore(snapshot: ReplaySnapshot, idempotencyKeyCapacity = DEFAULT_IDEMPOTENCY_KEY_CAPACITY): MutableReplayState {
  if (!isRecord(snapshot) || snapshot.siVersion !== 1 || typeof snapshot.digest !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', 'replay snapshot is malformed', { details: { snapshot } })
  }
  if (!isRecord(snapshot.data) || !Array.isArray(snapshot.idempotencyKeys)) {
    throw new SelfImpulseError('INVALID_INPUT', 'replay snapshot is malformed')
  }
  const expected = snapshotDigest(snapshot.watermark, snapshot.data, snapshot.idempotencyKeys)
  if (expected !== snapshot.digest) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'replay snapshot digest mismatch (tampered or torn)', {
      details: { expected, stored: snapshot.digest }
    })
  }
  const state = newReplayState(snapshot.watermark, idempotencyKeyCapacity)
  for (const [key, value] of Object.entries(snapshot.data)) state.data.set(key, decodeSnapshotValue(value))
  for (const key of snapshot.idempotencyKeys) state.noteIdempotencyKey(key)
  return state
}
