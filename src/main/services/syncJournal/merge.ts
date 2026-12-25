/**
 * Conflict-free merge of sync-journal entries into the applied state.
 *
 * The journal is what this device sends; this file is what every device
 * converges on. Per stream, per key, records apply in sequence order under
 * last-writer-wins with a total order - because "eventually consistent"
 * without a total order is a lie:
 *
 *   1. later `at` wins (time, the honest first key);
 *   2. equal `at`: DELETE wins (tombstone discipline - a resurrection must
 *      beat the tombstone on time, never on a coin flip);
 *   3. equal `at` and op: lexicographically greater origin device id wins
 *      (deterministic without coordination - both sides compute the same
 *      winner from the same two records);
 *   4. same origin: higher seq wins (the later intent of the same writer).
 *
 * A *race* is same key, same `at` - the only genuinely concurrent case. Every
 * race is counted, resolved by the total order, the loser is dropped from the
 * state, and BOTH sides are retained in a conflict record so the merge stays
 * auditable after the fact.
 *
 * Replay safety: applying the same entry id twice is a no-op, and the merge
 * state is one sealed document (`<root>/sync-journal/merge-state.json`)
 * written atomically after each batch. Replaying a whole journal converges to
 * the same state by construction.
 */
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { SealedJsonFile, type SyncJournalKeySource } from './crypto'
import { SyncJournalError } from './errors'
import { isJsonValue, parseSyncEntry, type JsonValue, type SyncEntry } from './journal'

/* ── Vocabulary ───────────────────────────────────────────────────────── */

/** The winning view kept per (stream, key). */
export interface AppliedState {
  readonly id: string
  readonly seq: number
  readonly op: 'put' | 'delete'
  readonly at: number
  readonly origin: string
  readonly payload?: JsonValue
}

/** A record handed to its stream's apply hook. */
export interface AppliedDelta {
  readonly entry: SyncEntry
  /** True when this record became the new state (won the LWW order). */
  readonly winner: boolean
  /** The state it displaced, when there was one. */
  readonly previous?: AppliedState
}

/** What a stream's writer does with a resolved record (may be async). */
export type SyncApplyHook = (stream: string, delta: AppliedDelta) => void | Promise<void>

/** The retained record of one race: both sides plus the resolution. */
export interface ConflictRecord {
  readonly stream: string
  readonly key: string
  readonly at: number
  readonly winner: 'incoming' | 'current'
  readonly incoming: AppliedState
  readonly current: AppliedState
  readonly recordedAt: number
}

/** Per-stream tallies for one applied batch. */
export interface StreamMergeTally {
  readonly stream: string
  readonly received: number
  readonly applied: number
  readonly conflicts: number
  readonly conflictsDropped: number
}

/** What one `applyBatch` decided. */
export interface MergeOutcome {
  readonly applied: number
  readonly conflicts: number
  readonly conflictsDropped: number
  /** Apply hooks that threw (logged; the merge itself already committed). */
  readonly hookFailures: number
  /** Per stream, the highest inbound seq this batch validated. */
  readonly appliedThrough: Record<string, number>
  readonly perStream: ReadonlyArray<StreamMergeTally>
}

/* ── The pure order ───────────────────────────────────────────────────── */

/**
 * The total LWW order. Pure and symmetric: both devices feeding the same two
 * records compute the same winner, or the merge would flap forever.
 */
export function lwwWinner(incoming: SyncEntry, current: AppliedState): 'incoming' | 'current' {
  if (incoming.at > current.at) return 'incoming'
  if (incoming.at < current.at) return 'current'
  if (incoming.op === 'delete' && current.op === 'put') return 'incoming'
  if (incoming.op === 'put' && current.op === 'delete') return 'current'
  if (incoming.origin > current.origin) return 'incoming'
  if (incoming.origin < current.origin) return 'current'
  return incoming.seq >= current.seq ? 'incoming' : 'current'
}

/** True when the incoming record is concurrent with the current state. */
export function isRace(incoming: SyncEntry, current: AppliedState): boolean {
  return incoming.at === current.at
}

/** Project one journaled entry into its applied form. */
export function toAppliedState(entry: SyncEntry): AppliedState {
  return {
    id: entry.id,
    seq: entry.seq,
    op: entry.op,
    at: entry.at,
    origin: entry.origin,
    ...(entry.payload !== undefined ? { payload: entry.payload } : {})
  }
}

/* ── Batch validation (shared by both exchange halves) ────────────────── */

export interface BatchValidation {
  /** Records above the want cursors, per stream in seq order. */
  readonly fresh: ReadonlyArray<SyncEntry>
  /** Records already known to the receiver (lenient mode only): still a cursor advance. */
  readonly knownThrough: Record<string, number>
}

export interface BatchValidationOptions {
  /**
   * Strict (the client's response batch): a record at or below the want
   * cursor is a protocol violation. Lenient (the server's request batch):
   * an already-known record is deduped, because a one-round ack lag is
   * normal operation, not an attack.
   */
  readonly strict: boolean
  readonly maxBatch: number
}

/**
 * Validate an inbound batch: shape (every record through `parseSyncEntry`),
 * size cap, and per-stream monotonic sequences strictly above the want
 * cursors. Returns the fresh records in deterministic (stream, seq) order.
 */
export function validateBatch(
  entries: ReadonlyArray<unknown>,
  want: Readonly<Record<string, number>>,
  options: BatchValidationOptions
): BatchValidation {
  if (!Array.isArray(entries)) {
    throw new SyncJournalError('syncJournal/invalid-batch', 'a batch must be an array of entries')
  }
  if (!Number.isSafeInteger(options.maxBatch) || options.maxBatch < 1) {
    throw new SyncJournalError('syncJournal/invalid-batch', 'maxBatch must be a positive integer')
  }
  if (entries.length > options.maxBatch) {
    throw new SyncJournalError(
      'syncJournal/batch-too-large',
      `batch of ${entries.length} entries exceeds the ${options.maxBatch} cap`,
      { size: entries.length, maxBatch: options.maxBatch }
    )
  }
  const valid: SyncEntry[] = []
  for (let index = 0; index < entries.length; index += 1) {
    const parsed = parseSyncEntry(entries[index])
    if (parsed === null) {
      throw new SyncJournalError('syncJournal/invalid-batch', `batch entry ${index} is not a valid journal entry`, {
        index
      })
    }
    valid.push(parsed)
  }
  const byStream = new Map<string, SyncEntry[]>()
  for (const entry of valid) {
    const list = byStream.get(entry.stream) ?? []
    list.push(entry)
    byStream.set(entry.stream, list)
  }
  const fresh: SyncEntry[] = []
  const knownThrough: Record<string, number> = {}
  for (const stream of [...byStream.keys()].sort()) {
    const list = (byStream.get(stream) as SyncEntry[]).slice().sort((a, b) => a.seq - b.seq)
    let previous = want[stream] ?? 0
    for (const entry of list) {
      if (entry.seq <= previous) {
        if (options.strict) {
          throw new SyncJournalError(
            'syncJournal/invalid-batch',
            `stream "${stream}" seq ${entry.seq} is not fresh above ${previous}`,
            { stream, seq: entry.seq, cursor: previous }
          )
        }
        knownThrough[stream] = Math.max(knownThrough[stream] ?? 0, entry.seq)
        continue
      }
      previous = entry.seq
      fresh.push(entry)
    }
  }
  return { fresh, knownThrough }
}

/* ── The merge engine ─────────────────────────────────────────────────── */

interface MergeDoc {
  readonly v: 1
  readonly states: Readonly<Record<string, AppliedState>>
  readonly conflicts: Readonly<Record<string, ConflictRecord>>
}

function isAppliedState(value: unknown): value is AppliedState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record['id'] !== 'string' || record['id'].length === 0) return false
  if (typeof record['seq'] !== 'number' || !Number.isSafeInteger(record['seq']) || record['seq'] <= 0) return false
  if (record['op'] !== 'put' && record['op'] !== 'delete') return false
  if (typeof record['at'] !== 'number' || !Number.isSafeInteger(record['at']) || record['at'] < 0) return false
  if (typeof record['origin'] !== 'string' || record['origin'].length === 0) return false
  if (record['payload'] !== undefined && !isJsonValue(record['payload'])) return false
  return record['op'] === 'put' ? record['payload'] !== undefined : record['payload'] === undefined
}

function isConflictRecord(value: unknown): value is ConflictRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (typeof record['stream'] !== 'string' || record['stream'].length === 0) return false
  if (typeof record['key'] !== 'string' || record['key'].length === 0) return false
  if (typeof record['at'] !== 'number' || !Number.isSafeInteger(record['at'])) return false
  if (record['winner'] !== 'incoming' && record['winner'] !== 'current') return false
  if (!isAppliedState(record['incoming']) || !isAppliedState(record['current'])) return false
  if (typeof record['recordedAt'] !== 'number' || !Number.isSafeInteger(record['recordedAt'])) return false
  return true
}

const STATE_SEPARATOR = '\u0000'

function stateKey(stream: string, key: string): string {
  return `${stream}${STATE_SEPARATOR}${key}`
}

function isMergeDoc(value: unknown): value is MergeDoc {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record['v'] !== 1) return false
  const states = record['states']
  const conflicts = record['conflicts']
  if (typeof states !== 'object' || states === null || Array.isArray(states)) return false
  if (typeof conflicts !== 'object' || conflicts === null || Array.isArray(conflicts)) return false
  for (const state of Object.values(states)) {
    if (!isAppliedState(state)) return false
  }
  for (const conflict of Object.values(conflicts)) {
    if (!isConflictRecord(conflict)) return false
    // Map key must agree with the record's own identity: drift is tampering.
    if ((conflicts as Record<string, unknown>)[stateKey(conflict.stream, conflict.key)] !== conflict) return false
  }
  return true
}

const EMPTY_MERGE_DOC: MergeDoc = { v: 1, states: {}, conflicts: {} }

export interface SyncMergeOptions {
  /** Data root; defaults to the profile root (resolved lazily). */
  readonly rootDir?: string
  readonly keySource: SyncJournalKeySource
  /** Epoch-ms clock for conflict stamps (default `Date.now`). */
  readonly clock?: () => number
  /** Optional stream writer invoked on winners (and race losers). */
  readonly applyHook?: SyncApplyHook
}

/**
 * The applied-state engine: LWW merge, conflict retention, materialization.
 * One instance per process; mutations are serialized and persisted
 * atomically, reads hydrate once.
 */
export class SyncMergeEngine {
  private readonly rootDirOverride: string | undefined
  private readonly keySource: SyncJournalKeySource
  private readonly clock: () => number
  private readonly applyHook: SyncApplyHook | undefined
  private fileInstance: SealedJsonFile<MergeDoc> | null = null
  private doc: MergeDoc | null = null
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: SyncMergeOptions) {
    if (options === null || typeof options !== 'object' || options.keySource === undefined) {
      throw new SyncJournalError('syncJournal/invalid-entry', 'SyncMergeEngine needs an options object with a keySource')
    }
    this.rootDirOverride = options.rootDir
    this.keySource = options.keySource
    this.clock = options.clock ?? (() => Date.now())
    this.applyHook = options.applyHook
  }

  /** Resolved on first use, never in the constructor (test environments import this module). */
  private file(): SealedJsonFile<MergeDoc> {
    if (this.fileInstance === null) {
      this.fileInstance = new SealedJsonFile<MergeDoc>({
        path: join(this.rootDirOverride ?? getPaths().root, 'sync-journal', 'merge-state.json'),
        keySource: this.keySource,
        purpose: 'merge',
        scope: 'merge-state',
        isValid: isMergeDoc
      })
    }
    return this.fileInstance
  }

  private async ensureLoaded(): Promise<void> {
    if (this.doc !== null) return
    if (this.loadPromise === null) {
      this.loadPromise = (async () => {
        this.doc = (await this.file().read()) ?? EMPTY_MERGE_DOC
      })().finally(() => {
        this.loadPromise = null
      })
    }
    await this.loadPromise
  }

  /**
   * Merge one validated batch. Idempotent on replay (same entry id is a
   * no-op), deterministic (streams in name order, records in seq order), and
   * durable: the sealed state is written before the method resolves.
   */
  async applyBatch(batch: ReadonlyArray<SyncEntry>): Promise<MergeOutcome> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const doc = this.doc as MergeDoc
      const states: Record<string, AppliedState> = { ...doc.states }
      const conflicts: Record<string, ConflictRecord> = { ...doc.conflicts }
      const byStream = new Map<string, SyncEntry[]>()
      for (let index = 0; index < batch.length; index += 1) {
        const parsed = parseSyncEntry(batch[index])
        if (parsed === null) {
          throw new SyncJournalError('syncJournal/invalid-batch', `batch entry ${index} is not a valid journal entry`, {
            index
          })
        }
        const list = byStream.get(parsed.stream) ?? []
        list.push(parsed)
        byStream.set(parsed.stream, list)
      }
      let applied = 0
      let conflictsSeen = 0
      let conflictsDropped = 0
      let hookFailures = 0
      const appliedThrough: Record<string, number> = {}
      const perStream: StreamMergeTally[] = []
      for (const stream of [...byStream.keys()].sort()) {
        const records = (byStream.get(stream) as SyncEntry[]).slice().sort((a, b) => a.seq - b.seq)
        let streamApplied = 0
        let streamConflicts = 0
        let streamDropped = 0
        for (const entry of records) {
          appliedThrough[stream] = Math.max(appliedThrough[stream] ?? 0, entry.seq)
          const mapKey = stateKey(stream, entry.key)
          const current = states[mapKey]
          if (current !== undefined && current.id === entry.id) continue // exact replay: no-op
          const winner = current === undefined ? 'incoming' : lwwWinner(entry, current)
          const race = current !== undefined && isRace(entry, current)
          if (race) {
            streamConflicts += 1
            streamDropped += 1
            conflicts[mapKey] = {
              stream,
              key: entry.key,
              at: entry.at,
              winner,
              incoming: toAppliedState(entry),
              current: current as AppliedState,
              recordedAt: this.clock()
            }
          }
          if (winner === 'incoming') {
            states[mapKey] = toAppliedState(entry)
            streamApplied += 1
            if (await this.runHook(stream, { entry, winner: true, ...(current !== undefined ? { previous: current } : {}) })) {
              hookFailures += 1
            }
          } else if (race && current !== undefined) {
            if (await this.runHook(stream, { entry, winner: false, previous: current })) hookFailures += 1
          }
        }
        applied += streamApplied
        conflictsSeen += streamConflicts
        conflictsDropped += streamDropped
        perStream.push({
          stream,
          received: records.length,
          applied: streamApplied,
          conflicts: streamConflicts,
          conflictsDropped: streamDropped
        })
      }
      const changed = applied > 0 || conflictsSeen > 0
      this.doc = { v: 1, states, conflicts }
      if (changed) await this.file().write(this.doc)
      return { applied, conflicts: conflictsSeen, conflictsDropped, hookFailures, appliedThrough, perStream }
    })
  }

  /** Run a hook; a throwing writer never breaks the merge (it is logged). */
  private async runHook(stream: string, delta: AppliedDelta): Promise<boolean> {
    if (this.applyHook === undefined) return false
    try {
      await this.applyHook(stream, delta)
      return false
    } catch (error) {
      // The merge is already decided; the failure is the writer's, surfaced
      // loudly and counted, never swallowed and never allowed to corrupt state.
      console.warn('[syncJournal] apply hook failed', {
        stream,
        key: delta.entry.key,
        winner: delta.winner,
        error: error instanceof Error ? error.message : String(error)
      })
      return true
    }
  }

  /** The LWW winner for (stream, key), or undefined. */
  async appliedState(stream: string, key: string): Promise<AppliedState | undefined> {
    await this.ensureLoaded()
    const state = (this.doc as MergeDoc).states[stateKey(stream, key)]
    return state === undefined ? undefined : { ...state }
  }

  /** The retained conflict for (stream, key), or undefined. */
  async conflict(stream: string, key: string): Promise<ConflictRecord | undefined> {
    await this.ensureLoaded()
    const record = (this.doc as MergeDoc).conflicts[stateKey(stream, key)]
    return record === undefined ? undefined : { ...record }
  }

  /** Every retained conflict, sorted by (stream, key) - deterministic for surfaces. */
  async conflictList(): Promise<ReadonlyArray<ConflictRecord>> {
    await this.ensureLoaded()
    return Object.values((this.doc as MergeDoc).conflicts)
      .map((record) => ({ ...record }))
      .sort((a, b) => (a.stream === b.stream ? (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) : a.stream < b.stream ? -1 : 1))
  }

  /** The materialized value a feature store would read: put payload, or undefined for a tombstone. */
  async materialized(stream: string, key: string): Promise<JsonValue | undefined> {
    const state = await this.appliedState(stream, key)
    if (state === undefined) return undefined
    return state.op === 'put' ? state.payload : undefined
  }

  /** One-glance health: how many keys and conflicts this device holds. */
  async snapshot(): Promise<{ states: number; conflicts: number }> {
    await this.ensureLoaded()
    const doc = this.doc as MergeDoc
    return { states: Object.keys(doc.states).length, conflicts: Object.keys(doc.conflicts).length }
  }

  private enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}
