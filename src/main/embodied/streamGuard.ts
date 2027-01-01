/**
 * streamGuard.ts - at-most-once line dispatch over an adversarial model stream.
 *
 * PURPOSE: the planner's reply arrives as a stream of deltas. A line from
 * that reply may only EVER be dispatched once - no matter what the transport
 * does. The guard consumes deltas (text + optional absolute `offset` +
 * optional `attempt` restart counter) and emits complete lines with three
 * hard guarantees, each testable with adversarial delta sequences:
 *
 *   G1  AT-MOST-ONCE: duplicate chunks, out-of-order chunks and whole-stream
 *       restarts (attempt++) can never re-run a line. Coverage is tracked by
 *       absolute character offset; anything at/below the covered watermark is
 *       a duplicate and dropped; a restart discards only the un-dispatched
 *       partial tail and re-syncs against the watermark.
 *   G2  TORN-TAIL: a reply cut at a token limit (done + truncated, or a
 *       stream that dies mid-line) never runs its partial last line - the
 *       tail is recorded, not dispatched.
 *   G3  POST-REJECT SKIP: once the consumer rejects a line (gate hard-deny or
 *       grammar failure), every later line of the SAME turn is consumed but
 *       skipped until reset() at the next turn - the remainder of an
 *       untrusted, already-diverging plan never touches the screen.
 *
 * THREAT MODEL (why this file is strict):
 *  - A misbehaving provider (retrying proxy, duplicated fan-out, crashed and
 *    restarted upstream) must not cause a UI action to run twice. A
 *    double-click on "Send payment" is not idempotent.
 *  - A hostile injection payload hidden in a partially streamed line must
 *    never execute because "we had the bytes anyway".
 *  - ReDoS / resource: no regexes over the stream at all; buffers are capped
 *    (pending-chunk count, total stream chars) and every operation is linear.
 *
 * Imports only ./contracts - zero external dependencies.
 */

import { MAX_TURN_REPLY_CHARS, type ModelStreamDelta } from './contracts'

/** A complete, exactly-once-dispatched line with its absolute offsets. */
export interface StreamGuardLine {
  readonly line: string
  /** Absolute offset of the first character of the line. */
  readonly startOffset: number
  /** Absolute offset AFTER the last character of the line (newline excluded). */
  readonly endOffset: number
}

/** Deterministic summary of one guarded stream. */
export interface StreamGuardReport {
  /** Contiguous logical-stream characters assembled (the covered prefix). */
  readonly replyChars: number
  /** True when a partial final line was dropped (never dispatched). */
  readonly tornTail: boolean
  /** Characters dropped because they re-covered already-assembled offsets. */
  readonly droppedDuplicateChars: number
  /** Complete lines consumed but NOT dispatched after a rejection. */
  readonly skippedAfterReject: number
  /** Whole-stream restarts observed (attempt counter increased). */
  readonly restarts: number
}

export interface StreamGuardFinish {
  readonly lines: readonly StreamGuardLine[]
  readonly report: StreamGuardReport
}

export interface StreamGuardOptions {
  /** Hard cap on assembled stream chars (default MAX_TURN_REPLY_CHARS). */
  readonly maxStreamChars?: number
}

/** Pending out-of-order chunks tolerated per turn. */
export const MAX_PENDING_CHUNKS = 128

/**
 * The guard itself. One instance per model turn; call reset() to reuse.
 * Deterministic: no timers, no randomness, no I/O - pure assembly logic.
 */
export class StreamGuard {
  private readonly maxStreamChars: number
  private currentAttempt = 0
  private attemptSeen = false
  /** Contiguous assembled prefix length of the logical stream. */
  private covered = 0
  /** Offset where the next (partial) line begins. */
  private lineStart = 0
  /** Partial current line: bytes [lineStart, covered). */
  private buffer = ''
  /** Out-of-order chunks waiting for their gap to fill (start -> text). */
  private readonly pending = new Map<number, string>()
  private finished = false
  private truncatedFlag = false
  private rejected = false
  private tornTail = false
  private droppedDuplicateChars = 0
  private skippedAfterReject = 0
  private restarts = 0

  constructor(opts: StreamGuardOptions = {}) {
    this.maxStreamChars = opts.maxStreamChars ?? MAX_TURN_REPLY_CHARS
  }

  /** Feed one provider delta; returns any lines that became complete now. */
  feed(delta: ModelStreamDelta): readonly StreamGuardLine[] {
    if (this.finished) return []

    // --- attempt (restart) tracking ---------------------------------------
    const attempt = delta.attempt ?? this.currentAttempt
    if (!this.attemptSeen) {
      this.currentAttempt = attempt
      this.attemptSeen = true
    } else if (attempt > this.currentAttempt) {
      // Whole-stream restart: drop ONLY the un-dispatched partial tail and
      // re-sync. Already-dispatched lines stay dispatched (at-most-once).
      this.currentAttempt = attempt
      this.pending.clear()
      this.covered = this.lineStart
      this.buffer = ''
      this.restarts++
    } else if (attempt < this.currentAttempt) {
      // Stale chunk from a dead attempt - ignore entirely.
      this.droppedDuplicateChars += delta.delta.length
      return []
    }

    // --- coverage-tracked assembly ---------------------------------------
    const start = delta.offset ?? this.covered
    let text = delta.delta
    if (start + text.length <= this.covered) {
      // Fully covered already - a duplicate or re-sent chunk. Never re-run.
      this.droppedDuplicateChars += text.length
      return []
    }
    if (start <= this.covered) {
      // Straddles the watermark - keep only the unseen suffix.
      const overlap = this.covered - start
      text = text.slice(overlap)
      this.appendCovered(text)
      // The directly appended bytes may already hold complete lines - the
      // common sequential case. Dispatch them NOW; pending chunks drain next.
      const direct = this.dispatchCompleteLines()
      const drained = this.drainPending()
      this.checkCap()
      return direct.length > 0 ? [...direct, ...drained] : drained
    }
    // Future chunk with a gap - hold it (bounded) until the gap fills.
    if (this.pending.has(start)) {
      this.droppedDuplicateChars += text.length
      return []
    }
    if (this.pending.size >= MAX_PENDING_CHUNKS) {
      this.droppedDuplicateChars += text.length
      return []
    }
    this.pending.set(start, text)
    const lines = this.drainPending()
    this.checkCap()
    return lines
  }

  /** Consumer rejected a line: skip the rest of this turn (until reset). */
  noteRejected(): void {
    this.rejected = true
  }

  /**
   * End of stream.
   *  - torn === true  -> any partial tail is DROPPED (recorded, never run).
   *  - torn === false -> a clean end: a final line without trailing newline
   *    is complete and dispatches now.
   */
  finish(opts: { torn: boolean }): StreamGuardFinish {
    const tail: StreamGuardLine[] = []
    if (!this.finished) {
      this.finished = true
      this.truncatedFlag = opts.torn
      if (opts.torn) {
        if (this.buffer.length > 0) this.tornTail = true
      } else if (this.buffer.length > 0) {
        const raw = this.buffer.replace(/\r$/, '')
        if (raw.trim().length > 0 && !this.rejected) {
          tail.push({
            line: raw,
            startOffset: this.lineStart,
            endOffset: this.lineStart + raw.length,
          })
        } else if (this.rejected) {
          this.skippedAfterReject++
        }
        this.lineStart = this.covered
      }
      this.buffer = ''
      this.pending.clear()
    }
    return { lines: tail, report: this.report() }
  }

  /** Report snapshot (also embedded in the persisted turn record). */
  report(): StreamGuardReport {
    return {
      replyChars: this.covered,
      tornTail: this.tornTail,
      droppedDuplicateChars: this.droppedDuplicateChars,
      skippedAfterReject: this.skippedAfterReject,
      restarts: this.restarts,
    }
  }

  /** Full reset for the next turn. */
  reset(): void {
    this.currentAttempt = 0
    this.attemptSeen = false
    this.covered = 0
    this.lineStart = 0
    this.buffer = ''
    this.pending.clear()
    this.finished = false
    this.truncatedFlag = false
    this.rejected = false
    this.tornTail = false
    this.droppedDuplicateChars = 0
    this.skippedAfterReject = 0
    this.restarts = 0
  }

  get isRejected(): boolean {
    return this.rejected
  }

  get truncated(): boolean {
    return this.truncatedFlag
  }

  // -- internals ----------------------------------------------------------

  private appendCovered(text: string): void {
    this.buffer += text
    this.covered += text.length
  }

  /** Pull held chunks that are now adjacent to the covered watermark. */
  private drainPending(): readonly StreamGuardLine[] {
    // Normalize held chunks against the (moved) watermark first: fully
    // covered -> duplicate (drop); straddling -> keep the unseen suffix.
    for (const start of [...this.pending.keys()]) {
      const chunk = this.pending.get(start)
      if (chunk === undefined) continue
      const end = start + chunk.length
      if (end <= this.covered) {
        this.droppedDuplicateChars += chunk.length
        this.pending.delete(start)
      } else if (start < this.covered) {
        this.pending.delete(start)
        this.pending.set(this.covered, chunk.slice(this.covered - start))
      }
    }
    let appendedAny = false
    while (true) {
      const next = this.pending.get(this.covered)
      if (next === undefined) break
      this.pending.delete(this.covered)
      this.appendCovered(next)
      appendedAny = true
    }
    return appendedAny ? this.dispatchCompleteLines() : []
  }

  /** Split every complete '\n'-terminated line out of the buffer. */
  private dispatchCompleteLines(): readonly StreamGuardLine[] {
    const out: StreamGuardLine[] = []
    while (true) {
      const nl = this.buffer.indexOf('\n')
      if (nl === -1) break
      const raw = this.buffer.slice(0, nl).replace(/\r$/, '')
      const startOffset = this.lineStart
      const endOffset = startOffset + raw.length
      this.buffer = this.buffer.slice(nl + 1)
      this.lineStart = this.covered - this.buffer.length
      if (raw.trim().length === 0) continue // stray blank line - not a command
      if (this.rejected) {
        this.skippedAfterReject++
        continue
      }
      out.push({ line: raw, startOffset, endOffset })
    }
    return out
  }

  /** Enforce the total-stream cap: a reply may never grow unbounded. */
  private checkCap(): void {
    if (this.covered >= this.maxStreamChars) {
      this.finished = true
      this.tornTail = this.buffer.length > 0 || this.pending.size > 0
      this.truncatedFlag = true
      this.buffer = ''
      this.pending.clear()
    }
  }
}
