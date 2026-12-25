/**
 * SelfImpulse — atomic versioned JSON documents.
 *
 * `AtomicJsonFile` is the persistence primitive for every preference-style
 * store in the main process (policy rule sets, key registries, chain head
 * caches, model catalog overrides). The on-disk format is an envelope, not a
 * bare document:
 *
 * ```json
 * {
 *   "siVersion": 1,
 *   "savedAt": "2026-01-01T00:00:00.000Z",
 *   "value": { …the document… }
 * }
 * ```
 *
 * Properties:
 *
 * - **Atomic writes** — the new text is written to a temp file in the same
 *   directory, fsync'd, renamed over the target, and the directory is
 *   fsync'd. Readers see either the old or the new document, never a torn
 *   file, and a crash mid-write leaves the previous document intact.
 * - **Version stamp** — `siVersion` identifies the envelope format; a file
 *   stamped with an unknown version is treated as corrupt, not guessed at.
 * - **Validated reads** — every read of an existing file passes the raw
 *   value through the caller's `validate` hook, so a document that drifted
 *   from its contract is caught at the boundary, not deep in a consumer.
 * - **Corruption quarantine** — a file that fails to parse, carries the
 *   wrong envelope, or fails validation is moved into a `.quarantine/`
 *   sidecar directory (evidence preserved) and `fallback()` — a real,
 *   empty-but-valid state — takes its place. The store then behaves as if
 *   the file never existed: reads return the fallback, the next write
 *   recreates a clean document.
 * - **Serialized mutations** — `mutate` runs read-modify-write cycles under
 *   the file's own promise chain, so concurrent mutators in one process
 *   never lose an update.
 *
 * The class is single-writer per file per process by design (the Electron
 * main process); cross-process coordination is out of scope.
 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { SelfImpulseError, stableStringify } from './contracts'
import {
  SI_FILE_VERSION,
  assertJsonSafe,
  assertNonEmptyString,
  atomicWriteFile,
  isNodeError,
  isRecord,
  nowIso,
  quarantineFile,
  storageWriteError
} from './fs-utils'

/** The on-disk envelope written around every persisted document. */
interface JsonEnvelope {
  siVersion: number
  savedAt: string
  value: unknown
}

/**
 * A JSON document persisted atomically and validated on every read.
 *
 * Construct one per file with a `validate` hook that either returns the
 * parsed, trusted value or throws (typically a `SelfImpulseError` with
 * `INVALID_INPUT`), and a `fallback` that produces the document's real
 * initial state — never a placeholder.
 */
export class AtomicJsonFile<T> {
  private readonly filePath: string
  private readonly validate: (raw: unknown) => T
  private readonly fallback: () => T

  /** The last value read or written; `null` until the first successful read. */
  private cache: T | null = null
  /** Distinguishes "never read" from a cached `null` value. */
  private haveCache = false
  /** Promise chain serializing write/mutate cycles within this process. */
  private chain: Promise<void> = Promise.resolve()

  constructor(filePath: string, validate: (raw: unknown) => T, fallback: () => T) {
    this.filePath = assertNonEmptyString(filePath, 'filePath')
    if (typeof validate !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'validate must be a function')
    }
    if (typeof fallback !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'fallback must be a function')
    }
    this.validate = validate
    this.fallback = fallback
  }

  /**
   * Read the document.
   *
   * - Missing file → `fallback()` (a real empty state, not an error); the
   *   fallback becomes the cached value without touching disk.
   * - Existing file → parsed, envelope-checked and validated. Any failure
   *   (bad JSON, wrong `siVersion`, failed validation) quarantines the file
   *   and returns `fallback()`.
   * - Other I/O errors (permissions, hardware) wrap into
   *   `STORAGE_WRITE_FAILED` and propagate.
   *
   * A previously read or written value is served from the in-memory cache.
   */
  async read(): Promise<T> {
    if (this.haveCache) {
      return this.cache as T
    }
    let text: string
    try {
      text = await readFile(this.filePath, 'utf8')
    } catch (e) {
      if (isNodeError(e, 'ENOENT')) {
        return this.adoptFallback()
      }
      throw storageWriteError(`read failed for ${basename(this.filePath)}`, e)
    }
    try {
      const envelope = JSON.parse(text) as unknown
      if (
        !isRecord(envelope) ||
        envelope.siVersion !== SI_FILE_VERSION ||
        typeof envelope.savedAt !== 'string' ||
        !('value' in envelope)
      ) {
        throw new Error('malformed envelope')
      }
      const value = this.validate(envelope.value)
      this.cache = value
      this.haveCache = true
      return value
    } catch {
      // Corrupt, foreign, or contract-violating: preserve the evidence,
      // degrade to the fallback state. The next write recreates a clean file.
      await quarantineFile(this.filePath)
      return this.adoptFallback()
    }
  }

  /**
   * Atomically replace the document with `value`.
   *
   * The value is JSON-safety checked and round-trip validated (the exact
   * bytes that will be read back are passed through `validate`) *before*
   * anything touches disk, so an invalid value never replaces a good file.
   * On success the cache is refreshed with the validated value.
   */
  async write(value: T): Promise<void> {
    return this.enqueue(() => this.writeLocked(value))
  }

  /**
   * Read-modify-write under the file's own serialization: `fn` receives the
   * latest committed value and its result is written atomically. Returns
   * the new value. Concurrent mutators are queued, each seeing the previous
   * one's result — no lost updates.
   */
  async mutate(fn: (current: T) => T): Promise<T> {
    if (typeof fn !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'mutate requires a function')
    }
    return this.enqueue(async () => {
      const current = await this.read()
      const next = fn(current)
      await this.writeLocked(next)
      return next
    })
  }

  /**
   * The most recently read or written value, or `null` before the first
   * successful read/write. This is an in-process cache view — it does not
   * consult disk and never fails.
   */
  cached(): T | null {
    return this.haveCache ? this.cache : null
  }

  /**
   * The write half of the contract. Must only be called while holding the
   * serialization chain (via `enqueue`) so that write/mutate cycles are
   * strictly ordered.
   */
  private async writeLocked(value: T): Promise<void> {
    const envelope: JsonEnvelope = {
      siVersion: SI_FILE_VERSION,
      savedAt: nowIso(),
      value
    }
    assertJsonSafe(envelope, 'value')
    const text = stableStringify(envelope, 2)
    // Validate the exact bytes that a future read would see; a value that
    // cannot survive its own round trip must not replace a good document.
    const roundTrip = JSON.parse(text) as JsonEnvelope
    const validated = this.validate(roundTrip.value)
    await atomicWriteFile(this.filePath, text)
    this.cache = validated
    this.haveCache = true
  }

  /** Cache and return the fallback document (missing or quarantined file). */
  private adoptFallback(): T {
    const value = this.fallback()
    this.cache = value
    this.haveCache = true
    return value
  }

  /**
   * Run `fn` exclusively with respect to other `write`/`mutate` calls.
   * Failures propagate to the caller while the chain itself never rejects,
   * so a failed write never poisons later ones.
   */
  private enqueue<R>(fn: () => Promise<R>): Promise<R> {
    const run = this.chain.then(fn)
    this.chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}
