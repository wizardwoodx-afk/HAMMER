/**
 * Long-horizon missions, wired to the running app.
 *
 * A mission is a goal the app carries across time: decomposed once into a
 * dependency graph (the long-horizon planner), then executed step by step
 * as real tasks through the same runtime a person uses — each under the
 * mission's permission mode, each checkpointed to disk before the next
 * starts. Kills and restarts resume from the last checkpoint; a step that
 * keeps failing blocks the mission with a recovery plan instead of
 * looping forever, and the human-review step parks it where a person can
 * see it.
 */
import { join } from 'node:path'
import { getPaths } from '../paths'
import { dataFallbackDir } from '../util'
import { store } from '../store'
import { agentRuntime } from '../agent/runtime'
import {
  cancelHorizonMission,
  HorizonMissionStore,
  isCapacityRefusal,
  isStepStalled,
  resumeHorizonMission,
  runHorizonMission,
  type HorizonMission,
  type HorizonStep
} from '../agent/horizonMission'
import type { PermissionMode } from '@shared/types'

const STEP_TIMEOUT_MS = 30 * 60_000
const STEP_POLL_MS = 2_000

function root(): string {
  try {
    return getPaths().root || dataFallbackDir()
  } catch {
    return dataFallbackDir()
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

class HorizonService {
  readonly missions = new HorizonMissionStore(() => join(root(), 'horizon'))
  private readonly running = new Map<string, Promise<HorizonMission>>()
  private attached = false

  /** Boot duty: load the ledger and resume anything a restart interrupted. */
  async attach(): Promise<void> {
    if (this.attached) return
    this.attached = true
    await this.missions.ensureLoaded()
    for (const mission of this.missions.list()) {
      if (mission.status === 'running') {
        void this.run(mission.id).catch((error) =>
          console.warn('[horizon] resume failed:', error instanceof Error ? error.message : String(error))
        )
      }
    }
  }

  private async executeStep(
    step: HorizonStep,
    mission: HorizonMission,
    hooks: { onTaskCreated: (taskId: string) => void }
  ): Promise<{ taskId: string }> {
    const objective = [
      `Long-horizon goal: ${mission.goal}`,
      '',
      `This step: ${step.title}`,
      step.description,
      '',
      'Complete just this step in the workspace. When done, state plainly what you changed.'
    ].join('\n')
    const task = await store.createTask({
      title: step.title,
      objective,
      mode: 'cowork',
      permissionMode: mission.permissionMode ?? store.getPublicSettings().defaultPermissionMode,
      folders: mission.folder ? [mission.folder] : []
    })
    hooks.onTaskCreated(task.id)
    await agentRuntime.sendMessage({ taskId: task.id, text: objective })
    const deadline = Date.now() + STEP_TIMEOUT_MS
    const capacityDeadline = Date.now() + 10 * 60_000
    let lastProgressAt = Date.now()
    for (;;) {
      const current = store.getTask(task.id)
      if (!current) throw new Error(`Step task ${task.id} vanished from the store.`)
      if (current.status === 'done') return { taskId: task.id }
      if (current.status === 'error') {
        /* Capacity refusals (concurrent-run cap hit by background review
         * runs, daily ceilings) are transient: wait for a slot and send
         * again on the same task instead of burning a step attempt. */
        if (isCapacityRefusal(current.error) && Date.now() < capacityDeadline) {
          await sleep(15_000)
          await agentRuntime.sendMessage({ taskId: task.id, text: objective })
          lastProgressAt = Date.now()
          continue
        }
        throw new Error(current.error?.trim() ? current.error : `Step task ended in error (${current.status}).`)
      }
      if (current.status === 'paused') throw new Error('Step task was paused or cancelled by the operator.')
      /* Stall detection: a hung model turn updates nothing for minutes.
       * Stop the task and let the runner's retry have its turn instead of
       * burning the full step timeout in silence. */
      const updated = Date.parse(current.updatedAt)
      if (Number.isFinite(updated) && updated > lastProgressAt) lastProgressAt = updated
      if (isStepStalled(lastProgressAt, Date.now())) {
        await agentRuntime.stop(task.id).catch(() => undefined)
        throw new Error('Step task stalled (no progress for 5 minutes); stopped it so the mission can retry.')
      }
      if (Date.now() > deadline) {
        throw new Error(`Step task did not finish within ${Math.round(STEP_TIMEOUT_MS / 60_000)} minutes.`)
      }
      await sleep(STEP_POLL_MS)
    }
  }

  /** Run (or resume) one mission; concurrent calls share the same run. */
  run(id: string): Promise<HorizonMission> {
    const existing = this.running.get(id)
    if (existing) return existing
    const promise = runHorizonMission(this.missions, id, {
      executeStep: (step, mission, hooks) => this.executeStep(step, mission, hooks)
    }).finally(() => {
      this.running.delete(id)
    })
    this.running.set(id, promise)
    return promise
  }

  async createAndRun(input: {
    goal: string
    folder?: string
    permissionMode?: PermissionMode
    title?: string
  }): Promise<HorizonMission> {
    const mission = await this.missions.create(input.goal.trim(), {
      folder: input.folder,
      permissionMode: input.permissionMode,
      title: input.title
    })
    if (!mission.goal) throw new Error('A mission needs a goal.')
    void this.run(mission.id).catch((error) =>
      console.warn('[horizon] mission run failed:', error instanceof Error ? error.message : String(error))
    )
    return mission
  }

  async resume(id: string): Promise<HorizonMission> {
    const existing = this.running.get(id)
    if (existing) return existing
    const promise = resumeHorizonMission(this.missions, id, {
      executeStep: (step, mission, hooks) => this.executeStep(step, mission, hooks)
    }).finally(() => {
      this.running.delete(id)
    })
    this.running.set(id, promise)
    return promise
  }

  async cancel(id: string): Promise<HorizonMission | null> {
    const mission = await cancelHorizonMission(this.missions, id)
    if (!mission) return null
    const runningStep = mission.steps.find((s) => s.status === 'running' && s.taskId)
    if (runningStep?.taskId) {
      await agentRuntime.stop(runningStep.taskId).catch(() => undefined)
    }
    return mission
  }
}

export const horizonService = new HorizonService()
