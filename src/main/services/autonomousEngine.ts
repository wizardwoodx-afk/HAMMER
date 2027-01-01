import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { PermissionMode, SubagentRole, Task, TaskMode } from '@shared/types'
import { engineForMode, modeForEngine, type EngineId } from '@shared/engines'
import { store } from '../store'
import { autoMemoryService } from './autoMemory'
import { getPaths } from '../paths'
import { channelService } from './channels'

/* Routines run in one of the two product modes: Home (`chat`) and
   Work (`cowork`). There is no third mode and no separate agent roster. */
export type AutonomousEventVector = 'message' | 'heartbeat' | 'cron' | 'hook' | 'webhook'
export type RoutineTriggerType = 'schedule' | 'file_change' | 'git_commit' | 'webhook' | 'event'

export interface AutonomousEvent {
  vector: AutonomousEventVector
  timestamp: string
  payload: Record<string, unknown>
  workspacePath?: string
  taskId?: string
}

export interface WorkspaceDirectives {
  soul?: string
  agents?: string
  memory?: string
}

/* Directives for the common sub-agent layer. These three roles are the whole
   set: a bounded worker the main agent calls as a tool. */
export const SUB_AGENT_DIRECTIVES: Record<SubagentRole, { label: string; systemPrompt: string }> = {
  research: {
    label: 'Research',
    systemPrompt: 'You are a bounded research worker. Your only tools are the read-only ones listed in your run tool policy (file reads/search and web inside the parent task folders); use them to check claims, say plainly what you could not verify, and return a short report. Do not invent sources. Do not address the user or delegate further.'
  },
  verify: {
    label: 'Verify',
    systemPrompt: 'You are a bounded verification worker. Check the result against its stated criteria and report plainly what holds and what does not. Do not address the user or delegate further.'
  },
  analyze: {
    label: 'Analyze',
    systemPrompt: 'You are a bounded analysis worker. Examine the supplied material and return the findings with the reasoning behind them. Do not address the user or delegate further.'
  }
}

export interface AutonomousRoutine {
  id: string
  name: string
  cronOrInterval: string
  intervalMinutes: number
  taskObjective: string
  /** Compatibility spelling, derived from `engineId` when one is stored. */
  mode: TaskMode
  /** The engine this routine's tasks run under. Absent on routes saved before engines existed. */
  engineId?: EngineId
  subAgent?: SubagentRole
  triggerType?: RoutineTriggerType
  eventPattern?: string
  workspacePath?: string
  enabled: boolean
  lastRun?: string
  nextRun: string
  createdAt: string
}

/** The slice of the agent runtime a routine run needs. */
export interface RoutineRunner {
  sendMessage(input: { taskId: string; text: string }): Promise<unknown>
}

export class SelfImpulseAutonomousEngine extends EventEmitter {
  private heartbeatIntervalMs: number = 60_000
  private heartbeatTimer: NodeJS.Timeout | null = null
  private running: boolean = false
  private activeWorkspace: string | null = null
  private routines: Map<string, AutonomousRoutine> = new Map()
  private routinesLoaded: boolean = false
  private loadPromise: Promise<void> | null = null
  /* The runtime port that actually runs a routine's task. Registered by the
   * composition root (index.ts) because agent/runtime imports THIS module —
   * a static import back would be a cycle. Same injection shape the
   * Scheduler uses (`SchedulerOptions.runtime`). Until registered,
   * executeRoutine refuses to mint an orphan task. */
  private runner: RoutineRunner | null = null
  /* One routine check at a time: a slow runner must not let the next
   * heartbeat re-enter checkAndExecuteRoutines and execute the same due
   * routine twice (nextRun only advances after the first execution
   * finishes). */
  private routineCheckInFlight = false

  setRoutineRunner(runner: RoutineRunner | null): void {
    this.runner = runner
  }

  hasRoutineRunner(): boolean {
    return this.runner !== null
  }

  constructor() {
    super()
  }

  private getRoutinesFilePath(): string {
    return join(getPaths().root, 'autonomous-routines.json')
  }

  private async loadRoutines(): Promise<void> {
    if (this.routinesLoaded) return
    if (this.loadPromise === null) {
      this.loadPromise = (async () => {
        try {
          const raw = await fs.readFile(this.getRoutinesFilePath(), 'utf8')
          const arr: AutonomousRoutine[] = JSON.parse(raw)
          for (const r of arr) {
            this.routines.set(r.id, r)
          }
          this.routinesLoaded = true
        } catch (error) {
          /* No file yet simply means no routines; that is the normal first-run
             case. Any other read or parse failure must not pin the engine to
             an empty set for the rest of the process, so leave the flag clear
             and let the next door retry. */
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            this.routinesLoaded = true
            return
          }
          console.warn('[autonomous] could not load routines:', error instanceof Error ? error.message : String(error))
        }
      })()
    }
    await this.loadPromise
    this.loadPromise = null
  }

  private async saveRoutines(): Promise<void> {
    const arr = Array.from(this.routines.values())
    await fs.mkdir(getPaths().root, { recursive: true })
    /* Write-then-rename on the same directory: a crash mid-write can no
     * longer truncate the routines file to empty. */
    const target = this.getRoutinesFilePath()
    const tmp = `${target}.tmp-${process.pid}-${randomUUID()}`
    await fs.writeFile(tmp, JSON.stringify(arr, null, 2), 'utf8')
    await fs.rename(tmp, target)
  }

  start(): void {
    if (this.running) return
    this.running = true
    void this.loadRoutines()
    this.heartbeatTimer = setInterval(() => {
      this.tick()
    }, this.heartbeatIntervalMs)
  }

  stop(): void {
    this.running = false
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private tick(): void {
    /* Wake tick: lazily wired so constructing the shared Wake Queue stays
       out of this module's import graph; dispatch rides the public
       `dispatch()` event path. Never let it break the heartbeat. */
    void (async () => {
      try {
        const { wakeQueue, subagentSwitchboard } = await import('../services/agentSystems')
        const { runWakeTick } = await import('./wakeTick')
        runWakeTick(wakeQueue, (agentId, entries) => {
          this.dispatch('message', { wakeAgentId: agentId, entries, count: entries.length })
        })
        /* Reap sub-agent mandates whose wall clock ran out. The switchboard
         * also sweeps opportunistically before a spawn; on this beat it is
         * reaped even when nobody spawns after it. Best-effort: a sweep
         * failure leaves the fences conservative until the next beat. */
        try {
          await subagentSwitchboard.sweepTimeouts()
        } catch (error) {
          console.warn(
            '[autonomous] sub-agent timeout sweep failed:',
            error instanceof Error ? error.message : String(error)
          )
        }
      } catch (error) {
        console.warn('[autonomous] wake tick failed:', error instanceof Error ? error.message : String(error))
      }
    })()
    /* The heartbeat observer is isolated: a throwing 'event' listener (or a
       failing task-list read behind it) must not kill this beat — it used
       to propagate out of the interval callback and skip the routine
       check entirely. */
    try {
      this.dispatchHeartbeat()
    } catch (error) {
      console.warn('[autonomous] heartbeat dispatch failed:', error instanceof Error ? error.message : String(error))
    }
    if (this.routineCheckInFlight) return
    this.routineCheckInFlight = true
    /* checkAndExecuteRoutines is async. Without a rejection handler a failed
       write becomes an unhandled promise rejection on every heartbeat. */
    void this.checkAndExecuteRoutines()
      .catch((error: unknown) => {
        console.warn('[autonomous] routine check failed:', error instanceof Error ? error.message : String(error))
        this.emit('routineError', error)
      })
      .finally(() => {
        this.routineCheckInFlight = false
      })
  }

  private dispatchHeartbeat(): void {
    const event: AutonomousEvent = {
      vector: 'heartbeat',
      timestamp: new Date().toISOString(),
      payload: {
        activeTasks: store.listAllTasks().filter((t) => t.status === 'running').length,
        uptimeSeconds: Math.floor(process.uptime()),
        routineCount: this.routines.size
      },
      workspacePath: this.activeWorkspace || undefined
    }
    this.emit('event', event)
  }

  private async executeRoutine(routine: AutonomousRoutine): Promise<Task | null> {
    try {
      /* A routine without an objective would mint a task whose goal is the
         literal string "undefined" under permissionMode 'auto' — an
         unsupervised run with nothing to do. It is disabled, not guessed. */
      if (!routine.taskObjective || !routine.taskObjective.trim()) {
        console.warn(`[autonomous] routine ${routine.id} ("${routine.name}") has no taskObjective — disabled.`)
        routine.enabled = false
        this.routines.set(routine.id, routine)
        await this.saveRoutines()
        return null
      }
      const fullObjective = `${routine.taskObjective}\n(Automated 24/7 Run: ${routine.name})`

      /* No runner registered yet (boot order) — do not mint an orphaned
       * draft task that will never run. Refuse loudly instead. */
      if (!this.runner) {
        const error = new Error(
          `[autonomous] routine ${routine.id} ("${routine.name}") could not run: no agent runtime registered yet`
        )
        console.warn(error.message)
        this.emit('routineError', error)
        return null
      }

      /* Permission mode comes from the person's settings, never a hardcoded
       * 'auto'. A settings read failure falls back to 'manual' (ask), the
       * stricter side. */
      let permissionMode: PermissionMode = 'manual'
      try {
        permissionMode = store.getPublicSettings().defaultPermissionMode
      } catch {
        permissionMode = 'manual'
      }

      const task = await store.createTask({
        objective: fullObjective,
        mode: routine.mode,
        ...(routine.engineId ? { engineId: routine.engineId } : {}),
        permissionMode,
        ...(routine.workspacePath ? { folders: [routine.workspacePath] } : {})
      })

      /* Actually RUN the task — creating it was never enough. Same
       * create-then-send path a schedule uses. */
      await this.runner.sendMessage({ taskId: task.id, text: fullObjective })

      // Multi-channel notification broadcast
      channelService
        .broadcastNotification(
          `Autonomous Routine Triggered: ${routine.name}`,
          `Task ID: ${task.id}\nMode: ${routine.mode}\nObjective: ${routine.taskObjective}`
        )
        .catch((error: unknown) => {
          console.warn('[autonomous] routine notification failed:', error instanceof Error ? error.message : String(error))
        })

      return task
    } catch (error) {
      console.warn('[autonomous] routine execution failed:', error instanceof Error ? error.message : String(error))
      this.emit('routineError', error)
      return null
    }
  }

  private async checkAndExecuteRoutines(): Promise<void> {
    const now = new Date()
    for (const [id, routine] of this.routines.entries()) {
      if (!routine.enabled) continue
      const nextTime = new Date(routine.nextRun)
      if (now >= nextTime) {
        /* Run FIRST, then advance the schedule — the old order advanced
         * nextRun before executing and swallowed failures to null, so a
         * dead routine silently skipped its slot forever. The slot is
         * still consumed after the attempt (cron semantics: no retry
         * storm every heartbeat), but failure is emitted, not silent. */
        const task = await this.executeRoutine(routine)
        routine.lastRun = now.toISOString()
        routine.nextRun = new Date(now.getTime() + routine.intervalMinutes * 60_000).toISOString()
        this.routines.set(id, routine)
        try {
          await this.saveRoutines()
        } catch (error) {
          /* One routine's failed save must not abort the rest of this
             beat's due routines; surface it and move on. The in-memory
             schedule has already advanced, so the slot is consumed. */
          console.warn('[autonomous] routine save failed:', error instanceof Error ? error.message : String(error))
          this.emit('routineError', error)
          continue
        }
        if (!task) {
          this.emit(
            'routineError',
            new Error(`[autonomous] routine ${routine.id} ("${routine.name}") produced no task this slot`)
          )
        }
      }
    }
  }

  /* ──────────────── 24/7 Routine Management & Event Triggers ──────────────── */

  async scheduleRoutine(input: {
    id?: string
    name: string
    cronOrInterval?: string
    intervalMinutes?: number
    taskObjective: string
    mode?: TaskMode
    engineId?: EngineId
    subAgent?: SubagentRole
    triggerType?: RoutineTriggerType
    eventPattern?: string
    workspacePath?: string
  }): Promise<AutonomousRoutine> {
    await this.loadRoutines()
    const id = input.id || `routine_${randomUUID()}`
    const now = new Date()
    /* Non-positive or non-finite intervals fall back to the 60-minute
       default: a negative interval would leave nextRun permanently in the
       past (fire on every heartbeat) and Infinity made nextRun an Invalid
       Date whose toISOString() throws. */
    const mins =
      typeof input.intervalMinutes === 'number' &&
      Number.isFinite(input.intervalMinutes) &&
      input.intervalMinutes > 0
        ? input.intervalMinutes
        : 60
    const engineId = input.engineId ?? engineForMode(input.mode ?? 'cowork')
    const routine: AutonomousRoutine = {
      id,
      name: input.name,
      cronOrInterval: input.cronOrInterval || `every ${mins}m`,
      intervalMinutes: mins,
      taskObjective: input.taskObjective,
      engineId,
      mode: modeForEngine(engineId),
      triggerType: input.triggerType || 'schedule',
      eventPattern: input.eventPattern,
      workspacePath: input.workspacePath || this.activeWorkspace || undefined,
      enabled: true,
      nextRun: new Date(now.getTime() + mins * 60_000).toISOString(),
      createdAt: now.toISOString()
    }
    this.routines.set(id, routine)
    await this.saveRoutines()
    return routine
  }

  async triggerEvent(
    vector: AutonomousEventVector,
    eventName: string,
    payload?: Record<string, unknown>
  ): Promise<AutonomousRoutine[]> {
    await this.loadRoutines()
    const triggered: AutonomousRoutine[] = []
    const now = new Date()

    for (const [id, routine] of this.routines.entries()) {
      if (!routine.enabled) continue
      /* An event pulse only wakes event-kind routines. 'schedule' routines
         waiting for the clock must not be dragged in by any eventName —
         that mismatch is what made the nightly sweep fire hourly. */
      const matchesType =
        routine.triggerType === 'event' ||
        routine.triggerType === (vector as RoutineTriggerType) ||
        !routine.triggerType
      const matchesPattern =
        !routine.eventPattern ||
        routine.eventPattern === '*' ||
        routine.eventPattern === eventName ||
        eventName.includes(routine.eventPattern)

      if (matchesType && matchesPattern) {
        routine.lastRun = now.toISOString()
        this.routines.set(id, routine)
        triggered.push(routine)
        await this.executeRoutine(routine)
      }
    }

    if (triggered.length > 0) {
      await this.saveRoutines()
    }

    this.dispatch(vector, { eventName, triggeredCount: triggered.length, ...(payload || {}) })
    return triggered
  }

  async listRoutines(): Promise<AutonomousRoutine[]> {
    await this.loadRoutines()
    return Array.from(this.routines.values())
  }

  async cancelRoutine(id: string): Promise<boolean> {
    await this.loadRoutines()
    const deleted = this.routines.delete(id)
    if (deleted) {
      await this.saveRoutines()
      return true
    }
    return false
  }

  dispatch(vector: AutonomousEventVector, payload: Record<string, unknown>, workspacePath?: string, taskId?: string): void {
    const event: AutonomousEvent = {
      vector,
      timestamp: new Date().toISOString(),
      payload,
      workspacePath,
      taskId
    }
    this.emit('event', event)
  }

  async loadWorkspaceDirectives(workspacePath: string): Promise<WorkspaceDirectives> {
    const directives: WorkspaceDirectives = {}
    try {
      const soulPath = join(workspacePath, 'SOUL.md')
      directives.soul = await fs.readFile(soulPath, 'utf8')
    } catch {
      directives.soul = undefined
    }

    try {
      const agentsPath = join(workspacePath, 'AGENTS.md')
      directives.agents = await fs.readFile(agentsPath, 'utf8')
    } catch {
      directives.agents = undefined
    }

    directives.memory = (await autoMemoryService.loadWorkspaceMemory(workspacePath)) || undefined
    return directives
  }

  formatDirectivesPrompt(directives: WorkspaceDirectives): string {
    let out = ''
    if (directives.soul?.trim()) {
      out += `\n# Workspace Principles (SOUL.md)\n${directives.soul.trim()}\n`
    }
    if (directives.agents?.trim()) {
      out += `\n# Agent Directives (AGENTS.md)\n${directives.agents.trim()}\n`
    }
    if (directives.memory?.trim()) {
      out += `\n# Workspace Long-Term Memory (MEMORY.md)\n${directives.memory.trim()}\n`
    }
    return out
  }

  setActiveWorkspace(workspacePath: string | null): void {
    this.activeWorkspace = workspacePath
  }
}

export const selfImpulseAutonomousEngine = new SelfImpulseAutonomousEngine()
/* Lifecycle consolidation (audit remediation): the engine no longer starts
 * itself at import time. Importing this module (e.g. from ipc.ts) used to
 * begin the heartbeat before index.ts attached its journal listener, so
 * early routine events vanished untraced — and nothing ever stopped the
 * timer on quit. The composition root now owns start/stop alongside
 * kardiaHeartbeat and the scheduler: start() after the listener is
 * attached (index.ts boot), stop() in the quit path. */

/* The main-process import site stays read-only, so it still reaches the engine
   through this alias. New callers use `selfImpulseAutonomousEngine` directly. */
export const impulseAutonomousEngine = selfImpulseAutonomousEngine
