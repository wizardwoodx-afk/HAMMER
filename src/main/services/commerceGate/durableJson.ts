/**
 * A small durable JSON document with a serialized read-modify-write chain.
 *
 * Every mutable store in this service (merchant allowlist, category caps,
 * holds) is one JSON document that must survive a restart and must never be
 * half-written: `update` runs its mutator inside a promise tail, writes the
 * whole next value through the app's crash-safe atomic writer, and only then
 * swaps the in-memory value - a failed write leaves the previous value visible
 * and loadable. A mutator that throws (a typed refusal) writes nothing.
 *
 * A file that exists but cannot be parsed is quarantined by the app's reader
 * (`readJsonTolerant`) and the store starts from its fallback: for every store
 * here the fallback is the fail-closed state (no merchants -> every host
 * denies, no caps -> uncapped is the state the person had, no holds -> nothing
 * resolves). The corrupted bytes are preserved beside the file, never lost.
 */
import { readJsonTolerant, atomicWriteJson } from '../../util'
import type { CommerceGateLogger } from './ports'

export interface DurableJsonDocumentOptions<T> {
  readonly file: string
  /** Fresh fail-closed value when the file is missing or was quarantined. */
  readonly fallback: () => T
  /** Re-validate a parsed document; corrupt entries are dropped here. */
  readonly sanitize?: (value: unknown) => T
  readonly logger?: CommerceGateLogger
  readonly label?: string
}

export class DurableJsonDocument<T> {
  private readonly file: string
  private readonly fallback: () => T
  private readonly sanitize?: (value: unknown) => T
  private readonly logger?: CommerceGateLogger
  private readonly label: string
  private value: T | undefined
  private loading: Promise<T> | undefined
  private tail: Promise<unknown> = Promise.resolve()

  constructor(opts: DurableJsonDocumentOptions<T>) {
    this.file = opts.file
    this.fallback = opts.fallback
    this.sanitize = opts.sanitize
    this.logger = opts.logger
    this.label = opts.label ?? 'document'
  }

  /** The document path (test seam for tamper scenarios). */
  get path(): string {
    return this.file
  }

  /** Load once; later calls share the same promise and the cached value. */
  read(): Promise<T> {
    if (this.value !== undefined) return Promise.resolve(this.value)
    this.loading ??= readJsonTolerant<unknown>(this.file, this.fallback()).then((raw) => {
      const value = this.sanitize !== undefined ? this.sanitize(raw) : (raw as T)
      this.value = value
      return value
    })
    return this.loading
  }

  /** The value read() already resolved (fallback before the first load). */
  current(): T {
    return this.value ?? this.fallback()
  }

  /**
   * Serialized read-modify-write: the mutator sees the freshest value, its
   * result is durably written, and only then is it visible. A throwing mutator
   * refuses the update and leaves the document untouched.
   */
  update(mutate: (current: T) => T): Promise<T> {
    const job = async (): Promise<T> => {
      const current = await this.read()
      const next = mutate(current)
      try {
        await atomicWriteJson(this.file, next)
      } catch (error) {
        this.logger?.error(`${this.label}: failed to persist document`, {
          file: this.file,
          error: error instanceof Error ? error.message : String(error)
        })
        throw error
      }
      this.value = next
      return next
    }
    const run = this.tail.then(job, job)
    this.tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}
