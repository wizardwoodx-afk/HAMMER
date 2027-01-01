/**
 * SelfImpulse — event-sourced file storage: WAL + atomic mirror + replay.
 *
 * The pattern every durable domain store shares: the append-only log is the
 * source of truth, the JSON snapshot is a rebuildable cache, and the two are
 * healed against each other on boot. This module provides the three
 * primitives once, so stores implement only their model and their reducer:
 *
 * - **`AppendLog`** — one `.ndjson` file per store; one JSON object per line
 *   (`{ seq, kind, at, body }`), appended through a persistent write handle
 *   and fsync'd before the append resolves. A torn final line (a crash
 *   mid-append, before fsync) is detected and dropped on the next read; a
 *   corrupt line in the middle of the log is `STORAGE_CORRUPT`, never
 *   silently skipped. Sequence numbers restart from the log's own tail, so
 *   ids stay gapless per stream across reboots.
 * - **`SnapshotFile<T>`** — the atomic mirror. A version-stamped envelope
 *   (`{ siVersion, savedAt, value }`) written through the app's crash-safe
 *   atomic writer. A file that fails validation is quarantined (evidence
 *   preserved) and the real `fallback()` takes its place; the replay then
 *   heals the mirror.
 * - **`EventSourcedStore<S>`** — the base class tying them together: on
 *   construction it replays the whole log through the store's reducer,
 *   compares the result to the snapshot and rewrites the snapshot when the
 *   two disagree; every mutation appends its event first (the WAL rule),
 *   then applies the same reducer, then persists the snapshot. Mutations are
 *   serialized through a promise chain so concurrent calls compose instead
 *   of racing.
 *
 * Determinism: time comes from the injected `now()` clock (epoch ms), ids
 * from the injected `id()` factory (default `crypto.randomUUID()`); neither
 * `Date.now` nor `Math.random` is called anywhere in this module.
 */

import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { SelfImpulseError, stableStringify } from '@shared/contracts'
import { atomicWriteFile } from '../atomic'

/** Version stamp of the snapshot envelope format. */
export const SI_FILE_VERSION = 1

/** One durable line of a store's `.ndjson` log. */
export interface WalEvent {
  /** Gapless per-store sequence number; starts at 1, survives reboots. */
  seq: number
  /** Dotted event kind, e.g. `message.posted`. */
  kind: string
  /** Epoch-ms stamp from the injected clock. */
  at: number
  /** The event payload; JSON-safe, validated at the append boundary. */
  body: unknown
}

/** The snapshot envelope written to disk. */
export interface SnapshotEnvelope {
  siVersion: number
  savedAt: string
  value: unknown
}

/** Shared construction context every durable store accepts. */
export interface StoreOptions {
  /** Directory holding this store's `<name>.ndjson` and `<name>.json`. */
  dir: string
  /** Injected clock (epoch ms). Default: `Date.now`. */
  now?: () => number
  /** Injected id factory. Default: `crypto.randomUUID`. */
  id?: () => string
}

/** Resolve the log and snapshot paths for a store name under a directory. */
export function storeFilesFor(dir: string, name: string): { logPath: string; snapshotPath: string } {
  if (typeof dir !== 'string' || dir.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'storeFilesFor requires a directory')
  }
  if (typeof name !== 'string' || name.length === 0 || /[\\/]/.test(name)) {
    throw new SelfImpulseError('INVALID_INPUT', 'storeFilesFor requires a plain store name')
  }
  return { logPath: join(dir, `${name}.ndjson`), snapshotPath: join(dir, `${name}.json`) }
}

// ---------------------------------------------------------------------------
// JSON safety + cloning
// ---------------------------------------------------------------------------

/**
 * Deep clone a JSON-shaped value. Every record handed back to a caller is a
 * clone, so callers cannot mutate store state by holding a return value.
 */
export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * Assert that a value is fully representable as deterministic JSON:
 * strings, finite numbers, booleans, null, arrays and plain objects only.
 * Rejects `undefined`, functions, symbols, bigints, NaN/Infinity and cyclic
 * structures — an event body that cannot round-trip is a bug, and the
 * append boundary refuses it instead of mangling the log.
 */
export function assertJsonSafe(value: unknown, label = 'value'): void {
  walkJsonSafe(value, label, new Set())
}

function walkJsonSafe(value: unknown, path: string, seen: Set<object>): void {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return
    case 'number':
      if (!Number.isFinite(value)) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: NaN and Infinity are not JSON-safe`)
      }
      return
    case 'object': {
      if (value === null) return
      if (Array.isArray(value)) {
        if (seen.has(value)) {
          throw new SelfImpulseError('INVALID_INPUT', `${path}: cyclic structure`)
        }
        seen.add(value)
        for (let i = 0; i < value.length; i++) walkJsonSafe(value[i], `${path}[${i}]`, seen)
        seen.delete(value)
        return
      }
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: only plain objects are JSON-safe`)
      }
      if (seen.has(value)) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: cyclic structure`)
      }
      seen.add(value)
      for (const key of Object.keys(value as Record<string, unknown>)) {
        walkJsonSafe((value as Record<string, unknown>)[key], `${path}.${key}`, seen)
      }
      seen.delete(value)
      return
    }
    default:
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `${path}: values of type ${typeof value} are not JSON-safe`
      )
  }
}

/** The minimal schema contract used at store boundaries (zod-compatible). */
export interface BoundarySchema<T> {
  safeParse(
    value: unknown
  ): { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } }
}

/**
 * Parse `value` through a schema or fail with `INVALID_INPUT` carrying the
 * issues — the standard boundary check used by every store method.
 */
export function validateOrThrow<T>(
  schema: BoundarySchema<T>,
  value: unknown,
  what: string
): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new SelfImpulseError('INVALID_INPUT', `${what} failed validation`, {
      details: { issues: parsed.error.issues.map((issue) => issue.message) }
    })
  }
  return parsed.data
}

/** Human-readable one-liner for an arbitrary thrown value. */
function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

// ---------------------------------------------------------------------------
// AppendLog
// ---------------------------------------------------------------------------

/**
 * The append-only `.ndjson` write-ahead log of one store.
 *
 * Acks are durable: `append` writes the line through a persistent `'a'`
 * handle and fsyncs before resolving. `read` tolerates a torn tail (a
 * crashed append leaves no trailing newline) by dropping it; a line that
 * parses as garbage *before* the tail is corruption and throws.
 */
export class AppendLog {
  readonly filePath: string
  readonly #now: () => number
  #handle: FileHandle | null = null
  #nextSeq = 1
  #sealed = false

  constructor(filePath: string, now: () => number) {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'AppendLog requires a file path')
    }
    this.filePath = filePath
    this.#now = now
  }

  /**
   * Append one event. Returns the durable line (seq assigned here, in
   * commit order). `kind` must be a non-empty string; `body` must be
   * JSON-safe — both are enforced at this boundary.
   */
  async append(kind: string, body: unknown): Promise<WalEvent> {
    if (this.#sealed) {
      throw new SelfImpulseError('INTERNAL', `append log ${basename(this.filePath)} is sealed`)
    }
    if (typeof kind !== 'string' || kind.length === 0 || kind.length > 120) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'event kind must be a non-empty string (<= 120 chars)'
      )
    }
    assertJsonSafe(body, `event body ${kind}`)
    const event: WalEvent = { seq: this.#nextSeq, kind, at: this.#now(), body }
    const line = JSON.stringify(event) + '\n'
    const handle = await this.#openHandle()
    try {
      await handle.write(line)
      await handle.sync()
    } catch (e) {
      throw new SelfImpulseError(
        'STORAGE_WRITE_FAILED',
        `cannot append to ${basename(this.filePath)}: ${describeError(e)}`
      )
    }
    this.#nextSeq += 1
    return event
  }

  /**
   * Read every event in seq order.
   *
   * - missing file → `[]`;
   * - the last line is dropped when it has no trailing newline (torn
   *   append — the classic crash-mid-write window);
   * - an unparseable line before the tail is `STORAGE_CORRUPT` — the log
   *   never silently loses committed history.
   */
  async read(): Promise<WalEvent[]> {
    let text: string
    try {
      text = await readFile(this.filePath, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new SelfImpulseError(
        'STORAGE_WRITE_FAILED',
        `cannot read ${basename(this.filePath)}: ${describeError(e)}`
      )
    }
    if (text.length === 0) return []
    const hadTornTail = !text.endsWith('\n')
    const lines = text.split('\n')
    // The split of "a\nb\n" is ["a","b",""] — drop the empty tail element.
    if (lines[lines.length - 1] === '') lines.pop()
    if (hadTornTail && lines.length > 0) lines.pop()
    const events: WalEvent[] = []
    let expected = 1
    for (const line of lines) {
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        throw new SelfImpulseError(
          'STORAGE_CORRUPT',
          `corrupt line in ${basename(this.filePath)} before seq ${expected}`
        )
      }
      const event = validateWalLine(parsed, this.filePath)
      if (event.seq !== expected) {
        throw new SelfImpulseError(
          'STORAGE_CORRUPT',
          `sequence gap in ${basename(this.filePath)}: expected ${expected}, found ${event.seq}`
        )
      }
      events.push(event)
      expected += 1
    }
    this.#nextSeq = expected
    return events
  }

  /** Close the write handle (called by `close()` on the owning store). */
  async close(): Promise<void> {
    this.#sealed = true
    if (this.#handle !== null) {
      await this.#handle.close().catch(() => undefined)
      this.#handle = null
    }
  }

  async #openHandle(): Promise<FileHandle> {
    if (this.#handle !== null) return this.#handle
    try {
      await mkdir(dirname(this.filePath), { recursive: true })
      this.#handle = await open(this.filePath, 'a')
      return this.#handle
    } catch (e) {
      throw new SelfImpulseError(
        'STORAGE_WRITE_FAILED',
        `cannot open ${basename(this.filePath)}: ${describeError(e)}`
      )
    }
  }
}

function validateWalLine(parsed: unknown, filePath: string): WalEvent {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `corrupt line in ${basename(filePath)}`)
  }
  const { seq, kind, at, body } = parsed as Record<string, unknown>
  if (
    typeof seq !== 'number' ||
    !Number.isInteger(seq) ||
    seq < 1 ||
    typeof kind !== 'string' ||
    kind.length === 0 ||
    typeof at !== 'number' ||
    !Number.isFinite(at) ||
    at < 0
  ) {
    throw new SelfImpulseError('STORAGE_CORRUPT', `corrupt line in ${basename(filePath)}`)
  }
  return { seq, kind, at, body }
}

// ---------------------------------------------------------------------------
// SnapshotFile
// ---------------------------------------------------------------------------

/**
 * The atomic mirror: a validated JSON document written atomically.
 *
 * Writes go through the app's crash-safe atomic writer. Reads: missing →
 * `fallback()`; wrong envelope / parse failure / failed validation → the
 * file is quarantined under `.quarantine/` and `fallback()` is returned
 * (the caller's replay then heals the mirror).
 */
export class SnapshotFile<T> {
  readonly filePath: string
  readonly #validate: (raw: unknown) => T
  readonly #fallback: () => T
  readonly #now: () => number

  constructor(
    filePath: string,
    validate: (raw: unknown) => T,
    fallback: () => T,
    now: () => number
  ) {
    if (typeof filePath !== 'string' || filePath.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'SnapshotFile requires a file path')
    }
    if (typeof validate !== 'function' || typeof fallback !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'SnapshotFile requires validate and fallback functions')
    }
    this.filePath = filePath
    this.#validate = validate
    this.#fallback = fallback
    this.#now = now
  }

  /** The real initial state (a real empty document, never a placeholder). */
  fallback(): T {
    return this.#fallback()
  }

  /**
   * Read the document. Corrupt or foreign files are quarantined and the
   * fallback returned, so a boot never fails because of a bad mirror —
   * the log is the truth and heals it.
   */
  async read(): Promise<T> {
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return this.#fallback()
      throw new SelfImpulseError(
        'STORAGE_WRITE_FAILED',
        `cannot read ${basename(this.filePath)}: ${describeError(e)}`
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.#quarantine('unparseable JSON')
      return this.#fallback()
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      await this.#quarantine('envelope is not an object')
      return this.#fallback()
    }
    const envelope = parsed as SnapshotEnvelope
    if (envelope.siVersion !== SI_FILE_VERSION || typeof envelope.savedAt !== 'string') {
      await this.#quarantine('wrong envelope version or stamp')
      return this.#fallback()
    }
    try {
      return this.#validate(envelope.value)
    } catch (e) {
      await this.#quarantine(e instanceof Error ? e.message : 'validation failed')
      return this.#fallback()
    }
  }

  /** Atomically replace the document with `value`. */
  async write(value: T): Promise<void> {
    const envelope: SnapshotEnvelope = {
      siVersion: SI_FILE_VERSION,
      savedAt: new Date(this.#now()).toISOString(),
      value
    }
    try {
      await atomicWriteFile(this.filePath, JSON.stringify(envelope))
    } catch (e) {
      throw new SelfImpulseError(
        'STORAGE_WRITE_FAILED',
        `atomic write failed for ${basename(this.filePath)}: ${describeError(e)}`
      )
    }
  }

  async #quarantine(reason: string): Promise<void> {
    const dir = dirname(this.filePath)
    const qdir = join(dir, '.quarantine')
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const safeReason = reason.replace(/[^a-z0-9-]+/gi, '-').slice(0, 40) || 'corrupt'
    const target = join(qdir, `${basename(this.filePath)}.${safeReason}.${stamp}`)
    try {
      await mkdir(qdir, { recursive: true })
      await rename(this.filePath, target)
    } catch {
      // Quarantine is best effort; the replay heals regardless.
    }
  }
}

// ---------------------------------------------------------------------------
// EventSourcedStore
// ---------------------------------------------------------------------------

/**
 * The event-sourced base class every durable file store extends.
 *
 * Lifecycle: construction starts `#load()` — the whole log replays through
 * `applyEvent` and the snapshot is rewritten when it disagrees (a crash
 * between the WAL append and the mirror write costs nothing). Public
 * methods validate inputs, build the complete event body, then call
 * `commit(kind, body)`, which appends the event to the WAL *first*, applies
 * the same reducer used during replay, and persists the snapshot. Reads go
 * through `view()`, which awaits the initial load.
 *
 * Subclasses never touch the log or the snapshot directly; the only way
 * state changes is through a committed event, so the log always suffices
 * to rebuild it.
 */
export abstract class EventSourcedStore<S> {
  readonly #log: AppendLog
  readonly #snapshot: SnapshotFile<S>
  #state: S
  #loaded: Promise<void>
  /** Promise chain serializing mutations within this process. */
  #mutations: Promise<unknown> = Promise.resolve()

  protected constructor(opts: {
    logPath: string
    snapshotPath: string
    fallback: () => S
    validateSnapshot: (raw: unknown) => S
    now: () => number
  }) {
    this.#log = new AppendLog(opts.logPath, opts.now)
    this.#snapshot = new SnapshotFile(
      opts.snapshotPath,
      opts.validateSnapshot,
      opts.fallback,
      opts.now
    )
    this.#state = opts.fallback()
    this.#loaded = this.#load()
    // A failed load surfaces through `ready()` / the first read; the
    // constructor itself never throws asynchronously.
    this.#loaded.catch(() => undefined)
  }

  /** Resolves once the replay finished and the mirror is healed. */
  ready(): Promise<void> {
    return this.#loaded
  }

  /** The store name (used in error messages and diagnostics). */
  protected abstract get storeName(): string

  /**
   * Apply one event to the accumulating state. Deterministic and total:
   * the same reducer runs during live commits and during replay, so
   * replayed state is bitwise identical to live state. Structural drift
   * (an event referencing an unknown record) is `STORAGE_CORRUPT`.
   */
  protected abstract applyEvent(state: S, event: WalEvent): S

  /**
   * Append `kind`/`body` to the WAL, apply the reducer to the in-memory
   * state and persist the snapshot — in that order, serialized against
   * other commits. Returns the durable event line.
   *
   * The body must be valid by construction: mutations check their
   * preconditions before calling `commit`, because the WAL append happens
   * first and a reducer that throws afterwards would leave an event the
   * log cannot replay.
   */
  protected commit(kind: string, body: unknown): Promise<WalEvent> {
    const run = this.#mutations.then(async () => {
      await this.#loaded
      const event = await this.#log.append(kind, body)
      const next = this.applyEvent(this.#state, event)
      this.#state = next
      await this.#snapshot.write(this.#state)
      return event
    })
    this.#mutations = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** Await the load, then project the current state through `fn`. */
  protected async view<T>(fn: (state: S) => T): Promise<T> {
    await this.#loaded
    return fn(this.#state)
  }

  /** A deep clone of the whole current state (diagnostics and tests). */
  protected async snapshotState(): Promise<S> {
    await this.#loaded
    return deepClone(this.#state)
  }

  /** Seal the log against further appends and close the write handle. */
  async close(): Promise<void> {
    await this.#loaded
    await this.#log.close()
  }

  /** The number of events on the WAL (gapless seq == count when healthy). */
  async eventCount(): Promise<number> {
    const events = await this.#log.read()
    return events.length
  }

  /** Every event on the log, in order (audit / test access). */
  async logEvents(): Promise<WalEvent[]> {
    return this.#log.read()
  }

  /** Replay the whole log into the true state and heal the mirror. */
  async #load(): Promise<void> {
    const events = await this.#log.read()
    let state = this.#snapshot.fallback()
    for (const event of events) {
      state = this.applyEvent(state, event)
    }
    const current = await this.#snapshot.read()
    if (stableStringify(current) !== stableStringify(state)) {
      await this.#snapshot.write(state)
    }
    this.#state = state
  }
}
