/**
 * SelfImpulse — group-committed durable appends.
 *
 * Every durable append is a write followed by an fsync, and an fsync is the
 * expensive part (a platter flush, not a memcpy). When N appends arrive while
 * one fsync is already in flight, paying N writes + N fsyncs is pure waste:
 * the kernel will flush all of them together anyway. `GroupCommitLog` is the
 * coalescing primitive that fixes this:
 *
 * - `append(bytes)` assigns the byte offset SYNCHRONOUSLY (so callers can
 *   record it in an index before the write lands), queues the bytes, and
 *   returns a promise that resolves only after a write containing those bytes
 *   has been fsynced.
 * - One drain loop owns the file: it concatenates everything queued at drain
 *   time into a single write, fsyncs once, and resolves every append in that
 *   batch. Concurrent appends therefore ride one write + one fsync
 *   (group commit), while every individual promise still means "my bytes are
 *   durable".
 * - `append(bytes, { durable: false })` resolves after the write, without
 *   demanding an fsync. Such appends are flushed by the next durable append,
 *   by `sync()`, or by the optional idle timer (`flushIntervalMs`).
 * - The first I/O failure poisons the log: every queued append is rejected
 *   with the same typed error and every later append rejects immediately.
 *   Nothing after a failed write may pretend to be durable.
 *
 * The caller owns the file handle and its position; the log never seeks or
 * truncates. `close()` stops the timer, drains everything and marks the log
 * closed.
 *
 * Public surface: `GroupCommitLog`, `GroupCommitOptions`, `GroupCommitStats`.
 */
import type { FileHandle } from 'node:fs/promises'
import { SelfImpulseError } from '@shared/sovereign'
import { storageWriteError } from '../sovereign-support/fs-utils'
import type { Scheduler, TimerCancel } from './scheduler'
import { resolveScheduler } from './scheduler'

/** Tuning for one `GroupCommitLog`. */
export interface GroupCommitOptions {
  /** Bytes of non-durable data that force an eager write (default 64 KiB). */
  flushBytes?: number
  /** Idle flush interval for non-durable data in ms; 0 disables (default 0). */
  flushIntervalMs?: number
  /** Injectable time (tests drive the idle flush deterministically). */
  scheduler?: Scheduler
}

/** Observable syscall counters of one log. */
export interface GroupCommitStats {
  /** write syscall batches issued. */
  writes: number
  /** fsync calls issued. */
  fsyncs: number
  /** Appends resolved so far (durable or not). */
  resolved: number
  /** Payload bytes written. */
  bytesWritten: number
}

interface PendingAppend {
  readonly bytes: Buffer
  readonly offset: number
  readonly durable: boolean
  resolve(): void
  reject(error: Error): void
}

/** Write the whole buffer at `position`, tolerating short writes. */
async function writeFully(handle: FileHandle, data: Uint8Array, position: number): Promise<void> {
  let written = 0
  while (written < data.length) {
    const { bytesWritten } = await handle.write(data, written, data.length - written, position + written)
    if (bytesWritten <= 0) {
      throw new Error(`write made no progress at offset ${position + written}`)
    }
    written += bytesWritten
  }
}

/**
 * A coalescing durable appender over one open file handle. Single-writer by
 * construction: all appends go through one drain loop.
 */
export class GroupCommitLog {
  private readonly handle: FileHandle
  private readonly scheduler: Scheduler
  private readonly flushBytes: number
  private readonly flushIntervalMs: number

  private pending: PendingAppend[] = []
  private queuedBytes = 0
  private awaitingFsync: PendingAppend[] = []
  private writeOffset: number
  private draining: Promise<void> | null = null
  private scheduled = false
  private timer: TimerCancel | null = null
  private failure: Error | null = null
  private closed = false
  private counters: GroupCommitStats = { writes: 0, fsyncs: 0, resolved: 0, bytesWritten: 0 }

  /**
   * @param handle an open writable file handle owned by the caller.
   * @param startOffset the file offset of the first appended byte.
   */
  constructor(handle: FileHandle, startOffset: number, options: GroupCommitOptions = {}) {
    if (handle === null || typeof handle !== 'object' || typeof handle.write !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'GroupCommitLog requires an open file handle')
    }
    if (!Number.isSafeInteger(startOffset) || startOffset < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'GroupCommitLog startOffset must be a non-negative integer', {
        details: { startOffset }
      })
    }
    this.handle = handle
    this.writeOffset = startOffset
    this.scheduler = resolveScheduler(options.scheduler)
    this.flushBytes = options.flushBytes ?? 64 * 1024
    this.flushIntervalMs = options.flushIntervalMs ?? 0
    if (!Number.isSafeInteger(this.flushBytes) || this.flushBytes <= 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'GroupCommitLog flushBytes must be a positive integer')
    }
    if (!Number.isFinite(this.flushIntervalMs) || this.flushIntervalMs < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'GroupCommitLog flushIntervalMs must be a non-negative number')
    }
  }

  /**
   * Queue `bytes` for writing. The offset is assigned synchronously; the
   * returned promise resolves once the bytes are written (and fsynced when
   * `durable` is true, the default) and rejects with the poisoning error if
   * any earlier write failed.
   */
  append(bytes: Uint8Array, options: { durable?: boolean } = {}): Promise<number> {
    if (this.failure !== null) return Promise.reject(this.failure)
    if (this.closed) {
      return Promise.reject(new SelfImpulseError('INVALID_INPUT', 'GroupCommitLog is closed'))
    }
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'GroupCommitLog.append requires a non-empty Uint8Array')
    }
    const durable = options.durable ?? true
    const offset = this.writeOffset + this.queuedBytes
    const chunk = Buffer.from(bytes)
    let resolve!: () => void
    let reject!: (error: Error) => void
    const done = new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
    this.pending.push({ bytes: chunk, offset, durable, resolve, reject })
    this.queuedBytes += chunk.length
    if (durable || this.flushIntervalMs <= 0 || this.queuedBytes >= this.flushBytes) {
      // Defer the pump by one microtask so every append issued in the same
      // synchronous turn joins the same write + fsync batch.
      this.schedule()
    } else {
      this.armTimer()
    }
    return done.then(() => offset)
  }

  /**
   * Resolve once every append queued so far is written and fsynced. New
   * appends made while waiting are included too (quiescence, not a snapshot).
   */
  async sync(): Promise<void> {
    for (;;) {
      await this.kick()
      if (this.pending.length === 0 && this.awaitingFsync.length === 0) return
    }
  }

  /** The offset the next appended byte will land at (including queued bytes). */
  get logicalOffset(): number {
    return this.writeOffset + this.queuedBytes
  }

  /** Bytes queued but not yet written. */
  get pendingBytes(): number {
    return this.queuedBytes
  }

  /** Bytes written at least once (no fsync guarantee). */
  get durableOffset(): number {
    return this.writeOffset
  }

  get isClosed(): boolean {
    return this.closed
  }

  get isPoisoned(): boolean {
    return this.failure !== null
  }

  /** A copy of the syscall counters. */
  stats(): GroupCommitStats {
    return { ...this.counters }
  }

  /** Stop the timer, drain everything, mark closed. The handle stays open. */
  async close(): Promise<void> {
    if (this.closed) return
    this.cancelTimer()
    try {
      await this.sync()
    } finally {
      this.closed = true
    }
  }

  // -- internals ------------------------------------------------------------

  /** Queue one pump start for the next microtask (coalesced). */
  private schedule(): void {
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      void this.kick().catch(() => undefined)
    })
  }

  /** Start (or join) the drain loop. */
  private kick(): Promise<void> {
    if (this.failure !== null) return Promise.reject(this.failure)
    if (this.draining === null) {
      this.draining = this.pump().finally(() => {
        this.draining = null
        // An append can land between the pump's final check and this
        // callback; it must never be stranded behind a dying drain.
        if (this.pending.length > 0 || this.awaitingFsync.length > 0) {
          this.schedule()
        }
      })
    }
    return this.draining
  }

  /** One drain loop iteration: keep writing the queue, then fsync once. */
  private async pump(): Promise<void> {
    for (;;) {
      if (this.pending.length > 0) {
        const batch = this.pending
        this.pending = []
        this.queuedBytes = 0
        const blob = batch.length === 1 ? batch[0].bytes : Buffer.concat(batch.map((item) => item.bytes))
        const start = this.writeOffset
        try {
          await writeFully(this.handle, blob, start)
        } catch (cause) {
          const failure = storageWriteError(`group-commit write failed at offset ${start}`, cause)
          this.poison(failure, batch)
          throw failure
        }
        this.writeOffset += blob.length
        this.counters.writes += 1
        this.counters.bytesWritten += blob.length
        for (const item of batch) {
          if (item.durable) this.awaitingFsync.push(item)
          else {
            this.counters.resolved += 1
            item.resolve()
          }
        }
        // Appends that landed during the write join the same fsync below.
        if (this.pending.length > 0) continue
      }
      if (this.awaitingFsync.length > 0) {
        const durable = this.awaitingFsync
        this.awaitingFsync = []
        try {
          await this.handle.sync()
        } catch (cause) {
          const failure = storageWriteError('group-commit fsync failed', cause)
          this.poison(failure, durable)
          throw failure
        }
        this.counters.fsyncs += 1
        for (const item of durable) {
          this.counters.resolved += 1
          item.resolve()
        }
      }
      if (this.pending.length === 0 && this.awaitingFsync.length === 0) return
    }
  }

  /** Fail the log once: reject everything outstanding, poison the future. */
  private poison(error: Error, failed: readonly PendingAppend[]): void {
    this.failure = error
    this.cancelTimer()
    for (const item of failed) item.reject(error)
    for (const item of this.pending) item.reject(error)
    this.pending = []
    this.queuedBytes = 0
    for (const item of this.awaitingFsync) item.reject(error)
    this.awaitingFsync = []
  }

  private armTimer(): void {
    if (this.flushIntervalMs <= 0 || this.timer !== null) return
    this.timer = this.scheduler.setTimeout(() => {
      this.timer = null
      void this.kick().catch(() => undefined)
    }, this.flushIntervalMs)
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.timer()
      this.timer = null
    }
  }
}
