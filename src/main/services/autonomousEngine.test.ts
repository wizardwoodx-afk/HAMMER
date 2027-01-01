import { describe, it, expect, vi, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'

vi.mock('../paths', () => ({
  getPaths: () => ({
    root: 'C:/temp/test-autonomous-root'
  })
}))

vi.mock('../store', () => ({
  store: {
    createTask: vi.fn().mockResolvedValue({ id: 'task_mock_123' }),
    listAllTasks: vi.fn().mockReturnValue([]),
    getPublicSettings: vi.fn().mockReturnValue({ defaultPermissionMode: 'manual' })
  }
}))

import {
  selfImpulseAutonomousEngine,
  SelfImpulseAutonomousEngine,
  SUB_AGENT_DIRECTIVES
} from './autonomousEngine'
import type { AutonomousRoutine } from './autonomousEngine'
import type { Task } from '@shared/types'
import { channelService } from './channels'

describe('SelfImpulseAutonomousEngine', () => {
  let fileStore: Record<string, string>

  beforeEach(() => {
    vi.restoreAllMocks()
    fileStore = {}

    vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined)
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
      const [path, data] = args
      fileStore[String(path)] = String(data)
    })
    /* saveRoutines writes a temp file then renames it over the target. */
    vi.spyOn(fs, 'rename').mockImplementation(async (...args: Parameters<typeof fs.rename>) => {
      const [from, to] = args
      fileStore[String(to)] = fileStore[String(from)]
      delete fileStore[String(from)]
    })
    vi.spyOn(fs, 'readFile').mockImplementation(async (...args: Parameters<typeof fs.readFile>) => {
      const stored = fileStore[String(args[0])]
      if (stored) return stored as unknown as Awaited<ReturnType<typeof fs.readFile>>
      const missing: NodeJS.ErrnoException = new Error('ENOENT')
      missing.code = 'ENOENT'
      throw missing
    })
  })

  it('schedules a routine with a custom trigger', async () => {
    const routine = await selfImpulseAutonomousEngine.scheduleRoutine({
      name: 'Security Sweep Test',
      taskObjective: 'Scan dependencies for known vulnerabilities',
      triggerType: 'git_commit',
      eventPattern: 'commit:*'
    })

    expect(routine).toBeDefined()
    expect(routine.id).toMatch(/^routine_/)
    expect(routine.triggerType).toBe('git_commit')
    expect(routine.eventPattern).toBe('commit:*')
    expect(routine.enabled).toBe(true)

    const list = await selfImpulseAutonomousEngine.listRoutines()
    const found = list.find((r) => r.id === routine.id)
    expect(found).toBeDefined()
    expect(found?.name).toBe('Security Sweep Test')
  })

  it('executes matching routines on event trigger and broadcasts to channels', async () => {
    const broadcastSpy = vi
      .spyOn(channelService, 'broadcastNotification')
      .mockResolvedValue({ sent: 1, errors: [] })
    /* The composition root registers the real runtime; a routine must
     * actually RUN its task through it, not just create a draft. */
    const sendMessage = vi.fn().mockResolvedValue(undefined)
    selfImpulseAutonomousEngine.setRoutineRunner({ sendMessage })

    try {
      const routine = await selfImpulseAutonomousEngine.scheduleRoutine({
        name: 'Event-Driven Deploy Routine',
        taskObjective: 'Run sanity verification after deployment',
        triggerType: 'event',
        eventPattern: 'deploy_success'
      })

      const triggered = await selfImpulseAutonomousEngine.triggerEvent('hook', 'deploy_success', {
        env: 'production'
      })

      expect(triggered.length).toBeGreaterThan(0)
      const match = triggered.find((r) => r.id === routine.id)
      expect(match).toBeDefined()
      expect(match?.name).toBe('Event-Driven Deploy Routine')
      expect(broadcastSpy).toHaveBeenCalled()
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: 'task_mock_123',
          text: expect.stringContaining('Run sanity verification after deployment')
        })
      )

      await selfImpulseAutonomousEngine.cancelRoutine(routine.id)
    } finally {
      selfImpulseAutonomousEngine.setRoutineRunner(null)
    }
  })

  it('refuses to mint an orphan task when no runtime is registered', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    engine.setRoutineRunner(null)
    const onError = vi.fn()
    engine.on('routineError', onError)
    const { store } = await import('../store')
    const createSpy = vi.spyOn(store, 'createTask')

    const result = await (
      engine as unknown as {
        executeRoutine: (routine: AutonomousRoutine) => Promise<Task | null>
      }
    ).executeRoutine({
      id: 'routine_no_runner',
      name: 'No Runner',
      cronOrInterval: 'every 60m',
      intervalMinutes: 60,
      taskObjective: 'Do the thing',
      mode: 'cowork',
      enabled: true,
      nextRun: new Date().toISOString(),
      createdAt: new Date().toISOString()
    })

    expect(result).toBeNull()
    expect(createSpy).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalled()
  })

  it('exposes directives for the three common sub-agent roles', () => {
    const roles = ['research', 'verify', 'analyze'] as const
    for (const role of roles) {
      expect(SUB_AGENT_DIRECTIVES[role].label).toBeTruthy()
      expect(SUB_AGENT_DIRECTIVES[role].systemPrompt).toContain('Do not address the user or delegate further')
    }
    expect(SUB_AGENT_DIRECTIVES.research.systemPrompt).toContain('read-only ones listed in your run tool policy')
    expect(SUB_AGENT_DIRECTIVES.verify.systemPrompt).toContain('criteria')
    expect(SUB_AGENT_DIRECTIVES.analyze.systemPrompt).toContain('findings')
    expect(Object.keys(SUB_AGENT_DIRECTIVES)).toHaveLength(3)
  })

  it('cancels scheduled routines cleanly', async () => {
    const routine = await selfImpulseAutonomousEngine.scheduleRoutine({
      name: 'Temporary Routine',
      taskObjective: 'Quick test'
    })

    const cancelled = await selfImpulseAutonomousEngine.cancelRoutine(routine.id)
    expect(cancelled).toBe(true)

    const list = await selfImpulseAutonomousEngine.listRoutines()
    expect(list.some((r) => r.id === routine.id)).toBe(false)
  })

  it('uses only the two product modes and defaults to Work', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    const defaults = await engine.scheduleRoutine({ name: 'Default', taskObjective: 'Do the work' })
    expect(defaults.mode).toBe('cowork')

    const thinking = await engine.scheduleRoutine({ name: 'Think', taskObjective: 'Think it through', mode: 'chat' })
    expect(thinking.mode).toBe('chat')
    await engine.cancelRoutine(defaults.id)
    await engine.cancelRoutine(thinking.id)
  })

  it('retries a transient routine-load failure instead of pinning an empty set', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    const stored = {
      id: 'routine_persisted',
      name: 'Persisted',
      cronOrInterval: 'every 60m',
      intervalMinutes: 60,
      taskObjective: 'Keep working',
      mode: 'cowork',
      enabled: true,
      nextRun: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString()
    }

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(fs, 'readFile')
      .mockRejectedValueOnce(new Error('EIO'))
      .mockResolvedValueOnce(
        JSON.stringify([stored]) as unknown as Awaited<ReturnType<typeof fs.readFile>>
      )

    expect(await engine.listRoutines()).toHaveLength(0)
    const afterRetry = await engine.listRoutines()
    expect(afterRetry).toHaveLength(1)
    expect(afterRetry[0].id).toBe('routine_persisted')
  })

  it('surfaces a failed routine check instead of leaving an unhandled rejection', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    const path = join('C:/temp/test-autonomous-root', 'autonomous-routines.json')
    fileStore[path] = JSON.stringify([
      {
        id: 'routine_due',
        name: 'Due',
        cronOrInterval: 'every 60m',
        intervalMinutes: 60,
        taskObjective: 'Run now',
        mode: 'cowork',
        enabled: true,
        nextRun: new Date(Date.now() - 60_000).toISOString(),
        createdAt: new Date().toISOString()
      }
    ])
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(fs, 'writeFile').mockRejectedValue(new Error('disk full'))
    engine.setRoutineRunner({ sendMessage: vi.fn().mockResolvedValue(undefined) })

    await (engine as unknown as { loadRoutines: () => Promise<void> }).loadRoutines()
    const onError = vi.fn()
    engine.on('routineError', onError)
    ;(engine as unknown as { tick: () => void }).tick()
    await new Promise((resolve) => setImmediate(resolve))

    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('survives a throwing event listener and still runs due routines that beat', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    const path = join('C:/temp/test-autonomous-root', 'autonomous-routines.json')
    fileStore[path] = JSON.stringify([
      {
        id: 'routine_beat',
        name: 'Beat',
        cronOrInterval: 'every 60m',
        intervalMinutes: 60,
        taskObjective: 'Run now',
        mode: 'cowork',
        enabled: true,
        nextRun: new Date(Date.now() - 60_000).toISOString(),
        createdAt: new Date().toISOString()
      }
    ])
    const sendMessage = vi.fn().mockResolvedValue(undefined)
    engine.setRoutineRunner({ sendMessage })
    await (engine as unknown as { loadRoutines: () => Promise<void> }).loadRoutines()
    engine.on('event', () => {
      throw new Error('bad observer')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(() => (engine as unknown as { tick: () => void }).tick()).not.toThrow()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('does not start a second routine check while one is still in flight', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    const path = join('C:/temp/test-autonomous-root', 'autonomous-routines.json')
    fileStore[path] = JSON.stringify([
      {
        id: 'routine_slow',
        name: 'Slow',
        cronOrInterval: 'every 60m',
        intervalMinutes: 60,
        taskObjective: 'Run now',
        mode: 'cowork',
        enabled: true,
        nextRun: new Date(Date.now() - 60_000).toISOString(),
        createdAt: new Date().toISOString()
      }
    ])
    let releaseSend!: () => void
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve
    })
    const sendMessage = vi.fn().mockImplementation(async () => {
      await sendGate
    })
    engine.setRoutineRunner({ sendMessage })
    await (engine as unknown as { loadRoutines: () => Promise<void> }).loadRoutines()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const tick = (engine as unknown as { tick: () => void }).tick.bind(engine)

    tick()
    await new Promise((resolve) => setImmediate(resolve))
    tick()
    await new Promise((resolve) => setImmediate(resolve))
    releaseSend()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))

    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('continues to later routines when saving one due routine fails', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    const path = join('C:/temp/test-autonomous-root', 'autonomous-routines.json')
    const due = (id: string, name: string) => ({
      id,
      name,
      cronOrInterval: 'every 60m',
      intervalMinutes: 60,
      taskObjective: `Objective ${name}`,
      mode: 'cowork',
      enabled: true,
      nextRun: new Date(Date.now() - 60_000).toISOString(),
      createdAt: new Date().toISOString()
    })
    fileStore[path] = JSON.stringify([due('routine_first', 'First'), due('routine_second', 'Second')])
    const sendMessage = vi.fn().mockResolvedValue(undefined)
    engine.setRoutineRunner({ sendMessage })
    await (engine as unknown as { loadRoutines: () => Promise<void> }).loadRoutines()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Fail only the first save attempt (for the first routine); later saves
    // succeed against the same in-memory file store as the outer mock.
    let writes = 0
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
      writes += 1
      if (writes === 1) throw new Error('disk full')
      fileStore[String(args[0])] = String(args[1])
    })

    ;(engine as unknown as { tick: () => void }).tick()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))

    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it('falls back to a 60-minute interval for non-positive or non-finite intervals', async () => {
    const engine = new SelfImpulseAutonomousEngine()
    for (const bad of [-5, Number.POSITIVE_INFINITY, Number.NaN]) {
      const routine = await engine.scheduleRoutine({
        name: `Bad interval ${String(bad)}`,
        taskObjective: 'Do work',
        intervalMinutes: bad
      })
      expect(routine.intervalMinutes).toBe(60)
      expect(Number.isFinite(Date.parse(routine.nextRun))).toBe(true)
      await engine.cancelRoutine(routine.id)
    }
  })

  it('clears its heartbeat timer on stop and does not start a second one', () => {
    const engine = new SelfImpulseAutonomousEngine()
    engine.start()
    const internals = engine as unknown as {
      heartbeatTimer: NodeJS.Timeout | null
      running: boolean
    }
    const first = internals.heartbeatTimer
    expect(first).not.toBeNull()
    engine.start()
    expect(internals.heartbeatTimer).toBe(first)

    engine.stop()
    expect(internals.heartbeatTimer).toBeNull()
    expect(internals.running).toBe(false)
  })
})
