/**
 * SelfImpulse — injectable time for the durable layer.
 *
 * Everything in the durable layer that schedules a callback (the group-commit
 * idle flush, the supervisor's restart backoff and heartbeat watchdog) or
 * measures elapsed time goes through `Scheduler`, so a whole crash/restart
 * timeline can be driven deterministically in tests (`ManualScheduler`)
 * without a single real millisecond passing.
 *
 * `now()` is a monotonic clock by contract: the production scheduler uses
 * `performance.now()`, never `Date.now()`. A wall-clock jump (NTP step,
 * suspend/resume) must never make a healthy task look hung or a hung task
 * look healthy.
 *
 * Public surface: `Scheduler`, `TimerCancel`, `SystemScheduler`,
 * `systemScheduler`, `ManualScheduler`, `resolveScheduler`.
 */
import { SelfImpulseError } from '@shared/sovereign'

/** Cancels one scheduled callback (idempotent). */
export type TimerCancel = () => void

/**
 * Monotonic clock + timer scheduling. `now()` is non-decreasing for a given
 * scheduler instance; `setTimeout(fn, ms)` fires `fn` once after at least
 * `ms` scheduler-milliseconds and returns its cancel handle.
 */
export interface Scheduler {
  now(): number
  setTimeout(fn: () => void, ms: number): TimerCancel
}

/** Production scheduler: real timers over the monotonic performance clock. */
export class SystemScheduler implements Scheduler {
  now(): number {
    return performance.now()
  }

  setTimeout(fn: () => void, ms: number): TimerCancel {
    if (!Number.isFinite(ms) || ms <= 0) {
      // A zero/negative delay means "next tick": run synchronously, exactly
      // like the manual scheduler's drain loop would.
      fn()
      return () => undefined
    }
    const handle = setTimeout(fn, ms)
    return () => clearTimeout(handle)
  }
}

/** The shared production scheduler instance. */
export const systemScheduler: Scheduler = new SystemScheduler()

/** Resolve an optional scheduler to the system default. */
export function resolveScheduler(scheduler?: Scheduler): Scheduler {
  return scheduler ?? systemScheduler
}

interface PendingTimer {
  readonly id: number
  readonly at: number
  readonly fn: () => void
  cancelled: boolean
}

/**
 * Fully simulated scheduler for tests: `advance(ms)` moves virtual time
 * forward and fires every due callback in deadline order (ties in insertion
 * order), repeating until no timer is due, so a callback that schedules
 * another timer in the same tick behaves like a real event loop.
 */
export class ManualScheduler implements Scheduler {
  private t: number
  private nextId = 1
  private timers: PendingTimer[] = []
  private firing = false

  constructor(startAt = 0) {
    this.t = startAt
  }

  now(): number {
    return this.t
  }

  setTimeout(fn: () => void, ms: number): TimerCancel {
    const id = this.nextId++
    const at = this.t + (Number.isFinite(ms) && ms > 0 ? ms : 0)
    const pending: PendingTimer = { id, at, fn, cancelled: false }
    this.timers.push(pending)
    return () => {
      pending.cancelled = true
    }
  }

  /** Advance virtual time by `ms` and fire everything that came due. */
  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'ManualScheduler.advance requires a non-negative ms', {
        details: { ms }
      })
    }
    this.advanceTo(this.t + ms)
  }

  /** Jump to an absolute point (never backwards) and fire due timers. */
  advanceTo(when: number): void {
    if (!Number.isFinite(when) || when < this.t) {
      throw new SelfImpulseError('INVALID_INPUT', 'ManualScheduler cannot move time backwards', {
        details: { from: this.t, to: when }
      })
    }
    this.t = when
    this.drain()
  }

  /** Fire every outstanding timer regardless of deadline (end-of-test). */
  runAll(): void {
    this.drain(true)
  }

  /** Number of scheduled, uncancelled, unfired timers. */
  pendingTimers(): number {
    return this.timers.filter((timer) => !timer.cancelled).length
  }

  private drain(all = false): void {
    if (this.firing) return
    this.firing = true
    try {
      for (;;) {
        const due: PendingTimer[] = []
        const keep: PendingTimer[] = []
        for (const timer of this.timers) {
          if (timer.cancelled) continue
          if (all || timer.at <= this.t) due.push(timer)
          else keep.push(timer)
        }
        this.timers = keep
        if (due.length === 0) break
        due.sort((a, b) => a.at - b.at || a.id - b.id)
        for (const timer of due) {
          if (timer.cancelled) continue
          timer.cancelled = true
          timer.fn()
        }
      }
    } finally {
      this.firing = false
    }
  }
}
