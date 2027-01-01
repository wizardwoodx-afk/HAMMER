/**
 * The long-horizon mission runner: a goal in, a durable plan graph out, and
 * every step executed for real through the app's own task runtime — with a
 * checkpoint after every transition, so a restart resumes where it stopped
 * instead of starting over or pretending it finished.
 *
 * Decomposition, graph order, drift and recovery proposals come from the
 * long-horizon module (pure algorithms); this file owns storage, the
 * execution loop, retries with backoff, and the human-review pause. Nothing
 * here runs a model by itself: each step's work goes through the injected
 * executor, which in production creates a real task under the mission's
 * permission mode.
 */
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicWriteJson, readJsonTolerant } from '../util'
import {
  buildRecoveryPlan,
  buildRecoverySteps,
  decomposeGoal,
  missionTitleForGoal,
  topologicalOrder,
  type LhMission,
  type LhTask,
  type LhTaskKind
} from '../coworkEngine/engine/longhorizon'
import type { PermissionMode } from '@shared/types'

export type HorizonStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type HorizonMissionStatus = 'running' | 'awaiting_human' | 'blocked' | 'done' | 'failed' | 'cancelled'

export interface HorizonStep {
  id: string
  title: string
  description: string
  kind: LhTaskKind
  dependsOn: string[]
  status: HorizonStepStatus
  attempts: number
  taskId?: string
  lastError?: string
  startedAt?: number
  finishedAt?: number
}

export interface HorizonMission {
  id: string
  goal: string
  title: string
  status: HorizonMissionStatus
  steps: HorizonStep[]
  folder?: string
  permissionMode?: PermissionMode
  note?: string
  createdAt: number
  updatedAt: number
}

export interface horizonStepResult {
  taskId?: string
}

export type HorizonStepExecutor = (
  step: HorizonStep,
  mission: HorizonMission,
  hooks: { onTaskCreated: (taskId: string) => void }
) => Promise<horizonStepResult>

/** A step whose task has shown no sign of life this long is stalled, not
 *  slow: the executor stops it and the runner's retry takes over. */
export const STEP_STALL_MS = 5 * 60_000

export function isStepStalled(lastUpdateMs: number, nowMs: number, stallMs: number = STEP_STALL_MS): boolean {
  return Number.isFinite(lastUpdateMs) && nowMs - lastUpdateMs > stallMs
}

/** True for workspace-capacity refusals (concurrent-run cap, daily spend or
 *  token ceilings): transient by nature — the right response is to wait for
 *  a slot and send again, not to burn a step attempt. */
export function isCapacityRefusal(message: string | undefined): boolean {
  if (!message) return false
  return (
    /concurrent Work run/.test(message) ||
    /daily ceiling/.test(message) ||
    /token usage has reached/.test(message)
  )
}

export interface HorizonRunDeps {
  executeStep: HorizonStepExecutor
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Retries per step before the mission blocks on a recovery plan. */
  maxAttempts?: number
}

const MISSIONS_FILE = 'missions.json'
const BACKOFF_MS = [5_000, 15_000, 45_000]

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Draft a mission from a free-form goal. Pure apart from ids/clock seams. */
export function createMission(
  goal: string,
  deps: {
    now?: () => number
    idFactory?: () => string
    folder?: string
    permissionMode?: PermissionMode
    title?: string
  } = {}
): HorizonMission {
  const now = deps.now ?? Date.now
  const makeId = deps.idFactory ?? (() => randomUUID())
  const clean = goal.trim()
  const specs = decomposeGoal(clean)
  const ids = specs.map(() => `step_${makeId().slice(0, 8)}`)
  const steps: HorizonStep[] = specs.map((spec, i) => ({
    id: ids[i]!,
    title: spec.title,
    description: spec.description,
    kind: spec.kind,
    dependsOn: spec.dependsOnIndex.map((idx) => ids[idx]!).filter(Boolean),
    status: 'pending',
    attempts: 0
  }))
  const at = now()
  return {
    id: `mission_${makeId().slice(0, 8)}`,
    goal: clean,
    title: missionTitleForGoal(clean, deps.title),
    status: 'running',
    steps,
    folder: deps.folder,
    permissionMode: deps.permissionMode,
    createdAt: at,
    updatedAt: at
  }
}

/* ── mapping onto the long-horizon module's vocabulary (for its recovery
     planner, which speaks in LhMission/LhTask) ─────────────────────────── */

function toLhMission(mission: HorizonMission, nowMs: number): LhMission {
  const done = mission.steps.filter((s) => s.status === 'done').length
  return {
    id: mission.id,
    title: mission.title,
    status:
      mission.status === 'done'
        ? 'completed'
        : mission.status === 'blocked' || mission.status === 'failed'
          ? 'failed'
          : mission.status === 'cancelled'
            ? 'paused'
            : 'active',
    linkedMissionId: null,
    horizonDays: 1,
    horizonStartAt: mission.createdAt,
    horizonEndAt: mission.createdAt + 86_400_000,
    cadenceMs: 60_000,
    lastEvaluatedAt: nowMs,
    progress: mission.steps.length > 0 ? done / mission.steps.length : 0,
    contextBrief: mission.goal,
    createdAt: mission.createdAt,
    updatedAt: mission.updatedAt
  }
}

function toLhTasks(mission: HorizonMission): LhTask[] {
  return mission.steps.map((step) => ({
    id: step.id,
    missionId: mission.id,
    title: step.title,
    description: step.description,
    status:
      step.status === 'done'
        ? 'succeeded'
        : step.status === 'failed'
          ? 'failed'
          : step.status === 'skipped'
            ? 'skipped'
            : step.status === 'running'
              ? 'running'
              : 'pending',
    kind: step.kind,
    dependsOn: step.dependsOn,
    payload: {},
    result: step.lastError ? { lastError: step.lastError } : {},
    attemptCount: step.attempts,
    maxAttempts: 3,
    scheduledFor: null,
    startedAt: step.startedAt ?? null,
    finishedAt: step.finishedAt ?? null,
    createdAt: mission.createdAt,
    updatedAt: mission.updatedAt
  }))
}

/* ── durable store ───────────────────────────────────────────────────────── */

export class HorizonMissionStore {
  private cache: HorizonMission[] | null = null
  private loadPromise: Promise<void> | null = null

  constructor(private readonly dir: () => string) {}

  private file(): string {
    return join(this.dir(), MISSIONS_FILE)
  }

  async ensureLoaded(): Promise<void> {
    if (this.cache) return
    this.loadPromise ??= (async () => {
      const rows = await readJsonTolerant<HorizonMission[]>(this.file(), [])
      this.cache = Array.isArray(rows) ? rows.filter((m) => m && typeof m.id === 'string' && Array.isArray(m.steps)) : []
    })()
    return this.loadPromise
  }

  private async save(): Promise<void> {
    await atomicWriteJson(this.file(), this.cache ?? [])
  }

  async create(goal: string, opts: { folder?: string; permissionMode?: PermissionMode; title?: string } = {}): Promise<HorizonMission> {
    await this.ensureLoaded()
    const mission = createMission(goal, opts)
    this.cache = [...(this.cache ?? []), mission]
    await this.save()
    return structuredClone(mission)
  }

  get(id: string): HorizonMission | null {
    const found = this.cache?.find((m) => m.id === id)
    return found ? structuredClone(found) : null
  }

  list(): HorizonMission[] {
    return (this.cache ?? []).map((m) => structuredClone(m))
  }

  /** Replace one mission wholesale (the runner's checkpoint write). */
  async put(mission: HorizonMission): Promise<void> {
    await this.ensureLoaded()
    const index = (this.cache ?? []).findIndex((m) => m.id === mission.id)
    if (index < 0) throw new Error(`Unknown mission ${mission.id}`)
    this.cache![index] = structuredClone(mission)
    await this.save()
  }
}

/* ── the runner ──────────────────────────────────────────────────────────── */

function readySteps(mission: HorizonMission): HorizonStep[] {
  const byId = new Map(mission.steps.map((s) => [s.id, s]))
  const order = topologicalOrder(mission.steps.map((s) => ({ id: s.id, dependsOn: s.dependsOn }))) ?? mission.steps.map((s) => s.id)
  const rank = new Map(order.map((id, i) => [id, i]))
  return mission.steps
    .filter((s) => s.status === 'pending' && s.dependsOn.every((dep) => byId.get(dep)?.status === 'done'))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
}

function cascadeSkip(mission: HorizonMission): boolean {
  const byId = new Map(mission.steps.map((s) => [s.id, s]))
  let changed = false
  for (const step of mission.steps) {
    if (step.status !== 'pending') continue
    if (step.dependsOn.some((dep) => ['failed', 'skipped'].includes(byId.get(dep)?.status ?? ''))) {
      step.status = 'skipped'
      changed = true
    }
  }
  return changed
}

/**
 * Run one mission to a resting state (`done`, `blocked`, `awaiting_human`,
 * or `cancelled`). Every transition checkpoints through the store first, so
 * killing the process mid-step resumes from the last durable state — the
 * in-flight step simply runs again.
 */
export async function runHorizonMission(
  store: HorizonMissionStore,
  id: string,
  deps: HorizonRunDeps
): Promise<HorizonMission> {
  await store.ensureLoaded()
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep
  const maxAttempts = deps.maxAttempts ?? 3
  let mission = store.get(id)
  if (!mission) throw new Error(`Unknown mission ${id}`)
  if (mission.status === 'done' || mission.status === 'cancelled') return mission

  mission.status = 'running'
  /* A step left `running` by a crash/restart never finished; count the
   * interruption as an attempt and run it again from its checkpoint. */
  for (const step of mission.steps) {
    if (step.status === 'running') {
      step.status = 'pending'
      step.attempts += 1
      step.lastError = 'Interrupted by an app restart; resumed from checkpoint.'
    }
  }
  mission.updatedAt = now()
  await store.put(mission)

  for (;;) {
    mission = store.get(id)!
    if (mission.status === 'cancelled') return mission
    if (cascadeSkip(mission)) {
      mission.updatedAt = now()
      await store.put(mission)
    }
    const ready = readySteps(mission)
    if (ready.length === 0) {
      const open = mission.steps.filter((s) => s.status === 'pending' || s.status === 'running')
      if (open.length === 0) {
        const failed = mission.steps.filter((s) => s.status === 'failed')
        if (failed.length > 0) {
          const lhMission = toLhMission(mission, now())
          const plan = buildRecoveryPlan(
            `recovery_${id}`,
            lhMission,
            buildRecoverySteps(lhMission, toLhTasks(mission)),
            now()
          )
          mission.status = 'blocked'
          mission.note =
            `${failed.length} step${failed.length === 1 ? '' : 's'} failed (${failed.map((s) => s.title).join('; ')}). ` +
            `Recovery plan (~${plan.estMinutes} min${plan.requiresHuman ? ', needs a human' : ''}): ` +
            plan.steps.map((s) => `${s.action} — ${s.taskTitle}`).join('; ')
        } else {
          mission.status = 'done'
          mission.note = 'All steps completed.'
        }
        mission.updatedAt = now()
        await store.put(mission)
        return mission
      }
      // Remaining pending steps are waiting on a human node (or a cycle the
      // planner cannot produce): park honestly instead of spinning.
      mission.status = 'awaiting_human'
      mission.note = 'Waiting for a human step. Resume the mission when the review is done.'
      mission.updatedAt = now()
      await store.put(mission)
      return mission
    }

    const step = ready[0]!
    if (step.kind === 'human') {
      mission.status = 'awaiting_human'
      mission.note = `Human step pending: ${step.title}`
      mission.updatedAt = now()
      await store.put(mission)
      return mission
    }

    step.status = 'running'
    step.startedAt = now()
    mission.updatedAt = now()
    await store.put(mission)

    /* Const alias so the callback below keeps the narrowed non-null type
     * (`mission` is a reassigned `let`, which closures cannot narrow). */
    const liveMission = mission
    try {
      const result = await deps.executeStep(step, structuredClone(mission), {
        onTaskCreated: (taskId) => {
          /* Checkpointed mid-flight: cancel/resume/status can always find
           * the step's live task, even while this call is still running. */
          step.taskId = taskId
          void store.put(liveMission).catch(() => undefined)
        }
      })
      step.status = 'done'
      step.taskId = result.taskId ?? step.taskId
      step.lastError = undefined
    } catch (error) {
      step.attempts += 1
      step.lastError = error instanceof Error ? error.message : String(error)
      if (step.attempts < maxAttempts) {
        step.status = 'pending'
        mission.updatedAt = now()
        await store.put(mission)
        await sleep(BACKOFF_MS[Math.min(step.attempts - 1, BACKOFF_MS.length - 1)]!)
        continue
      }
      step.status = 'failed'
    }
    step.finishedAt = now()
    mission.updatedAt = now()
    await store.put(mission)
  }
}

/** Mark the human step done and continue a parked mission. A blocked
 *  mission's failed steps reset to pending (fresh attempt budget — a human
 *  asked for this resume) and its skipped dependents re-open. */
export async function resumeHorizonMission(
  store: HorizonMissionStore,
  id: string,
  deps: HorizonRunDeps
): Promise<HorizonMission> {
  await store.ensureLoaded()
  const mission = store.get(id)
  if (!mission) throw new Error(`Unknown mission ${id}`)
  if (mission.status === 'blocked') {
    const now = deps.now ?? Date.now
    for (const step of mission.steps) {
      if (step.status === 'failed' || step.status === 'skipped') {
        step.status = 'pending'
        step.attempts = 0
        step.lastError = undefined
      }
    }
    mission.status = 'running'
    mission.note = undefined
    mission.updatedAt = now()
    await store.put(mission)
    return runHorizonMission(store, id, deps)
  }
  if (mission.status !== 'awaiting_human') return runHorizonMission(store, id, deps)
  const now = deps.now ?? Date.now
  for (const step of mission.steps) {
    if (step.kind === 'human' && step.status === 'pending') {
      step.status = 'done'
      step.finishedAt = now()
    }
  }
  mission.status = 'running'
  mission.note = undefined
  mission.updatedAt = now()
  await store.put(mission)
  return runHorizonMission(store, id, deps)
}

/** `/mission <goal>` as typed in a session composer. */
export function parseMissionDirective(text: string): string | null {
  const match = /^\/mission\s+([\s\S]+)$/.exec(text.trim())
  if (!match) return null
  const goal = match[1]!.trim()
  if (!goal || /^status\b/i.test(goal)) return null
  return goal
}

/** Cancel at the next checkpoint; a step already executing finishes first. */
export async function cancelHorizonMission(store: HorizonMissionStore, id: string): Promise<HorizonMission | null> {
  await store.ensureLoaded()
  const mission = store.get(id)
  if (!mission) return null
  mission.status = 'cancelled'
  mission.note = 'Cancelled by the operator.'
  mission.updatedAt = Date.now()
  await store.put(mission)
  return mission
}
