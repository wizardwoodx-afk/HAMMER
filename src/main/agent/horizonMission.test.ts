import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  cancelHorizonMission,
  HorizonMissionStore,
  isStepStalled,
  resumeHorizonMission,
  runHorizonMission,
  type HorizonStep
} from './horizonMission'

let dir: string
let store: HorizonMissionStore
let clock: number

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'horizon-'))
  store = new HorizonMissionStore(() => dir)
  clock = Date.parse('2026-12-11T12:00:00.000Z')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const noSleep = async () => undefined

describe('horizon mission runner', () => {
  it('decomposes a goal and executes every runnable step in dependency order', async () => {
    const mission = await store.create('Write the release notes. Then tag the version.')
    const order: string[] = []
    const done = await runHorizonMission(store, mission.id, {
      now: () => clock,
      sleep: noSleep,
      executeStep: async (step: HorizonStep) => {
        order.push(step.title)
        return { taskId: `task_${step.id}` }
      }
    })
    // The human-review node pauses the mission before execution finishes.
    expect(done.status).toBe('awaiting_human')
    const gather = order.findIndex((t) => t.startsWith('Gather inputs'))
    const draft = order.findIndex((t) => t.startsWith('Draft the approach'))
    expect(gather).toBeGreaterThanOrEqual(0)
    expect(draft).toBeGreaterThan(gather)
    // Every executed step is checkpointed done in the store.
    const persisted = store.get(mission.id)!
    for (const title of order) {
      expect(persisted.steps.find((s) => s.title === title)?.status).toBe('done')
    }
  })

  it('resuming past the human step runs the mission to completion', async () => {
    const mission = await store.create('Ship the thing.')
    const exec = async () => ({})
    await runHorizonMission(store, mission.id, { now: () => clock, sleep: noSleep, executeStep: exec })
    const finished = await resumeHorizonMission(store, mission.id, {
      now: () => clock,
      sleep: noSleep,
      executeStep: exec
    })
    expect(finished.status).toBe('done')
    expect(finished.steps.every((s) => s.status === 'done')).toBe(true)
  })

  it('retries a failing step with backoff, then blocks with a recovery note', async () => {
    const mission = await store.create('Doomed goal text here.')
    let calls = 0
    const slept: number[] = []
    const done = await runHorizonMission(store, mission.id, {
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms)
      },
      executeStep: async () => {
        calls += 1
        throw new Error('provider exploded')
      }
    })
    expect(done.status).toBe('blocked')
    expect(calls).toBe(3) // maxAttempts: initial + 2 retries bookkept as attempts<3 retries
    expect(slept.length).toBeGreaterThan(0)
    expect(done.note).toContain('Recovery plan')
    const failed = done.steps.find((s) => s.status === 'failed')
    expect(failed?.lastError).toContain('provider exploded')
    // Dependents of the failed root are skipped, never executed.
    expect(done.steps.some((s) => s.status === 'skipped')).toBe(true)
  })

  it('a transient failure succeeds on retry and the mission continues', async () => {
    const mission = await store.create('Flaky but fine goal.')
    let attempts = 0
    const done = await runHorizonMission(store, mission.id, {
      now: () => clock,
      sleep: noSleep,
      executeStep: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('transient')
        return {}
      }
    })
    expect(done.status).toBe('awaiting_human')
    expect(done.steps[0]?.status).toBe('done')
    expect(done.steps[0]?.attempts).toBe(1)
  })

  it('cancel stops the mission at the next checkpoint', async () => {
    const mission = await store.create('Cancellable goal text.')
    await cancelHorizonMission(store, mission.id)
    let calls = 0
    const done = await runHorizonMission(store, mission.id, {
      now: () => clock,
      sleep: noSleep,
      executeStep: async () => {
        calls += 1
        return {}
      }
    })
    expect(done.status).toBe('cancelled')
    expect(calls).toBe(0)
  })

  it('records the step task id mid-flight, before the step completes', async () => {
    const mission = await store.create('Mid-flight goal text here.')
    const seen: Array<string | undefined> = []
    await runHorizonMission(store, mission.id, {
      now: () => clock,
      sleep: noSleep,
      executeStep: async (step, _m, hooks) => {
        hooks.onTaskCreated(`task_${step.id}`)
        // Let the checkpoint write land, then read it back from the store.
        await new Promise((resolve) => setTimeout(resolve, 10))
        seen.push(store.get(mission.id)?.steps.find((s) => s.id === step.id)?.taskId)
        return {}
      }
    })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((v) => v?.startsWith('task_'))).toBe(true)
  })

  it('isCapacityRefusal recognises transient workspace-capacity refusals', async () => {
    const { isCapacityRefusal } = await import('./horizonMission')
    expect(isCapacityRefusal('The SelfImpulse workspace allows 4 concurrent Work run(s). Wait for one to finish.')).toBe(true)
    expect(isCapacityRefusal("Today's Work token usage has reached the daily ceiling of 100.")).toBe(true)
    expect(isCapacityRefusal('replanner returned no plan')).toBe(false)
    expect(isCapacityRefusal(undefined)).toBe(false)
  })

  it('isStepStalled flags inactivity past the stall line only', () => {
    expect(isStepStalled(1_000, 1_000 + 6 * 60_000)).toBe(true)
    expect(isStepStalled(1_000, 1_000 + 4 * 60_000)).toBe(false)
    expect(isStepStalled(Number.NaN, 1_000 + 60 * 60_000)).toBe(false)
  })

  it('resuming a blocked mission resets failed steps and finishes', async () => {
    const mission = await store.create('Recoverable goal text here.')
    let fail = true
    const exec = async () => {
      if (fail) throw new Error('always fails')
      return {}
    }
    const blocked = await runHorizonMission(store, mission.id, { now: () => clock, sleep: noSleep, executeStep: exec })
    expect(blocked.status).toBe('blocked')
    fail = false
    const resumed = await resumeHorizonMission(store, mission.id, { now: () => clock, sleep: noSleep, executeStep: exec })
    expect(resumed.status).toBe('awaiting_human')
    const finished = await resumeHorizonMission(store, mission.id, { now: () => clock, sleep: noSleep, executeStep: exec })
    expect(finished.status).toBe('done')
  })

  it('checkpoints survive a fresh store over the same directory (restart)', async () => {
    const mission = await store.create('Restartable goal text.')
    await runHorizonMission(store, mission.id, {
      now: () => clock,
      sleep: noSleep,
      executeStep: async () => ({})
    })
    const reopened = new HorizonMissionStore(() => dir)
    await reopened.ensureLoaded()
    const persisted = reopened.get(mission.id)
    expect(persisted?.status).toBe('awaiting_human')
    expect(persisted?.steps[0]?.status).toBe('done')
  })
})
