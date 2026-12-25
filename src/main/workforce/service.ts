/**
 * SelfImpulse Workforce Service.
 *
 * Coordinates:
 * - Specialist spawning (with dedicated local Chamber + definable Charter file)
 * - Lead goal decomposition -> Dispatch Board tasks with hard Allotment enforcement
 * - Governed Relay handoffs with Sphragis receipt attribution
 * - Per-compartment fail-closed Kill Switch (work vs personal)
 * - Morning Brief synthesis across work + personal compartments
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { atomicWriteJson } from '../util'
import { captainActionIds, runGovernedAction, type GovernedDeps } from '../agent/governed'
import {
  ensureSpecialistChamber,
  loadSpecialistCharters,
  toSpecialistSlug,
  writeSpecialistCharter
} from './chamber'
import {
  type Compartment,
  type CompartmentKillState,
  CompartmentKillStateSchema,
  type DispatchTask,
  DispatchTaskSchema,
  type ModelBinding,
  type MorningBrief,
  type RelayMessage,
  RelayMessageSchema,
  type SpawnSpecialistInput,
  SpawnSpecialistInputSchema,
  type SpecialistCharter,
  type WorkforceSnapshot
} from './schemas'

const DEFAULT_KILL_STATE: CompartmentKillState = {
  workPaused: false,
  personalPaused: false,
  updatedAt: new Date(0).toISOString()
}

/**
 * The on-disk shape, validated as a whole. A file that does not match is an
 * error, never an empty board: resetting would erase the Principal's dispatch
 * board and relays on the next persist.
 */
const WorkforceStateFileSchema = z.object({
  tasks: z.array(DispatchTaskSchema).default([]),
  relays: z.array(RelayMessageSchema).default([]),
  killState: CompartmentKillStateSchema.default(DEFAULT_KILL_STATE)
})

/**
 * Governance classification.
 *
 * Effectful — every mutating operation crosses the gate as a governed action:
 * spawn and bindModel provision capability (a chamber tree, a charter, a model
 * binding that may name an external endpoint), and decompose, updateTask and
 * relay move budgeted work across the dispatch board (dispatch, spend and
 * handoff are this module's action surface, and receipt self-authorization
 * outside the gate is the side door this wiring exists to close). Their
 * receipt linkage (task.receiptIds) is the seam's action id, which joins the
 * governance journal and the Sphragis chain; the seam mints the intent/result
 * receipt pair itself when the action is high-impact.
 *
 * Bookkeeping — left ungated on purpose: the compartment kill switch (a
 * fail-closed safety control must engage even when the gate or its journal is
 * unavailable), snapshots and the morning brief (reads), and loading plus the
 * fixed default Lead charter (bootstrap of constant data, no user input).
 */
export class WorkforceService {
  private readonly rootDir: string
  private readonly gov: GovernedDeps | undefined
  private specialists = new Map<string, SpecialistCharter>()
  private tasks: DispatchTask[] = []
  private relays: RelayMessage[] = []
  private killState: CompartmentKillState = { ...DEFAULT_KILL_STATE }
  private loaded = false

  constructor(rootDir: string, deps?: GovernedDeps) {
    this.rootDir = rootDir
    this.gov = deps
  }

  private stateFilePath(): string {
    return join(this.rootDir, 'workforce-state.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    mkdirSync(this.rootDir, { recursive: true })
    for (const charter of loadSpecialistCharters(this.rootDir)) {
      this.specialists.set(charter.id, charter)
    }
    const statePath = this.stateFilePath()
    if (existsSync(statePath)) {
      /* Parse-or-throw, never reset: a corrupt file is left exactly as it is
       * for a person to repair. Starting from clean state and then persisting
       * it would destroy the board (the convention the teammate and routine
       * stores follow). `loaded` stays false, so every later call fails the
       * same honest way until the file is fixed. */
      let raw: unknown
      try {
        raw = JSON.parse(readFileSync(statePath, 'utf8'))
      } catch {
        throw new Error(
          `Workforce state at ${statePath} is not valid JSON. It was left untouched; repair or remove it.`
        )
      }
      const parsed = WorkforceStateFileSchema.safeParse(raw)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        throw new Error(
          `Workforce state at ${statePath} does not match the expected format (${issue ? `${issue.path.join('.') || '<file>'}: ${issue.message}` : 'invalid'}). It was left untouched; repair or remove it.`
        )
      }
      this.tasks = parsed.data.tasks
      this.relays = parsed.data.relays
      this.killState = { ...parsed.data.killState }
    }
    this.loaded = true
    if (this.specialists.size === 0) {
      // Seed default Lead specialist synchronously in memory; persisted on first mutation
      const now = new Date().toISOString()
      const slug = 'lead'
      const chamberPath = ensureSpecialistChamber(this.rootDir, slug)
      const lead: SpecialistCharter = {
        id: 'spec_lead',
        slug,
        shortName: 'Lead',
        primaryJob: 'Decompose Principal goals, route tasks to Specialists, and merge verified results.',
        standingNote: 'Always enforce per-compartment privacy and budget allotments before dispatching.',
        role: 'lead',
        compartment: 'shared',
        chamberPath,
        modelBinding: { providerId: 'local', modelId: 'default' },
        skills: ['planning', 'verification'],
        connectors: [],
        allotmentCents: 2500,
        status: 'idle',
        createdAt: now,
        updatedAt: now
      }
      this.specialists.set(lead.id, lead)
    }
  }

  private async persistState(): Promise<void> {
    await atomicWriteJson(this.stateFilePath(), {
      tasks: this.tasks,
      relays: this.relays,
      killState: this.killState
    })
  }

  private assertCompartmentActive(compartment: Compartment): void {
    if (compartment === 'work' && this.killState.workPaused) {
      throw new Error('Work compartment is paused by Principal kill switch (fail-closed)')
    }
    if (compartment === 'personal' && this.killState.personalPaused) {
      throw new Error('Personal compartment is paused by Principal kill switch (fail-closed)')
    }
    if (compartment === 'shared' && (this.killState.workPaused || this.killState.personalPaused)) {
      throw new Error('Shared action blocked while a compartment kill switch is active')
    }
  }

  snapshot(): WorkforceSnapshot {
    this.ensureLoaded()
    const specialists = Array.from(this.specialists.values())
    const totalBudgetCents = this.tasks.reduce((sum, t) => sum + t.budgetCents, 0)
    const totalSpentCents = this.tasks.reduce((sum, t) => sum + t.spentCents, 0)
    return {
      specialists,
      tasks: [...this.tasks],
      relays: [...this.relays],
      killState: { ...this.killState },
      totalBudgetCents,
      totalSpentCents
    }
  }

  async spawnSpecialist(rawInput: SpawnSpecialistInput): Promise<SpecialistCharter> {
    this.ensureLoaded()
    const input = SpawnSpecialistInputSchema.parse(rawInput)
    this.assertCompartmentActive(input.compartment)

    let slug = toSpecialistSlug(input.shortName)
    if (Array.from(this.specialists.values()).some((s) => s.slug === slug)) {
      slug = `${slug}-${randomUUID().slice(0, 4)}`
    }
    const now = new Date().toISOString()
    const ids = captainActionIds(`spec_${slug}`, `wf_${randomUUID().slice(0, 12)}`)
    const created: SpecialistCharter[] = []
    const result = await runGovernedAction(
      {
        tool: 'workforce.specialist.spawn',
        args: {
          shortName: input.shortName,
          role: input.role,
          compartment: input.compartment,
          allotmentCents: input.allotmentCents
        },
        detail: `Provision workforce specialist "${input.shortName}" with a chamber and charter`,
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        effect: async () => {
          const chamberPath = ensureSpecialistChamber(this.rootDir, slug)
          const charter: SpecialistCharter = {
            id: `spec_${slug}`,
            slug,
            shortName: input.shortName,
            primaryJob: input.primaryJob,
            standingNote: input.standingNote,
            role: input.role,
            compartment: input.compartment,
            ...(input.engineId ? { engineId: input.engineId } : {}),
            chamberPath,
            modelBinding: input.modelBinding,
            skills: input.skills,
            connectors: input.connectors,
            allotmentCents: input.allotmentCents,
            status: 'idle',
            createdAt: now,
            updatedAt: now
          }
          this.specialists.set(charter.id, charter)
          await writeSpecialistCharter(this.rootDir, charter)
          created.push(charter)
          return { content: `Spawned specialist ${charter.id} at ${chamberPath}` }
        }
      },
      { ids, deps: this.gov }
    )
    const charter = created[0]
    if (!result.executed || result.isError || !charter) throw new Error(result.content)
    return charter
  }

  async bindSpecialistModel(specialistId: string, binding: ModelBinding): Promise<SpecialistCharter> {
    this.ensureLoaded()
    const existing = this.specialists.get(specialistId)
    if (!existing) throw new Error(`Specialist "${specialistId}" not found`)
    const updated: SpecialistCharter = {
      ...existing,
      modelBinding: binding,
      updatedAt: new Date().toISOString()
    }
    const ids = captainActionIds(specialistId, `wf_${randomUUID().slice(0, 12)}`)
    const result = await runGovernedAction(
      {
        tool: 'workforce.specialist.bindModel',
        args: {
          specialistId,
          providerId: binding.providerId,
          modelId: binding.modelId
        },
        detail: `Bind specialist "${specialistId}" to ${binding.providerId}/${binding.modelId}`,
        sideEffect: 'write',
        risk: 'medium',
        approval: 'policy',
        effect: async () => {
          this.specialists.set(specialistId, updated)
          await writeSpecialistCharter(this.rootDir, updated)
          return { content: `Bound ${specialistId} to ${binding.providerId}/${binding.modelId}` }
        }
      },
      { ids, deps: this.gov }
    )
    if (!result.executed || result.isError) throw new Error(result.content)
    return updated
  }

  async decomposeMission(input: {
    goal: string
    compartment: Compartment
    budgetCents: number
    subtasks?: Array<{ title: string; ownerSpecialistId?: string }>
  }): Promise<DispatchTask[]> {
    this.ensureLoaded()
    this.assertCompartmentActive(input.compartment)

    const lead = Array.from(this.specialists.values()).find((s) => s.role === 'lead')
    const defaultOwner = lead?.id ?? 'spec_lead'
    const missionId = `msn_${randomUUID().slice(0, 8)}`
    const steps =
      input.subtasks && input.subtasks.length > 0
        ? input.subtasks
        : [{ title: input.goal, ownerSpecialistId: defaultOwner }]

    const perTaskBudget = Math.max(0, Math.floor(input.budgetCents / steps.length))
    const now = new Date().toISOString()
    const ids = captainActionIds(defaultOwner, `wf_${randomUUID().slice(0, 12)}`)
    const created: DispatchTask[] = []

    const result = await runGovernedAction(
      {
        tool: 'workforce.mission.dispatch',
        args: {
          missionId,
          goal: input.goal,
          compartment: input.compartment,
          budgetCents: input.budgetCents,
          taskCount: steps.length
        },
        detail: `Dispatch mission "${input.goal}" as ${steps.length} task(s) with a ${input.budgetCents}c allotment`,
        sideEffect: 'write',
        risk: 'low',
        approval: 'policy',
        effect: async () => {
          for (const step of steps) {
            const ownerId = step.ownerSpecialistId ?? defaultOwner
            const task: DispatchTask = {
              id: `tsk_${randomUUID().slice(0, 8)}`,
              missionId,
              title: step.title,
              state: 'queued',
              ownerSpecialistId: ownerId,
              compartment: input.compartment,
              receiptIds: [ids.actionId],
              spentCents: 0,
              budgetCents: perTaskBudget,
              createdAt: now,
              updatedAt: now
            }
            this.tasks.unshift(task)
            created.push(task)
          }
          await this.persistState()
          return { content: `Dispatched ${created.length} task(s) for ${missionId}` }
        }
      },
      { ids, deps: this.gov }
    )
    if (!result.executed || result.isError) throw new Error(result.content)
    return created
  }

  async updateTaskState(
    taskId: string,
    state: DispatchTask['state'],
    addSpentCents = 0
  ): Promise<DispatchTask> {
    this.ensureLoaded()
    const idx = this.tasks.findIndex((t) => t.id === taskId)
    if (idx === -1) throw new Error(`Dispatch task "${taskId}" not found`)
    const task = this.tasks[idx]
    this.assertCompartmentActive(task.compartment)

    const nextSpent = task.spentCents + Math.max(0, addSpentCents)
    if (nextSpent > task.budgetCents) {
      throw new Error(
        `Allotment exceeded for "${task.title}" (${nextSpent}c > ${task.budgetCents}c)`
      )
    }

    const ids = captainActionIds(task.ownerSpecialistId, `wf_${randomUUID().slice(0, 12)}`)
    const updated: DispatchTask[] = []
    const result = await runGovernedAction(
      {
        tool: 'workforce.task.transition',
        args: { taskId, fromState: task.state, toState: state, spentCents: nextSpent },
        detail: `Move dispatch task "${task.title}" from ${task.state} to ${state} (${nextSpent}c spent)`,
        sideEffect: 'write',
        risk: 'low',
        approval: 'policy',
        effect: async () => {
          const next: DispatchTask = {
            ...task,
            state,
            spentCents: nextSpent,
            receiptIds: [...task.receiptIds, ids.actionId],
            updatedAt: new Date().toISOString()
          }
          this.tasks[idx] = next
          updated.push(next)
          await this.persistState()
          return { content: `Task ${taskId} is now ${state}` }
        }
      },
      { ids, deps: this.gov }
    )
    const next = updated[0]
    if (!result.executed || result.isError || !next) throw new Error(result.content)
    return next
  }

  async relayHandoff(input: {
    fromSpecialistId: string
    toSpecialistId: string
    missionId: string
    summary: string
  }): Promise<RelayMessage> {
    this.ensureLoaded()
    const fromSpec = this.specialists.get(input.fromSpecialistId)
    const toSpec = this.specialists.get(input.toSpecialistId)
    if (!fromSpec) throw new Error(`Source specialist "${input.fromSpecialistId}" not found`)
    if (!toSpec) throw new Error(`Target specialist "${input.toSpecialistId}" not found`)
    this.assertCompartmentActive(fromSpec.compartment)
    this.assertCompartmentActive(toSpec.compartment)
    /* The dual-vault wall: a relay carries work product, so it may never move
     * it between compartments - least of all Personal into Work. Refused
     * before anything is written, including the governed action. */
    if (fromSpec.compartment !== toSpec.compartment) {
      throw new Error(
        `Relay refused: ${fromSpec.compartment} work cannot cross into the ${toSpec.compartment} compartment (${fromSpec.id} -> ${toSpec.id}).`
      )
    }

    const payloadDigest = createHash('sha256').update(input.summary).digest('hex').slice(0, 16)
    const relay: RelayMessage = {
      id: `rly_${randomUUID().slice(0, 8)}`,
      fromSpecialistId: input.fromSpecialistId,
      toSpecialistId: input.toSpecialistId,
      missionId: input.missionId,
      summary: input.summary,
      payloadDigest,
      createdAt: new Date().toISOString()
    }
    const ids = captainActionIds(input.fromSpecialistId, `wf_${randomUUID().slice(0, 12)}`)
    const result = await runGovernedAction(
      {
        tool: 'workforce.relay.handoff',
        args: {
          fromSpecialistId: input.fromSpecialistId,
          toSpecialistId: input.toSpecialistId,
          missionId: input.missionId,
          payloadDigest
        },
        detail: `Relay work product from ${input.fromSpecialistId} to ${input.toSpecialistId} (payload ${payloadDigest})`,
        sideEffect: 'write',
        risk: 'low',
        approval: 'policy',
        effect: async () => {
          this.relays.unshift(relay)
          await this.persistState()
          return { content: `Relay ${relay.id} delivered to ${input.toSpecialistId}` }
        }
      },
      { ids, deps: this.gov }
    )
    if (!result.executed || result.isError) throw new Error(result.content)
    return relay
  }

  async setCompartmentKillSwitch(
    compartment: 'work' | 'personal',
    paused: boolean
  ): Promise<CompartmentKillState> {
    this.ensureLoaded()
    this.killState = {
      ...this.killState,
      ...(compartment === 'work' ? { workPaused: paused } : { personalPaused: paused }),
      updatedAt: new Date().toISOString()
    }
    await this.persistState()
    return { ...this.killState }
  }

  generateMorningBrief(proactiveInsights: Array<{ id: string; title: string }> = []): MorningBrief {
    this.ensureLoaded()
    const activeTasks = this.tasks.filter((t) => t.state === 'active').length
    const blockedTasks = this.tasks.filter((t) => t.state === 'blocked').length
    const workTasks = this.tasks.filter((t) => t.compartment === 'work' && t.state !== 'done').length
    const personalTasks = this.tasks.filter(
      (t) => t.compartment === 'personal' && t.state !== 'done'
    ).length

    return {
      generatedAt: new Date().toISOString(),
      headline: `Today across work & life: ${workTasks} work tasks, ${personalTasks} personal tasks`,
      workSummary: this.killState.workPaused
        ? 'Work compartment paused by Principal kill switch.'
        : `${workTasks} open work dispatches across ${this.specialists.size} specialists.`,
      personalSummary: this.killState.personalPaused
        ? 'Personal compartment paused by Principal kill switch.'
        : `${personalTasks} open personal dispatches.`,
      activeTasks,
      blockedTasks,
      proactiveHighlights: proactiveInsights.slice(0, 5).map((item) => ({
        id: item.id,
        title: item.title,
        compartment: 'shared'
      }))
    }
  }
}
