import { describe, expect, it } from 'vitest'
import {
  ManualClock,
  ManualScheduler,
  ResilienceArgumentError,
  StallWatch,
  UnknownIdError,
  Watchdog,
  WatchdogAbortedError,
  WatchdogTimeoutError
} from '@co-think/resilience'

function rig(deadlineMs = 1000): { clock: ManualClock; scheduler: ManualScheduler; watchdog: Watchdog } {
  const clock = new ManualClock(0)
  const scheduler = new ManualScheduler(clock)
  return { clock, scheduler, watchdog: new Watchdog({ clock, scheduler, defaultDeadlineMs: deadlineMs }) }
}

describe('Watchdog construction', () => {
  it('validates the default deadline', () => {
    expect(() => new Watchdog({ defaultDeadlineMs: 0 })).toThrow(ResilienceArgumentError)
    expect(() => new Watchdog({ defaultDeadlineMs: Number.NaN })).toThrow(ResilienceArgumentError)
  })
})

describe('Watchdog happy path', () => {
  it('resolves with the work value and clears its timer', async () => {
    const { scheduler, watchdog } = rig()
    await expect(watchdog.guard(async () => 'done')).resolves.toBe('done')
    expect(scheduler.pending()).toBe(0)
    expect(watchdog.stats()).toEqual({ guards: 1, timeouts: 0, aborts: 0 })
  })

  it('accepts synchronous work', async () => {
    const { watchdog } = rig()
    await expect(watchdog.guard(() => 7)).resolves.toBe(7)
  })

  it('passes the work failure through and clears its timer', async () => {
    const { scheduler, watchdog } = rig()
    const failure = new Error('tool exploded')
    await expect(
      watchdog.guard(() => {
        throw failure
      })
    ).rejects.toBe(failure)
    expect(scheduler.pending()).toBe(0)
  })
})

describe('Watchdog deadlines', () => {
  it('times out at the deadline, aborts the work signal, and clears the timer', async () => {
    const { clock, scheduler, watchdog } = rig()
    const seen: AbortSignal[] = []
    const pending = watchdog.guard(
      (signal) => {
        seen.push(signal)
        return new Promise<string>(() => undefined)
      },
      { label: 'executor' }
    )
    clock.advance(999)
    expect(scheduler.runDue()).toBe(0)
    clock.advance(1)
    expect(scheduler.runDue()).toBe(1)
    await expect(pending).rejects.toBeInstanceOf(WatchdogTimeoutError)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.aborted).toBe(true)
    expect(watchdog.stats()).toEqual({ guards: 1, timeouts: 1, aborts: 0 })
  })

  it('honors a per-guard deadline override', async () => {
    const { clock, scheduler, watchdog } = rig(10_000)
    const pending = watchdog.guard(() => new Promise<void>(() => undefined), { deadlineMs: 50, label: 'short' })
    clock.advance(50)
    scheduler.runDue()
    await expect(pending).rejects.toBeInstanceOf(WatchdogTimeoutError)
  })

  it('ignores a late failure from the work after timing out', async () => {
    const { clock, scheduler, watchdog } = rig()
    let rejectWork: (error: unknown) => void = () => undefined
    const pending = watchdog.guard(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectWork = reject
        }),
      { label: 'late' }
    )
    clock.advance(1000)
    scheduler.runDue()
    await expect(pending).rejects.toBeInstanceOf(WatchdogTimeoutError)
    // The late rejection must be swallowed by the guard, not escape unhandled.
    rejectWork(new Error('too late'))
    await Promise.resolve()
    await Promise.resolve()
    expect(watchdog.stats().timeouts).toBe(1)
  })

  it('rejects an invalid deadline without starting the work', async () => {
    const { watchdog } = rig()
    const pending = watchdog.guard(() => 'never', { deadlineMs: 0 })
    await expect(pending).rejects.toBeInstanceOf(ResilienceArgumentError)
  })
})

describe('Watchdog caller aborts', () => {
  it('refuses to start when the caller signal is already aborted', async () => {
    const { watchdog } = rig()
    const controller = new AbortController()
    controller.abort('user cancelled')
    await expect(watchdog.guard(() => 'never', { signal: controller.signal })).rejects.toBeInstanceOf(
      WatchdogAbortedError
    )
    expect(watchdog.stats()).toEqual({ guards: 0, timeouts: 0, aborts: 1 })
  })

  it('aborts in-flight work and clears the deadline timer', async () => {
    const { scheduler, watchdog } = rig()
    const controller = new AbortController()
    const pending = watchdog.guard(() => new Promise<void>(() => undefined), {
      label: 'session',
      signal: controller.signal
    })
    expect(scheduler.pending()).toBe(1)
    controller.abort(new Error('user took over'))
    await expect(pending).rejects.toBeInstanceOf(WatchdogAbortedError)
    expect(scheduler.pending()).toBe(0)
    expect(watchdog.stats()).toEqual({ guards: 1, timeouts: 0, aborts: 1 })
  })

  it('carries the caller reason into the error message', async () => {
    const { watchdog } = rig()
    const controller = new AbortController()
    const pending = watchdog.guard(() => new Promise<void>(() => undefined), {
      label: 'session',
      signal: controller.signal
    })
    controller.abort('user took over')
    await pending.catch((error: unknown) => {
      expect((error as WatchdogAbortedError).message).toContain('user took over')
    })
  })
})

describe('StallWatch', () => {
  it('validates guards and the record limit', () => {
    const watch = new StallWatch()
    expect(() => watch.watch({ id: '', stallTimeoutMs: 10, action: 'kill' }, 0)).toThrow(ResilienceArgumentError)
    expect(() => watch.watch({ id: 'g', stallTimeoutMs: 0, action: 'kill' }, 0)).toThrow(ResilienceArgumentError)
    expect(() => watch.watch({ id: 'g', stallTimeoutMs: 10, action: ' ' }, 0)).toThrow(ResilienceArgumentError)
    watch.watch({ id: 'g', stallTimeoutMs: 10, action: 'kill' }, 0)
    expect(() => watch.watch({ id: 'g', stallTimeoutMs: 10, action: 'kill' }, 0)).toThrow(ResilienceArgumentError)
    expect(() => new StallWatch({ recordLimit: 0 })).toThrow(ResilienceArgumentError)
    expect(watch.ids()).toEqual(['g'])
  })

  it('detects silence strictly past the timeout and progress clears it', () => {
    const watch = new StallWatch()
    watch.watch({ id: 'executor', stallTimeoutMs: 100, action: 'kill' }, 0)
    expect(watch.stalled('executor', 100)).toBe(false)
    expect(watch.stalled('executor', 101)).toBe(true)
    watch.progress('executor', 101)
    expect(watch.stalled('executor', 150)).toBe(false)
  })

  it('sweeps stalled guards, records the intervention, and restarts their clock', () => {
    const watch = new StallWatch()
    watch.watch({ id: 'executor', stallTimeoutMs: 100, action: 'kill' }, 0)
    watch.watch({ id: 'queue', stallTimeoutMs: 1000, action: 'backpressure' }, 0)
    const fired = watch.sweep(500)
    expect(fired).toEqual([
      { guardId: 'executor', what: 'executor', action: 'kill', stalledMs: 500, at: 500 }
    ])
    expect(watch.sweep(500)).toEqual([])
    expect(watch.stats('executor')).toEqual({ guards: 1, interventions: 1 })
    expect(watch.stats()).toEqual({ guards: 2, interventions: 1 })
    expect(watch.records()).toEqual(fired)
  })

  it('bounds the intervention log', () => {
    const watch = new StallWatch({ recordLimit: 2 })
    watch.watch({ id: 'executor', stallTimeoutMs: 10, action: 'kill' }, 0)
    watch.sweep(11)
    watch.sweep(22)
    watch.sweep(33)
    expect(watch.records()).toHaveLength(2)
    expect(watch.records().at(-1)?.at).toBe(33)
    expect(watch.records(0)).toEqual([])
    expect(() => watch.records(-1)).toThrow(ResilienceArgumentError)
  })

  it('refuses unknown guards and non-finite times', () => {
    const watch = new StallWatch()
    expect(() => watch.progress('nope', 0)).toThrow(UnknownIdError)
    expect(() => watch.stalled('nope', 0)).toThrow(UnknownIdError)
    watch.watch({ id: 'g', stallTimeoutMs: 10, action: 'kill' }, 0)
    expect(() => watch.progress('g', Number.NaN)).toThrow(ResilienceArgumentError)
    expect(() => watch.sweep(Number.POSITIVE_INFINITY)).toThrow(ResilienceArgumentError)
  })
})
