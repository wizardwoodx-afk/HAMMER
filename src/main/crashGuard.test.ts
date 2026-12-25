import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CrashGuard } from './crashGuard'

/**
 * C001 regression suite.
 *
 * The policy is: a rejected background promise is survivable, an uncaught
 * exception is not, and a crash loop must not be allowed to spin. These run the
 * guard with injected collaborators so the real process is never killed.
 */

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function guard(overrides: Partial<ConstructorParameters<typeof CrashGuard>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'si-crash-'))
  dirs.push(dir)
  const notify = vi.fn()
  const flush = vi.fn()
  const exit = vi.fn()
  let clock = 1_000_000
  const g = new CrashGuard({
    logDir: () => dir,
    notify,
    flush,
    exit,
    now: () => clock,
    ...overrides
  })
  return { g, dir, notify, flush, exit, advance: (ms: number) => (clock += ms) }
}

function lines(dir: string): Array<Record<string, unknown>> {
  return readFileSync(join(dir, 'crash.log'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
}

describe('unhandled rejection', () => {
  it('records the reason and keeps running', () => {
    const { g, dir, notify, exit } = guard()
    const decision = g.handleUnhandledRejection(new Error('provider timed out'))

    expect(decision.fatal).toBe(false)
    expect(exit).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalled()
    expect(lines(dir)[0].kind).toBe('unhandledRejection')
    expect(lines(dir)[0].message).toBe('provider timed out')
  })

  it('does not kill the app on a fourth rejection, but flags the loop', () => {
    const { g, exit } = guard()
    for (let i = 0; i < 4; i++) g.handleUnhandledRejection(new Error(`r${i}`))
    expect(exit).not.toHaveBeenCalled()
    expect(g.crashCount()).toBe(4)
  })
})

describe('uncaught exception', () => {
  it('flushes, notifies and exits', () => {
    const { g, notify, flush, exit, dir } = guard()
    const decision = g.handleUncaughtException(new Error('boom'))

    expect(decision.fatal).toBe(true)
    expect(flush).toHaveBeenCalled()
    expect(notify).toHaveBeenCalled()
    expect(exit).toHaveBeenCalledWith(1)
    expect(lines(dir)[0].kind).toBe('uncaughtException')
    expect(lines(dir)[0].stack).toContain('boom')
  })

  it('refuses to keep starting after three crashes in the window', () => {
    const { g, exit } = guard()
    g.handleUncaughtException(new Error('a'))
    g.handleUncaughtException(new Error('b'))
    const third = g.handleUncaughtException(new Error('c'))

    expect(third.crashLoop).toBe(true)
    expect(exit).toHaveBeenLastCalledWith(3)
  })

  it('forgets old crashes once the window passes', () => {
    const { g, exit, advance } = guard()
    g.handleUncaughtException(new Error('old'))
    advance(61_000)
    const decision = g.handleUncaughtException(new Error('new'))
    expect(decision.crashesInWindow).toBe(1)
    expect(exit).toHaveBeenLastCalledWith(1)
  })
})

describe('handler robustness', () => {
  it('survives a throwing flush and still exits', () => {
    const { g, exit } = guard({
      flush: () => {
        throw new Error('flush failed')
      }
    })
    g.handleUncaughtException(new Error('boom'))
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('survives an unusable log directory', () => {
    const { g, exit } = guard({
      logDir: () => {
        throw new Error('no profile')
      }
    })
    expect(() => g.handleUncaughtException(new Error('boom'))).not.toThrow()
    expect(exit).toHaveBeenCalledWith(1)
  })
})