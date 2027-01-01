/**
 * Time and timer sources, injected so every decision stays deterministic.
 *
 * Nothing in this family reads the wall clock or creates a timer directly:
 * a Clock is passed in, and the only timer a component may own is the
 * watchdog's, sourced from a Scheduler. Tests drive both by hand.
 */

import { ResilienceArgumentError } from './errors.js'

/** A source of the current time in epoch milliseconds. */
export interface Clock {
  now(): number
}

/** Wall clock backed by Date.now. */
export const systemClock: Clock = {
  now: () => Date.now()
}

/** A hand-driven clock for tests and drills. */
export class ManualClock implements Clock {
  private current: number

  constructor(startAt = 0) {
    assertTimestamp(startAt, 'startAt')
    this.current = startAt
  }

  now(): number {
    return this.current
  }

  /** Jump to an absolute time. */
  set(at: number): void {
    assertTimestamp(at)
    this.current = at
  }

  /** Move forward; a manual clock never runs backwards. */
  advance(by: number): number {
    if (!Number.isFinite(by) || by < 0) {
      throw new ResilienceArgumentError('advance(by) needs a finite, non-negative number of milliseconds', {
        by: String(by)
      })
    }
    this.current += by
    return this.current
  }
}

/** Reject anything that is not a finite epoch-millisecond timestamp. */
export function assertTimestamp(at: number, label = 'at'): void {
  if (typeof at !== 'number' || !Number.isFinite(at)) {
    throw new ResilienceArgumentError(`${label} must be a finite epoch-millisecond timestamp`, {
      [label]: String(at)
    })
  }
}

/** Opaque timer handle; only the Scheduler that produced it interprets it. */
export type TimerHandle = unknown

/** The only timer source a resilience component may use. */
export interface Scheduler {
  setTimer(delayMs: number, callback: () => void): TimerHandle
  clearTimer(handle: TimerHandle): void
}

/** Real timers, for production use by the watchdog. */
export const systemScheduler: Scheduler = {
  setTimer(delayMs: number, callback: () => void): TimerHandle {
    const handle = setTimeout(callback, Math.max(0, delayMs))
    // A pending watchdog deadline must not keep the process alive on its own.
    const unref = (handle as { unref?: () => void }).unref
    if (typeof unref === 'function') unref.call(handle)
    return handle
  },
  clearTimer(handle: TimerHandle): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  }
}

interface ManualTimer {
  readonly handle: number
  readonly dueAt: number
  readonly seq: number
  readonly callback: () => void
}

/** A scheduler that fires only when the test says so; pairs with ManualClock. */
export class ManualScheduler implements Scheduler {
  private readonly clock: Clock
  private readonly timers = new Map<number, ManualTimer>()
  private nextHandle = 1
  private nextSeq = 1

  constructor(clock: Clock) {
    this.clock = clock
  }

  setTimer(delayMs: number, callback: () => void): TimerHandle {
    if (!Number.isFinite(delayMs)) {
      throw new ResilienceArgumentError('timer delay must be finite', { delayMs: String(delayMs) })
    }
    const handle = this.nextHandle++
    this.timers.set(handle, {
      handle,
      dueAt: this.clock.now() + Math.max(0, delayMs),
      seq: this.nextSeq++,
      callback
    })
    return handle
  }

  clearTimer(handle: TimerHandle): void {
    this.timers.delete(handle as number)
  }

  /** Timers still waiting to fire. */
  pending(): number {
    return this.timers.size
  }

  /** Fire every timer due at the clock's current time, earliest first. */
  runDue(): number {
    let fired = 0
    for (;;) {
      let next: ManualTimer | null = null
      for (const timer of this.timers.values()) {
        if (timer.dueAt > this.clock.now()) continue
        if (!next || timer.dueAt < next.dueAt || (timer.dueAt === next.dueAt && timer.seq < next.seq)) {
          next = timer
        }
      }
      if (!next) return fired
      this.timers.delete(next.handle)
      next.callback()
      fired++
    }
  }
}
