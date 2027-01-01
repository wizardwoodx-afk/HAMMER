import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MindRoutines,
  cadenceById,
  type RoutineEnginePort,
  type RoutineLike,
} from './mindRoutines'

function fakeEngine(seed: RoutineLike[] = []): RoutineEnginePort & { store: RoutineLike[]; scheduled: unknown[] } {
  const store = [...seed]
  const scheduled: unknown[] = []
  let n = 0
  return {
    store,
    scheduled,
    async listRoutines() {
      return [...store]
    },
    async scheduleRoutine(input) {
      scheduled.push(input)
      n += 1
      const routine: RoutineLike = {
        id: `routine_${n}`,
        name: input.name,
        cronOrInterval: input.cronOrInterval ?? 'every 60m',
        intervalMinutes: input.intervalMinutes ?? 60,
        taskObjective: input.taskObjective,
        engineId: input.engineId,
        enabled: true,
        nextRun: new Date(Date.now() + 60_000).toISOString(),
        createdAt: new Date().toISOString(),
      }
      store.push(routine)
      return routine
    },
    async cancelRoutine(id) {
      const idx = store.findIndex((r) => r.id === id)
      if (idx < 0) return false
      store.splice(idx, 1)
      return true
    },
    async setRoutineEnabled(id, enabled) {
      const r = store.find((x) => x.id === id)
      if (!r) return false
      r.enabled = enabled
      return true
    },
    async runRoutineNow(id) {
      return store.some((r) => r.id === id)
        ? { ok: true, taskId: `task-${id}` }
        : { ok: false, error: 'missing' }
    },
  }
}

describe('MindRoutines', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'si-routines-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('creates a routine stamped with its mind and cadence', async () => {
    const engine = fakeEngine()
    const routines = new MindRoutines(engine, dir)
    const created = await routines.create('personal', {
      name: 'Morning brief',
      taskObjective: 'Summarise the day',
      cadenceId: 'daily',
    })
    expect(created.mind).toBe('personal')
    expect(created.intervalMinutes).toBe(1440)
    expect(engine.scheduled[0]).toMatchObject({ engineId: 'personal', intervalMinutes: 1440 })
    expect(existsSync(join(dir, 'mind-routines.json'))).toBe(true)
  })

  it('lists only the requested mind, falling back to engineId for unstamped routines', async () => {
    const engine = fakeEngine([
      {
        id: 'legacy-home',
        name: 'Old home thing',
        cronOrInterval: 'every 60m',
        intervalMinutes: 60,
        taskObjective: 'x',
        engineId: 'personal',
        enabled: true,
        nextRun: '2999-01-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ])
    const routines = new MindRoutines(engine, dir)
    await routines.create('work', { name: 'Work sweep', taskObjective: 'y', cadenceId: 'hourly' })
    expect((await routines.list('personal')).map((r) => r.id)).toEqual(['legacy-home'])
    expect((await routines.list('work')).map((r) => r.name)).toEqual(['Work sweep'])
  })

  it('records last-run outcome after runNow', async () => {
    const engine = fakeEngine()
    const routines = new MindRoutines(engine, dir)
    const created = await routines.create('work', {
      name: 'Sweep',
      taskObjective: 'tidy',
      cadenceId: 'hourly',
    })
    const result = await routines.runNow(created.id)
    expect(result.ok).toBe(true)
    const listed = await routines.list('work')
    expect(listed[0]?.lastStatus).toBe('started')
    expect(listed[0]?.lastTaskId).toBe(`task-${created.id}`)
    expect(listed[0]?.lastRunAt).toBeTruthy()
  })

  it('removes the sidecar stamp with the routine', async () => {
    const engine = fakeEngine()
    const routines = new MindRoutines(engine, dir)
    const created = await routines.create('personal', {
      name: 'Temp',
      taskObjective: 'go',
      cadenceId: 'weekly',
    })
    expect(await routines.remove(created.id)).toBe(true)
    expect(await routines.list('personal')).toEqual([])
    expect(engine.store).toHaveLength(0)
  })

  it('resolves cadence presets and defaults unknown ones to hourly', () => {
    expect(cadenceById('daily').minutes).toBe(1440)
    expect(cadenceById('nonsense').id).toBe('hourly')
  })
})
