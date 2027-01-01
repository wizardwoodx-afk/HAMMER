/**
 * Run Control contract: deterministic capped backoff, retry exhaustion
 * (pause vs kill), pause/resume attempt reset, terminal-state refusal,
 * restart lineage, per-scope flow control (tryAcquire/release and the
 * FIFO `withLimit` queue), invocation-timeout clamping, and persistence
 * roundtrip through a temp root. No profile touched.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RETRY_POLICY,
  RunControl,
  RunControlError,
  backoffMs,
  clampInvocationTimeouts
} from './runControl'

const EPOCH = Date.parse('2026-01-01T00:00:00.000Z')

function makeControl(): { control: RunControl; dir: string; file: string; setNow: (ms: number) => void } {
  const dir = mkdtempSync(join(tmpdir(), 'si-run-control-'))
  let nowMs = EPOCH
  return {
    control: new RunControl({ rootDir: dir, now: () => nowMs }),
    dir,
    file: join(dir, 'run-control.json'),
    setNow: (ms: number) => {
      nowMs = ms
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('backoff', () => {
  it('produces the default exponential sequence capped at maxIntervalMs', () => {
    const sequence = [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => backoffMs(DEFAULT_RETRY_POLICY, attempt))
    expect(sequence).toEqual([50, 100, 200, 400, 800, 1600, 3200, 6400])
    expect(backoffMs(DEFAULT_RETRY_POLICY, 30)).toBe(60000)
    expect(DEFAULT_RETRY_POLICY).toEqual({
      initialIntervalMs: 50,
      exponentiationFactor: 2,
      maxAttempts: 70,
      maxIntervalMs: 60000,
      onExhausted: 'pause'
    })
  })

  it('caps a custom policy and treats attempt 0 as attempt 1', () => {
    const policy = { ...DEFAULT_RETRY_POLICY, initialIntervalMs: 100, exponentiationFactor: 3, maxIntervalMs: 250 }
    expect([1, 2, 3].map((attempt) => backoffMs(policy, attempt))).toEqual([100, 250, 250])
    expect(backoffMs(policy, 0)).toBe(100)
    expect(backoffMs({ ...policy, exponentiationFactor: 1 }, 9)).toBe(100)
  })
})

describe('register and retry exhaustion', () => {
  it('merges policy over defaults and clamps sane ranges', () => {
    const { control } = makeControl()
    const handle = control.register('task-1', 'run-1', {
      maxAttempts: 0,
      initialIntervalMs: -5,
      maxIntervalMs: -1
    })
    expect(handle).toMatchObject({
      taskId: 'task-1',
      runId: 'run-1',
      status: 'running',
      attempts: 0,
      policy: { initialIntervalMs: 0, exponentiationFactor: 2, maxAttempts: 1, maxIntervalMs: 0, onExhausted: 'pause' }
    })

    const capped = control.register('task-1', 'run-2', { maxAttempts: 999999 })
    expect(capped.policy.maxAttempts).toBe(10000)

    expect(() => control.register('task-1', 'run-1')).toThrow(RunControlError)
    expect(() => control.register('', 'run-3')).toThrow(RunControlError)
  })

  it('retries with backoff, then pauses when attempts are exhausted', () => {
    const { control } = makeControl()
    control.register('task-1', 'run-1', { maxAttempts: 3 })

    const first = control.recordFailure('run-1')
    expect(first).toMatchObject({ action: 'retry', delayMs: 50 })
    expect(first.handle).toMatchObject({ status: 'running', attempts: 1 })

    const second = control.recordFailure('run-1')
    expect(second).toMatchObject({ action: 'retry', delayMs: 100 })
    expect(second.handle).toMatchObject({ status: 'running', attempts: 2 })

    const third = control.recordFailure('run-1')
    expect(third).toMatchObject({ action: 'pause', delayMs: 0 })
    expect(third.handle).toMatchObject({ status: 'paused', attempts: 3 })
    expect(third.handle.reason).toMatch(/exhausted/)

    // A paused run must resume before it can fail again.
    expect(() => control.recordFailure('run-1')).toThrow(RunControlError)
  })

  it('kills instead of pausing when onExhausted is kill', () => {
    const { control } = makeControl()
    control.register('task-1', 'run-1', { maxAttempts: 2, onExhausted: 'kill' })

    expect(control.recordFailure('run-1')).toMatchObject({ action: 'retry', delayMs: 50 })
    const exhausted = control.recordFailure('run-1')
    expect(exhausted).toMatchObject({ action: 'kill', delayMs: 0 })
    expect(exhausted.handle).toMatchObject({ status: 'killed', attempts: 2 })
    expect(() => control.resume('run-1')).toThrow(RunControlError)
  })
})

describe('pause and resume', () => {
  it('pauses with a reason and resume resets attempts and clears it', () => {
    const { control, setNow } = makeControl()
    const registered = control.register('task-1', 'run-1')
    expect(registered.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(registered.updatedAt).toBe(registered.createdAt)

    control.recordFailure('run-1')
    control.recordFailure('run-1')
    setNow(EPOCH + 5000)
    const paused = control.pause('run-1', 'waiting on input')
    expect(paused).toMatchObject({ status: 'paused', attempts: 2, reason: 'waiting on input' })
    expect(paused.updatedAt).toBe('2026-01-01T00:00:05.000Z')

    expect(() => control.pause('run-1')).toThrow(RunControlError)

    const resumed = control.resume('run-1')
    expect(resumed).toMatchObject({ status: 'running', attempts: 0 })
    expect(resumed.reason).toBeUndefined()
    expect(control.recordFailure('run-1')).toMatchObject({ action: 'retry', delayMs: 50 })
  })
})

describe('terminal states', () => {
  it('cancel and kill are terminal and refuse every further transition', () => {
    const { control } = makeControl()
    control.register('task-1', 'run-cancel')
    control.register('task-1', 'run-kill')

    expect(control.cancel('run-cancel', 'no longer needed')).toMatchObject({
      status: 'cancelled',
      reason: 'no longer needed'
    })
    expect(control.kill('run-kill')).toMatchObject({ status: 'killed' })

    for (const runId of ['run-cancel', 'run-kill']) {
      expect(() => control.pause(runId)).toThrow(RunControlError)
      expect(() => control.resume(runId)).toThrow(RunControlError)
      expect(() => control.cancel(runId)).toThrow(RunControlError)
      expect(() => control.kill(runId)).toThrow(RunControlError)
      expect(() => control.complete(runId)).toThrow(RunControlError)
      expect(() => control.fail(runId)).toThrow(RunControlError)
      expect(() => control.recordFailure(runId)).toThrow(RunControlError)
    }
    expect(control.get('run-cancel')!.status).toBe('cancelled')
    expect(control.get('run-kill')!.status).toBe('killed')
  })

  it('complete and fail are distinct terminal outcomes', () => {
    const { control } = makeControl()
    control.register('task-1', 'run-done')
    control.register('task-1', 'run-broken')

    expect(control.complete('run-done')).toMatchObject({ status: 'completed' })
    expect(control.fail('run-broken', 'dependency gone')).toMatchObject({
      status: 'failed',
      reason: 'dependency gone'
    })
    expect(() => control.resume('run-done')).toThrow(RunControlError)
    expect(() => control.recordFailure('run-broken')).toThrow(RunControlError)
  })

  it('unknown runs read as null and refuse lifecycle calls', () => {
    const { control } = makeControl()
    expect(control.get('missing')).toBeNull()
    expect(control.listByTask('missing-task')).toEqual([])
    expect(() => control.pause('missing')).toThrow(RunControlError)
    expect(() => control.recordFailure('missing')).toThrow(RunControlError)
    expect(() => control.restartAsNew('missing', 'run-next')).toThrow(RunControlError)
  })
})

describe('restartAsNew lineage', () => {
  it('starts a fresh run linked to the old one, whose status is unchanged', () => {
    const { control } = makeControl()
    control.register('task-1', 'run-1', { maxAttempts: 5, onExhausted: 'kill' })
    control.recordFailure('run-1')
    control.pause('run-1', 'operator hold')

    const fresh = control.restartAsNew('run-1', 'run-2')
    expect(fresh).toMatchObject({
      runId: 'run-2',
      taskId: 'task-1',
      status: 'running',
      attempts: 0,
      sourceRunId: 'run-1',
      policy: { maxAttempts: 5, onExhausted: 'kill' }
    })

    const old = control.get('run-1')!
    expect(old.status).toBe('paused')
    expect(old.attempts).toBe(1)
    expect(old.reason).toContain('restarted as run-2')
    expect(control.listByTask('task-1').map((handle) => handle.runId)).toEqual(['run-1', 'run-2'])
    expect(() => control.restartAsNew('run-1', 'run-2')).toThrow(RunControlError)
  })
})

describe('returned handles are copies', () => {
  it('mutating a returned handle does not corrupt stored state', () => {
    const { control } = makeControl()
    const handle = control.register('task-1', 'run-1', { maxAttempts: 9 })
    handle.status = 'killed'
    handle.policy.maxAttempts = 1

    const stored = control.get('run-1')!
    expect(stored.status).toBe('running')
    expect(stored.policy.maxAttempts).toBe(9)
  })
})

describe('scope flow control', () => {
  it('tryAcquire grants up to the limit per scope, release frees a slot', () => {
    const { control } = makeControl()
    const first = control.tryAcquire('scope-a', 2)
    const second = control.tryAcquire('scope-a', 2)
    expect(first).toEqual(expect.any(String))
    expect(second).toEqual(expect.any(String))
    expect(control.tryAcquire('scope-a', 2)).toBeNull()
    expect(control.activeCount('scope-a')).toBe(2)

    // Limits are per scope.
    expect(control.tryAcquire('scope-b', 1)).toEqual(expect.any(String))
    expect(control.activeCount('scope-b')).toBe(1)

    expect(control.release('not-a-token')).toBe(false)
    expect(control.release(first!)).toBe(true)
    expect(control.release(first!)).toBe(false)
    expect(control.activeCount('scope-a')).toBe(1)
    expect(control.tryAcquire('scope-a', 2)).toEqual(expect.any(String))
    expect(control.tryAcquire('scope-a', 0)).toBeNull()
  })

  it('withLimit never exceeds the limit across 10 tasks at limit 3', async () => {
    const { control } = makeControl()
    let current = 0
    let maxConcurrent = 0
    const started: number[] = []

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        control.withLimit('workers', 3, async () => {
          started.push(index)
          current += 1
          maxConcurrent = Math.max(maxConcurrent, current)
          await sleep(5 + (index % 3) * 5)
          current -= 1
          return index
        })
      )
    )

    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(maxConcurrent).toBe(3)
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(control.activeCount('workers')).toBe(0)
  })

  it('withLimit always releases, including when the guarded work throws', async () => {
    const { control } = makeControl()
    await expect(
      control.withLimit('workers', 1, async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(control.activeCount('workers')).toBe(0)

    // The slot is free again for the next caller on the same scope.
    await expect(control.withLimit('workers', 1, async () => 'recovered')).resolves.toBe('recovered')
    await expect(control.withLimit('workers', 0, async () => 'never')).rejects.toThrow(RunControlError)
  })
})

describe('invocation timeouts', () => {
  it('defaults inactivity to 60000 and abort to 600000', () => {
    expect(clampInvocationTimeouts({})).toEqual({ inactivityMs: 60000, abortMs: 600000 })
    expect(clampInvocationTimeouts({ inactivityMs: 1000 })).toEqual({ inactivityMs: 1000, abortMs: 600000 })
  })

  it('raises abort to at least inactivity', () => {
    expect(clampInvocationTimeouts({ abortMs: 5000 })).toEqual({ inactivityMs: 60000, abortMs: 60000 })
    expect(clampInvocationTimeouts({ inactivityMs: 700000 })).toEqual({ inactivityMs: 700000, abortMs: 700000 })
    expect(clampInvocationTimeouts({ inactivityMs: 120000, abortMs: 60000 })).toEqual({
      inactivityMs: 120000,
      abortMs: 120000
    })
  })

  it('clamps negatives to zero and falls back on non-finite values', () => {
    expect(clampInvocationTimeouts({ inactivityMs: -1, abortMs: Number.NaN })).toEqual({
      inactivityMs: 0,
      abortMs: 600000
    })
    expect(clampInvocationTimeouts({ inactivityMs: Number.POSITIVE_INFINITY, abortMs: -5 })).toEqual({
      inactivityMs: 60000,
      abortMs: 60000
    })
  })
})

describe('persistence', () => {
  it('persists every mutation and reloads in a fresh instance', async () => {
    const { control, dir, file } = makeControl()
    control.register('task-1', 'run-1', { maxAttempts: 4 })
    control.recordFailure('run-1')
    control.pause('run-1', 'held')

    expect(existsSync(file)).toBe(true)
    const onDisk = JSON.parse(readFileSync(file, 'utf8')) as { version: number; handles: unknown[] }
    expect(onDisk.version).toBe(1)
    expect(onDisk.handles).toHaveLength(1)

    const reopened = new RunControl({ rootDir: dir })
    await reopened.init()
    expect(reopened.get('run-1')).toMatchObject({
      taskId: 'task-1',
      status: 'paused',
      attempts: 1,
      reason: 'held',
      policy: { maxAttempts: 4 }
    })
    expect(reopened.listByTask('task-1')).toHaveLength(1)

    // A synchronous read in a third instance sees the same store.
    const syncReader = new RunControl({ rootDir: dir })
    expect(syncReader.get('run-1')!.status).toBe('paused')
  })

  it('refuses a corrupt store file and leaves it untouched', () => {
    const { control, file } = makeControl()
    control.register('task-1', 'run-1')
    writeFileSync(file, 'this is not a store at all', 'utf8')
    const before = readFileSync(file, 'utf8')

    const reopened = new RunControl({ rootDir: join(file, '..') })
    expect(() => reopened.get('run-1')).toThrow(RunControlError)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('tryAcquire does not jump a non-empty FIFO queue for the same scope', async () => {
    const { control } = makeControl()
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const first = control.withLimit('workers', 1, async () => {
      await firstGate
      return 'first'
    })
    // Let the first caller take the only slot.
    await sleep(0)
    const second = control.withLimit('workers', 1, async () => 'second')
    await sleep(0)
    // A larger limit must not let an immediate acquirer overtake the queued
    // waiter that is still waiting for its FIFO turn.
    expect(control.tryAcquire('workers', 5)).toBeNull()
    releaseFirst()
    await expect(first).resolves.toBe('first')
    await expect(second).resolves.toBe('second')
  })
})

describe('listRuns (dashboard view)', () => {
  it('returns newest-updated handles as copies, bounded by limit', async () => {
    const { control, setNow } = makeControl()
    await control.init()
    control.register('task-1', 'run-1')
    setNow(EPOCH + 5_000)
    control.register('task-2', 'run-2')
    setNow(EPOCH + 9_000)
    control.pause('run-1')

    const all = control.listRuns()
    expect(all.map((h) => h.runId)).toEqual(['run-1', 'run-2'])
    expect(all[0]?.status).toBe('paused')

    const one = control.listRuns(1)
    expect(one).toHaveLength(1)
    expect(one[0]?.runId).toBe('run-1')

    // Copies: mutating a returned handle cannot corrupt the registry.
    const copy = control.listRuns()[0] as NonNullable<ReturnType<RunControl['listRuns']>[number]>
    copy.status = 'killed'
    copy.policy.maxAttempts = 999
    expect(control.get('run-1')?.status).toBe('paused')
    expect(control.get('run-1')?.policy.maxAttempts).not.toBe(999)
  })
})
