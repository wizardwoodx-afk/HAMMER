/**
 * SelfImpulse — behavioral tests for `@main/durable/supervisor`.
 *
 * The supervisor decides whether a crashing task gets restarted or sealed,
 * so every test drives a full crash/restart timeline on the virtual clock:
 * backoff with jitter bounds, the seal circuit breaker, crash-loop
 * escalation, the heartbeat watchdog (monotonic clock), manual restart
 * semantics and orderly stop.
 */

import { describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { ManualScheduler } from './scheduler'
import { TaskSupervisor } from './supervisor'
import type { SupervisorEvent, WatchedProcess, WatchedTask } from './supervisor'

/** A controllable process handle: the test decides when it exits. */
class FakeProcess implements WatchedProcess {
  private exitCallback: ((info: { code: number | null; signal: string | null }) => void) | null = null
  stopCalls = 0
  constructor(private readonly exitOnStop = true) {}
  onExit(callback: (info: { code: number | null; signal: string | null }) => void): () => void {
    this.exitCallback = callback
    return () => {
      this.exitCallback = null
    }
  }
  stop(): void {
    this.stopCalls += 1
    if (this.exitOnStop && this.exitCallback !== null) this.exitCallback({ code: null, signal: 'SIGTERM' })
  }
  crash(code = 1): void {
    this.exitCallback?.({ code, signal: null })
  }
}

interface Harness {
  scheduler: ManualScheduler
  events: SupervisorEvent[]
  supervisor: TaskSupervisor
  processes: FakeProcess[]
  task: WatchedTask
}

function harness(policy = {}, options: { rand?: () => number; exitOnStop?: boolean } = {}): Harness {
  const scheduler = new ManualScheduler()
  const events: SupervisorEvent[] = []
  const supervisor = new TaskSupervisor({
    scheduler,
    ...(options.rand !== undefined ? { rand: options.rand } : {}),
    onEvent: (event) => events.push(event)
  })
  const processes: FakeProcess[] = []
  const task = supervisor.register(
    'worker',
    () => {
      const proc = new FakeProcess(options.exitOnStop ?? true)
      processes.push(proc)
      return proc
    },
    policy
  )
  return { scheduler, events, supervisor, processes, task }
}

/** Advance the virtual clock to the scheduled restart and let it spawn. */
function advanceToRestart(h: Harness): void {
  const scheduled = h.events.filter((e): e is Extract<SupervisorEvent, { type: 'restart-scheduled' }> => e.type === 'restart-scheduled')
  const last = scheduled[scheduled.length - 1]
  expect(last).toBeDefined()
  h.scheduler.advance(last.delayMs)
}

describe('TaskSupervisor', () => {
  it('starts a task and reports it running', () => {
    const h = harness()
    h.task.start()
    expect(h.processes).toHaveLength(1)
    expect(h.task.status().state).toBe('running')
    expect(h.events.map((e) => e.type)).toContain('started')
  })

  it('schedules an exponential-backoff restart after a crash and respawns', () => {
    const h = harness({ backoffBaseMs: 100, backoffFactor: 2, jitterRatio: 0, maxRestarts: 10 })
    h.task.start()
    h.processes[0].crash()
    const scheduled = h.events.find((e): e is Extract<SupervisorEvent, { type: 'restart-scheduled' }> => e.type === 'restart-scheduled')
    expect(scheduled?.delayMs).toBe(100)
    expect(h.task.status().state).toBe('backoff')
    h.scheduler.advance(100)
    expect(h.processes).toHaveLength(2)
    expect(h.task.status().restarts).toBe(1)
    // Second crash doubles the delay.
    h.processes[1].crash()
    const delays = h.events.filter((e): e is Extract<SupervisorEvent, { type: 'restart-scheduled' }> => e.type === 'restart-scheduled').map((e) => e.delayMs)
    expect(delays).toEqual([100, 200])
  })

  it('applies jitter inside the documented bounds', () => {
    for (const [rand, expected] of [
      [() => 0, 75],
      [() => 1, 125]
    ] as const) {
      const h = harness({ backoffBaseMs: 100, jitterRatio: 0.25 }, { rand })
      h.task.start()
      h.processes[0].crash()
      const scheduled = h.events.find((e): e is Extract<SupervisorEvent, { type: 'restart-scheduled' }> => e.type === 'restart-scheduled')
      expect(scheduled?.delayMs).toBe(expected)
    }
  })

  it('seals after maxRestarts crashes and can be unsealed', () => {
    const h = harness({ maxRestarts: 3, jitterRatio: 0, backoffBaseMs: 10 })
    const sealed: string[] = []
    h.task.onSealed((status) => sealed.push(status.name))
    h.task.start()
    for (let i = 0; i < 3; i++) {
      h.processes[i].crash()
      if (i < 2) advanceToRestart(h)
    }
    expect(h.task.status().state).toBe('sealed')
    expect(sealed).toEqual(['worker'])
    expect(() => h.task.start()).toThrow(/sealed/)
    h.task.unseal()
    h.task.start()
    expect(h.task.status().state).toBe('running')
    expect(h.task.status().restarts).toBe(0)
  })

  it('escalates a crash loop once per window', () => {
    const h = harness({ maxRestarts: 100, crashLoopRestarts: 2, crashLoopWindowMs: 1000, jitterRatio: 0, backoffBaseMs: 1 })
    const loops: number[] = []
    h.task.onCrashLoop((info) => loops.push(info.restartsInWindow))
    h.task.start()
    h.processes[0].crash()
    advanceToRestart(h)
    h.processes[1].crash()
    expect(loops).toEqual([2])
    // A third crash in the same window does not escalate again.
    advanceToRestart(h)
    h.processes[2].crash()
    expect(loops).toEqual([2])
    // After the window rolls past, two fresh crashes escalate again.
    h.scheduler.advance(1000)
    advanceToRestart(h)
    h.processes[3].crash()
    expect(loops).toEqual([2])
    advanceToRestart(h)
    h.processes[4].crash()
    expect(loops).toEqual([2, 2])
  })

  it('watchdog: a task that stops heartbeating is stopped and restarted', () => {
    const h = harness({ heartbeatTimeoutMs: 100, heartbeatCheckIntervalMs: 50, jitterRatio: 0, backoffBaseMs: 10, maxRestarts: 10 })
    h.task.start()
    h.scheduler.advance(50)
    expect(h.task.status().state).toBe('running')
    h.scheduler.advance(100) // t=150: last heartbeat 0, 150 > 100
    expect(h.events.some((e) => e.type === 'heartbeat-missed')).toBe(true)
    expect(h.task.status().restarts).toBe(1)
  })

  it('watchdog: heartbeats keep the task alive', () => {
    const scheduler = new ManualScheduler()
    const events: SupervisorEvent[] = []
    const supervisor = new TaskSupervisor({ scheduler, onEvent: (e) => events.push(e) })
    let heartbeat: (() => void) | null = null
    supervisor.register(
      'alive',
      (ctx) => {
        heartbeat = ctx.heartbeat
        return new FakeProcess()
      },
      { heartbeatTimeoutMs: 100, heartbeatCheckIntervalMs: 40 }
    ).start()
    for (let i = 0; i < 10; i++) {
      scheduler.advance(40)
      heartbeat?.()
    }
    expect(events.some((e) => e.type === 'heartbeat-missed')).toBe(false)
  })

  it('manual restart is intentional: no backoff, no restart-count bump', () => {
    const h = harness()
    h.task.start()
    h.task.restart()
    expect(h.processes).toHaveLength(2)
    expect(h.task.status().restarts).toBe(0)
    expect(h.task.status().state).toBe('running')
    expect(h.events.some((e) => e.type === 'restart-scheduled')).toBe(false)
  })

  it('stop is orderly: no restart, state stopped', () => {
    const h = harness()
    h.task.start()
    h.task.stop()
    expect(h.task.status().state).toBe('stopped')
    h.scheduler.advance(100_000)
    expect(h.processes).toHaveLength(1)
    expect(h.events.some((e) => e.type === 'restart-scheduled')).toBe(false)
  })

  it('a spawn failure is a crash: it enters backoff', () => {
    const scheduler = new ManualScheduler()
    const events: SupervisorEvent[] = []
    const supervisor = new TaskSupervisor({ scheduler, onEvent: (e) => events.push(e) })
    let calls = 0
    const task = supervisor.register('flaky', () => {
      calls += 1
      if (calls === 1) throw new Error('cannot spawn')
      return new FakeProcess()
    })
    task.start()
    expect(events.some((e) => e.type === 'spawn-failed')).toBe(true)
    expect(task.status().state).toBe('backoff')
    scheduler.runAll()
    expect(calls).toBe(2)
    expect(task.status().state).toBe('running')
  })

  it('rejects duplicate registration and invalid policies', () => {
    const h = harness()
    expect(() => h.supervisor.register('worker', () => new FakeProcess())).toThrow(/already registered/)
    for (const bad of [
      { maxRestarts: 0 },
      { backoffBaseMs: 0 },
      { backoffFactor: 0.5 },
      { jitterRatio: 1 },
      { crashLoopRestarts: 1 },
      { crashLoopWindowMs: 0 },
      { heartbeatTimeoutMs: -1 }
    ]) {
      try {
        h.supervisor.register(`bad-${JSON.stringify(bad)}`, () => new FakeProcess(), bad)
        expect.unreachable('should have thrown')
      } catch (e) {
        expect(isSelfImpulseError(e)).toBe(true)
      }
    }
  })

  it('lists tasks sorted and shuts everything down', () => {
    const scheduler = new ManualScheduler()
    const supervisor = new TaskSupervisor({ scheduler })
    supervisor.register('zeta', () => new FakeProcess())
    supervisor.register('alpha', () => new FakeProcess())
    expect(supervisor.listTasks().map((t) => t.name)).toEqual(['alpha', 'zeta'])
    expect(supervisor.taskCount).toBe(2)
    expect(supervisor.task('alpha')).not.toBeNull()
    expect(supervisor.task('missing')).toBeNull()
    supervisor.shutdownAll()
  })
})
