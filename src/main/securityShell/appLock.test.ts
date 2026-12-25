import { describe, expect, it, vi } from 'vitest'
import { ManualClock } from '../security/clock'
import {
  AppLockController,
  LOCK_REQUEST_REASONS,
  type LockEvent,
  type LockTimerHost
} from './appLock'

/** Captures the watchdog so tests can tick it by hand. */
class FakeTimerHost implements LockTimerHost {
  handler: (() => void) | null = null
  intervalMs = 0
  unrefs = 0

  setInterval(handler: () => void, ms: number): unknown {
    this.handler = handler
    this.intervalMs = ms
    return { unref: () => (this.unrefs += 1) }
  }

  clearInterval(): void {
    this.handler = null
  }

  tick(): void {
    this.handler?.()
  }
}

function setup(options: { idleTimeoutMs?: number; lockOnHidden?: boolean } = {}) {
  const clock = new ManualClock(1_000)
  const timer = new FakeTimerHost()
  const doLock = vi.fn(async () => undefined)
  const controller = new AppLockController({
    doLock,
    idleTimeoutMs: options.idleTimeoutMs ?? 10_000,
    lockOnHidden: options.lockOnHidden ?? true,
    clock,
    timer
  })
  return { clock, timer, doLock, controller }
}

describe('AppLockController', () => {
  it('starts locked at startup and refuses to construct without a wipe callback', () => {
    const { controller } = setup()
    expect(controller.isLocked).toBe(true)
    expect(controller.lastReason).toBe('startup')
    expect(() => new AppLockController({ doLock: undefined as unknown as () => void })).toThrow(
      /doLock/
    )
  })

  it('starts the watchdog on unlock, unrefs it, and clears it on stop', () => {
    const { controller, timer } = setup({ idleTimeoutMs: 10_000 })
    controller.markUnlocked()
    expect(controller.isLocked).toBe(false)
    expect(timer.intervalMs).toBe(1_000)
    expect(timer.unrefs).toBe(1)
    controller.stop()
    expect(timer.handler).toBeNull()
  })

  it('locks once the idle budget is spent, exactly once', async () => {
    const { controller, clock, doLock } = setup({ idleTimeoutMs: 5_000 })
    controller.markUnlocked()
    clock.advance(4_999)
    await controller.tickIdle()
    expect(doLock).not.toHaveBeenCalled()

    clock.advance(1)
    await controller.tickIdle()
    expect(doLock).toHaveBeenCalledTimes(1)
    expect(doLock).toHaveBeenCalledWith('idle-timeout')
    expect(controller.isLocked).toBe(true)

    await controller.tickIdle()
    expect(doLock).toHaveBeenCalledTimes(1)
  })

  it('treats activity as a fresh idle budget', async () => {
    const { controller, clock, doLock } = setup({ idleTimeoutMs: 5_000 })
    controller.markUnlocked()
    clock.advance(4_000)
    controller.activity()
    clock.advance(4_000)
    await controller.tickIdle()
    expect(doLock).not.toHaveBeenCalled()
  })

  it('never locks on idle when the timeout is zero', async () => {
    const { controller, clock, timer, doLock } = setup({ idleTimeoutMs: 0 })
    controller.markUnlocked()
    expect(timer.handler).toBeNull()
    clock.advance(10 * 60_000)
    await controller.tickIdle()
    expect(doLock).not.toHaveBeenCalled()
  })

  it('locks when the window hides (and does not when that is disabled)', async () => {
    const { controller, doLock } = setup({ lockOnHidden: true })
    controller.markUnlocked()
    await controller.notifyWindowHidden()
    expect(doLock).toHaveBeenCalledWith('window-hidden')

    const second = setup({ lockOnHidden: false })
    second.controller.markUnlocked()
    await second.controller.notifyWindowHidden()
    expect(second.doLock).not.toHaveBeenCalled()
  })

  it('always locks on system sleep, even with hidden-locking disabled', async () => {
    const { controller, doLock } = setup({ lockOnHidden: false })
    controller.markUnlocked()
    await controller.notifySystemSleep()
    expect(doLock).toHaveBeenCalledWith('system-sleep')
  })

  it('does not treat the window becoming visible as an unlock', () => {
    const { controller } = setup()
    controller.markUnlocked()
    controller.notifyWindowHidden()
    controller.notifyWindowShown()
    expect(controller.isLocked).toBe(true)
  })

  it('coalesces a second lock while the wipe is still running', async () => {
    let release!: () => void
    const doLock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const controller = new AppLockController({ doLock, clock: new ManualClock() })
    controller.markUnlocked()

    const first = controller.lock('user')
    const second = controller.lock('policy')
    expect(controller.isLocked).toBe(true)
    expect(doLock).toHaveBeenCalledTimes(1)

    release()
    await Promise.all([first, second])
    expect(doLock).toHaveBeenCalledTimes(1)
    expect(doLock).toHaveBeenCalledWith('user')
  })

  it('reports a failed wipe to the caller and to listeners without unlocking', async () => {
    const failure = new Error('key store refused')
    const doLock = vi.fn(async () => {
      throw failure
    })
    const controller = new AppLockController({ doLock, clock: new ManualClock() })
    controller.markUnlocked()
    const events: LockEvent[] = []
    controller.onLock((event) => events.push(event))

    await expect(controller.lock('user')).rejects.toThrow(/key store refused/)
    expect(controller.isLocked).toBe(true)
    expect(events).toEqual([{ reason: 'user', at: expect.any(Number), wiped: false }])
  })

  it('notifies listeners once per successful lock, with reason and timestamp', async () => {
    const { controller, clock } = setup()
    controller.markUnlocked()
    const events: LockEvent[] = []
    const unsubscribe = controller.onLock((event) => events.push(event))

    clock.advance(10_000)
    await controller.lock('user')
    await controller.lock('policy') // already locked: no second event
    expect(events).toEqual([{ reason: 'user', at: 11_000, wiped: true }])

    unsubscribe()
    controller.markUnlocked()
    await controller.lock('user')
    expect(events).toHaveLength(1)
  })

  it('swallows a throwing listener so the lock itself still completes', async () => {
    const { controller } = setup()
    controller.markUnlocked()
    controller.onLock(() => {
      throw new Error('listener bug')
    })
    await expect(controller.lock('user')).resolves.toBeUndefined()
    expect(controller.isLocked).toBe(true)
  })

  it('exposes only action reasons for requested locks', () => {
    expect(LOCK_REQUEST_REASONS).toEqual(['user', 'idle-timeout', 'window-hidden', 'system-sleep', 'policy'])
    expect(LOCK_REQUEST_REASONS).not.toContain('startup')
  })

  it('refuses a negative idle timeout', () => {
    expect(
      () => new AppLockController({ doLock: () => undefined, idleTimeoutMs: -1 })
    ).toThrow(/idleTimeoutMs/)
  })
})
