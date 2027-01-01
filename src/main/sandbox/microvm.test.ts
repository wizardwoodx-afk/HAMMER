/**
 * SelfImpulse — tests for the microVM worker pool
 * (@main/sandbox/microvm).
 *
 * These tests execute REAL `node:worker_threads` workers: every run spawns
 * (or reuses) an actual worker, the registered task is compiled inside it
 * from the serialized trusted source, and the pool drives the full
 * `running -> completed | violated | timeout | failed` state machine. Custom
 * tasks (busy loops, throwers, non-JSON result producers) are registered
 * through the constructor's task registry exactly like product code would.
 *
 * Coverage:
 *
 * - the shipped CORE_TASKS registry (`sort`, `sha256`, `wasm.digest`) — run
 *   records, exit codes, timestamps, grant snapshots;
 * - the wall-clock ceiling: a long busy loop ends `timeout` with a `time`
 *   violation, bounded well under the 2s budget;
 * - the CPU ceiling: a busy loop under a tight cpuSeconds grant ends
 *   `violated` with a `cpu` violation (monitor or post-hoc path);
 * - the memory ceiling: a busy loop under a 1MB grant ends `violated` with a
 *   `memory` violation;
 * - failure propagation, non-JSON-safe results, unknown tasks, malformed
 *   arguments (functions, cycles, NaN), grants looser than the pool
 *   ceilings, malformed pools;
 * - pool reuse (sequential runs share one worker), concurrency (parallel runs
 *   spawn up to maxWorkers), queueing beyond maxWorkers;
 * - `runWasm` — valid modules reach the `wasm.digest` task, invalid modules
 *   fail closed before any worker is spawned;
 * - `history()`, `stats()` and shutdown semantics.
 */

import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { CORE_TASKS, MicroVm, type MicroVmLimits, type SandboxTask } from './microvm'
import type { CapabilityGrants, SandboxRun } from '@shared/sovereign'
import { SelfImpulseError } from '@shared/sovereign'

/** Pool ceilings generous enough for every test but tight enough to matter. */
const POOL_LIMITS: MicroVmLimits = { cpuSeconds: 5, memoryMb: 512, timeoutMs: 5_000 }

/** Grants that fit under the pool ceilings. */
function grants(overrides: Partial<CapabilityGrants> = {}): CapabilityGrants {
  return {
    fsPaths: [],
    netDomains: [],
    secretHandles: [],
    cpuSeconds: 5,
    memoryMb: 512,
    timeoutMs: 5_000,
    ...overrides
  }
}

/**
 * A busy-loop task that spins the worker's CPU for `args.ms` milliseconds.
 * Self-contained (no closure captures) so it survives `fn.toString()`
 * serialization into the worker.
 */
const spinTask: SandboxTask = async (args: unknown): Promise<string> => {
  const ms = typeof (args as { ms?: unknown }).ms === 'number' ? (args as { ms: number }).ms : 100
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    /* spin */
  }
  return 'spun'
}

/** A task that keeps the worker's event loop alive (yields every 10ms). */
const yieldTask: SandboxTask = async (args: unknown): Promise<string> => {
  const ms = typeof (args as { ms?: unknown }).ms === 'number' ? (args as { ms: number }).ms : 100
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return 'yielded'
}

/** A task that always throws. */
const boomTask: SandboxTask = async (): Promise<never> => {
  throw new Error('kaboom-from-worker')
}

/** A task whose result is not JSON-safe (a function never crosses back). */
const leakyTask: SandboxTask = async (): Promise<() => number> => {
  return (): number => 42
}

/** The full registry used by most tests. */
const TASKS: Record<string, SandboxTask> = {
  ...CORE_TASKS,
  spin: spinTask,
  yield: yieldTask,
  boom: boomTask,
  leaky: leakyTask
}

/** Every pool created by a test, terminated exactly once at the end. */
const pools: MicroVm[] = []

function makePool(opts: { limits?: MicroVmLimits; maxWorkers?: number; tasks?: Record<string, SandboxTask> } = {}): MicroVm {
  const pool = new MicroVm({
    limits: opts.limits ?? POOL_LIMITS,
    tasks: opts.tasks ?? TASKS,
    maxWorkers: opts.maxWorkers
  })
  pools.push(pool)
  return pool
}

afterAll(async () => {
  await Promise.all(pools.map((p) => p.shutdown().catch(() => undefined)))
})

/** Asserts the full SandboxRun record shape for a terminal run. */
function expectTerminalRun(run: SandboxRun, status: SandboxRun['status']): void {
  expect(run.id.startsWith('sbx_')).toBe(true)
  expect(run.status).toBe(status)
  expect(run.endedAt).not.toBeNull()
  expect(run.grants.cpuSeconds).toBeGreaterThan(0)
}

// ---------------------------------------------------------------------------
// Construction and validation
// ---------------------------------------------------------------------------

describe('MicroVm construction', () => {
  it('lists the whitelisted task registry sorted', () => {
    const pool = makePool()
    expect(pool.taskNames()).toEqual([...Object.keys(TASKS)].sort())
    expect(pool.taskNames()).toContain('sort')
    expect(pool.taskNames()).toContain('sha256')
    expect(pool.taskNames()).toContain('wasm.digest')
  })

  it('rejects malformed pool ceilings', () => {
    expect(
      () => new MicroVm({ limits: { cpuSeconds: 0, memoryMb: 512, timeoutMs: 5_000 }, tasks: TASKS })
    ).toThrow(/cpuSeconds must be a positive number/)
    expect(
      () => new MicroVm({ limits: { cpuSeconds: 1, memoryMb: 0, timeoutMs: 5_000 }, tasks: TASKS })
    ).toThrow(/memoryMb must be a positive integer/)
    expect(
      () => new MicroVm({ limits: { cpuSeconds: 1, memoryMb: 64, timeoutMs: -1 }, tasks: TASKS })
    ).toThrow(/timeoutMs must be a positive integer/)
    expect(
      () => new MicroVm({ limits: { cpuSeconds: 1, memoryMb: 64, timeoutMs: 1_000 }, tasks: TASKS })
    ).not.toThrow()
  })

  it('rejects non-function tasks and bad maxWorkers', () => {
    expect(
      () => new MicroVm({ limits: POOL_LIMITS, tasks: { notAFn: 42 as unknown as SandboxTask } })
    ).toThrow(/task 'notAFn' must be a function/)
    expect(() => new MicroVm({ limits: POOL_LIMITS, tasks: TASKS, maxWorkers: 0 })).toThrow(
      /maxWorkers must be a positive integer/
    )
  })

  it('starts with empty stats and history', () => {
    const pool = makePool()
    expect(pool.stats()).toEqual({ runs: 0, active: 0, workers: 0, idleWorkers: 0, violations: 0 })
    expect(pool.history()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Core registry tasks — real worker execution
// ---------------------------------------------------------------------------

describe('core task execution', () => {
  it('completes the shipped sort task inside a real worker', async () => {
    const pool = makePool()
    const run = await pool.run('tool.sort', 'sort', { items: [3, 1, 2, 10, -5] }, grants())
    expectTerminalRun(run, 'completed')
    expect(run.exitCode).toBe(0)
    expect(run.violations).toEqual([])
    expect(run.tool).toBe('tool.sort')
  })

  it('completes the shipped sha256 task (crypto available through the injected require)', async () => {
    const pool = makePool()
    const run = await pool.run('tool.hash', 'sha256', { text: 'selfimpulse' }, grants())
    expectTerminalRun(run, 'completed')
    expect(run.violations).toEqual([])
  })

  it('completes the wasm.digest task with the module digest', async () => {
    const pool = makePool()
    const bytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
    const run = await pool.run(
      'tool.wasm',
      'wasm.digest',
      { module: Buffer.from(bytes).toString('base64') },
      grants()
    )
    expectTerminalRun(run, 'completed')
  })

  it('rejects unknown task names before dispatching', async () => {
    const pool = makePool()
    await expect(pool.run('tool.x', 'rm-rf', {}, grants())).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(pool.run('tool.x', 'rm-rf', {}, grants())).rejects.toThrow(
      /unknown task 'rm-rf'/
    )
    expect(pool.stats().runs).toBe(0)
  })

  it('rejects malformed tool names', async () => {
    const pool = makePool()
    await expect(pool.run('', 'sort', {}, grants())).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(pool.run('x'.repeat(129), 'sort', {}, grants())).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
  })

  it('rejects non-JSON arguments at the boundary', async () => {
    const pool = makePool()
    await expect(pool.run('t', 'sort', { fn: (): void => undefined }, grants())).rejects.toThrow(
      /never cross the sandbox boundary/
    )
    const cyclic: Record<string, unknown> = { items: [1] }
    cyclic.self = cyclic
    await expect(pool.run('t', 'sort', cyclic, grants())).rejects.toThrow(/cyclic structure/)
    await expect(pool.run('t', 'sort', { x: Number.NaN }, grants())).rejects.toThrow(/NaN\/Infinity/)
    await expect(pool.run('t', 'sort', { items: [1], extra: undefined }, grants())).rejects.toThrow(
      /never cross the sandbox boundary/
    )
  })

  it('rejects run grants looser than the pool ceilings', async () => {
    const pool = makePool()
    await expect(
      pool.run('t', 'sort', {}, grants({ cpuSeconds: 5.1 }))
    ).rejects.toMatchObject({ code: 'CAPABILITY_INVALID' })
    await expect(
      pool.run('t', 'sort', {}, grants({ memoryMb: 513 }))
    ).rejects.toMatchObject({ code: 'CAPABILITY_INVALID' })
    await expect(
      pool.run('t', 'sort', {}, grants({ timeoutMs: 5_001 }))
    ).rejects.toMatchObject({ code: 'CAPABILITY_INVALID' })
    expect(pool.stats().runs).toBe(0)
  })

  it('rejects malformed run grants', async () => {
    const pool = makePool()
    await expect(pool.run('t', 'sort', {}, grants({ cpuSeconds: -1 }))).rejects.toMatchObject({
      code: 'CAPABILITY_INVALID'
    })
    await expect(pool.run('t', 'sort', {}, grants({ memoryMb: 1.5 }))).rejects.toMatchObject({
      code: 'CAPABILITY_INVALID'
    })
  })
})

// ---------------------------------------------------------------------------
// Failure, timeout and ceiling violations
// ---------------------------------------------------------------------------

describe('failure and ceiling paths', () => {
  it('propagates worker task failures as failed runs', async () => {
    const pool = makePool()
    const run = await pool.run('t.boom', 'boom', {}, grants())
    expectTerminalRun(run, 'failed')
    expect(run.exitCode).toBeNull()
    expect(run.violations).toEqual([])
  })

  it('fails runs whose result is not JSON-safe', async () => {
    const pool = makePool()
    const run = await pool.run('t.leak', 'leaky', {}, grants())
    expectTerminalRun(run, 'failed')
  })

  it('times out a long busy loop and records a time violation', async () => {
    const pool = makePool()
    const started = Date.now()
    const run = await pool.run(
      't.spin',
      'spin',
      { ms: 4_000 },
      grants({ timeoutMs: 250 })
    )
    const wall = Date.now() - started
    expectTerminalRun(run, 'timeout')
    expect(run.violations).toHaveLength(1)
    expect(run.violations[0]?.kind).toBe('time')
    expect(run.violations[0]?.detail).toMatch(/exceeded the 250ms wall-clock ceiling/)
    expect(pool.stats().violations).toBe(1)
    expect(wall).toBeLessThan(2_000)
  })

  it('violates on a CPU ceiling breach (monitor or post-hoc path)', async () => {
    const pool = makePool()
    const run = await pool.run(
      't.spin',
      'spin',
      { ms: 400 },
      grants({ cpuSeconds: 0.08, timeoutMs: 3_000 })
    )
    expectTerminalRun(run, 'violated')
    const cpuViolation = run.violations.find((v) => v.kind === 'cpu')
    expect(cpuViolation).toBeDefined()
    expect(cpuViolation?.detail).toMatch(/cpu/i)
    expect(pool.stats().violations).toBeGreaterThanOrEqual(1)
  })

  it('violates on a memory ceiling breach', async () => {
    const pool = makePool()
    // the yielding task keeps the worker's event loop alive so the RSS
    // sampler can actually fire during the run
    const run = await pool.run(
      't.yield',
      'yield',
      { ms: 400 },
      grants({ memoryMb: 1, timeoutMs: 3_000 })
    )
    expectTerminalRun(run, 'violated')
    const memoryViolation = run.violations.find((v) => v.kind === 'memory')
    expect(memoryViolation).toBeDefined()
    expect(memoryViolation?.detail).toMatch(/rss .*MB exceeds the 1MB ceiling/)
  })

  it('records violations in stats and history', async () => {
    const pool = makePool()
    await pool.run('t.boom', 'boom', {}, grants())
    await pool.run('t.spin', 'spin', { ms: 4_000 }, grants({ timeoutMs: 200 }))
    const stats = pool.stats()
    expect(stats.runs).toBe(2)
    expect(stats.violations).toBe(1)
    expect(pool.history()).toHaveLength(2)
    expect(pool.history().map((r) => r.status)).toEqual(['failed', 'timeout'])
  })
})

// ---------------------------------------------------------------------------
// Pool reuse, concurrency and queueing
// ---------------------------------------------------------------------------

describe('pool reuse and concurrency', () => {
  it('reuses one worker across sequential runs', async () => {
    const pool = makePool({ maxWorkers: 4 })
    await pool.run('t', 'sort', { items: [2, 1] }, grants())
    await pool.run('t', 'sort', { items: [4, 3] }, grants())
    const stats = pool.stats()
    expect(stats.workers).toBe(1)
    expect(stats.idleWorkers).toBe(1)
    expect(stats.active).toBe(0)
    expect(stats.runs).toBe(2)
  })

  it('spawns one worker per concurrent run up to maxWorkers', async () => {
    const pool = makePool({ maxWorkers: 2 })
    const [a, b] = await Promise.all([
      pool.run('t', 'spin', { ms: 250 }, grants()),
      pool.run('t', 'spin', { ms: 250 }, grants())
    ])
    expect(a.status).toBe('completed')
    expect(b.status).toBe('completed')
    const stats = pool.stats()
    expect(stats.workers).toBe(2)
    expect(stats.idleWorkers).toBe(2)
    expect(stats.runs).toBe(2)
  })

  it('queues runs beyond maxWorkers instead of overloading', async () => {
    const pool = makePool({ maxWorkers: 1 })
    const [a, b] = await Promise.all([
      pool.run('t', 'spin', { ms: 200 }, grants()),
      pool.run('t', 'spin', { ms: 200 }, grants())
    ])
    expect(a.status).toBe('completed')
    expect(b.status).toBe('completed')
    expect(pool.stats().workers).toBe(1)
    expect(pool.stats().runs).toBe(2)
  })

  it('keeps the pool healthy after a violation terminates a worker', async () => {
    const pool = makePool({ maxWorkers: 2 })
    // the memory breach terminates its worker; the pool must spawn a fresh
    // one for the next run
    const violated = await pool.run('t.yield', 'yield', { ms: 200 }, grants({ memoryMb: 1, timeoutMs: 3_000 }))
    expect(violated.status).toBe('violated')
    const recovered = await pool.run('t', 'sort', { items: [1] }, grants())
    expect(recovered.status).toBe('completed')
    expect(pool.stats().runs).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// runWasm — the sovereign module gate
// ---------------------------------------------------------------------------

describe('runWasm', () => {
  const VALID = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
  const INVALID = new Uint8Array([0x00, 0x61, 0x73, 0x6e, 0x01, 0x00, 0x00, 0x00])

  it('runs the digest task for a valid module', async () => {
    const pool = makePool()
    const { run, report } = await pool.runWasm('tool.wasm', VALID, grants())
    expect(run.status).toBe('completed')
    expect(report.valid).toBe(true)
    expect(report.digest).toBe(createHash('sha256').update(VALID).digest('hex'))
    expect(pool.stats().runs).toBe(1)
  })

  it('fails closed for an invalid module before any worker is spawned', async () => {
    const pool = makePool()
    const { run, report } = await pool.runWasm('tool.wasm', INVALID, grants())
    expect(run.status).toBe('failed')
    expect(report.valid).toBe(false)
    expect(report.errors.length).toBeGreaterThan(0)
    // no worker was ever created: the module never crossed the gate
    expect(pool.stats().workers).toBe(0)
    expect(pool.stats().runs).toBe(1)
    expect(pool.history()).toHaveLength(1)
  })

  it('rejects non-Uint8Array module input', async () => {
    const pool = makePool()
    await expect(pool.runWasm('t', 'x' as unknown as Uint8Array, grants())).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
  })

  it('enforces run grants inside the wasm path too', async () => {
    const pool = makePool()
    await expect(pool.runWasm('t', VALID, grants({ memoryMb: 999 }))).rejects.toMatchObject({
      code: 'CAPABILITY_INVALID'
    })
  })
})

// ---------------------------------------------------------------------------
// Shutdown semantics
// ---------------------------------------------------------------------------

describe('shutdown', () => {
  it('fails in-flight runs and refuses later ones', async () => {
    const pool = new MicroVm({ limits: POOL_LIMITS, tasks: TASKS })
    const pending = pool.run('t', 'spin', { ms: 2_000 }, grants())
    // Wait until the worker has actually picked the task up (a fixed sleep
    // races worker startup under parallel test load), then shut down.
    const deadline = Date.now() + 5_000
    while (pool.stats().active === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await pool.shutdown()
    const run = await pending
    expect(run.status).toBe('failed')
    expect(run.violations[0]?.kind).toBe('time')
    expect(run.violations[0]?.detail).toMatch(/sandbox shut down while the task was running/)
    await expect(pool.run('t', 'sort', { items: [1] }, grants())).rejects.toMatchObject({
      code: 'CANCELLED'
    })
  })

  it('is idempotent', async () => {
    const pool = new MicroVm({ limits: POOL_LIMITS, tasks: TASKS })
    await pool.run('t', 'sort', { items: [1] }, grants())
    await pool.shutdown()
    await expect(pool.shutdown()).resolves.toBeUndefined()
  })

  it('is safe to call while runs are queued behind busy workers', async () => {
    const pool = new MicroVm({ limits: POOL_LIMITS, tasks: TASKS, maxWorkers: 1 })
    const first = pool.run('t', 'spin', { ms: 300 }, grants())
    const second = pool.run('t', 'sort', { items: [1] }, grants())
    // attach the rejection assertion up front so shutdown's flush of the
    // queued waiter never becomes an unhandled rejection
    const secondRefused = expect(second).rejects.toMatchObject({ code: 'CANCELLED' })
    // Wait until the first run actually occupies the worker (a fixed sleep
    // races worker startup under parallel test load), then shut down.
    const deadline = Date.now() + 5_000
    while (pool.stats().active === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await pool.shutdown()
    const a = await first
    expect(a.status).toBe('failed')
    expect(a.violations[0]?.detail).toMatch(/sandbox shut down/)
    // the queued run never reached a worker; shutdown refuses it loudly
    await secondRefused
  })
})

// ---------------------------------------------------------------------------
// nowMicros
// ---------------------------------------------------------------------------

describe('nowMicros', () => {
  it('is a monotonic-ish microsecond clock', async () => {
    const { nowMicros } = await import('./microvm')
    const a = nowMicros()
    await new Promise((resolve) => setTimeout(resolve, 5))
    const b = nowMicros()
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(a)
  })
})

// ---------------------------------------------------------------------------
// Defensive: SelfImpulseError surface
// ---------------------------------------------------------------------------

describe('error surfaces', () => {
  it('pool rejections carry the expected error code', async () => {
    const pool = makePool()
    try {
      await pool.run('t', 'nope', {}, grants())
      expect.unreachable('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(SelfImpulseError)
      expect((e as SelfImpulseError).code).toBe('INVALID_INPUT')
    }
  })
})
