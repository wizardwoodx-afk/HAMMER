/**
 * SelfImpulse — role-based multi-agent swarms.
 *
 * A swarm is a coordinated team of specialist sub-agents with defined
 * roles, handoff edges and human-in-the-loop checkpoints, executing as a
 * durable unit: every assignment, handoff and checkpoint transition is
 * an event in an append-only log, and the swarm state can always be
 * reconstructed by replaying it — the same discipline the journal
 * imposes on runs, applied to the team itself.
 */
import { SelfImpulseError, newId } from '../sovereign-support/contracts'
import { isId, stableStringify } from '../sovereign-support/contracts'
import { isRecord } from '../sovereign-support/fs-utils'
import { AtomicJsonFile } from '../sovereign-support/atomic-json'
import { nowIso } from '../sovereign-support/fs-utils'
import type { SuspensionLedger } from './suspension'

// ---------------------------------------------------------------------------
// Swarm specification
// ---------------------------------------------------------------------------

/** One specialist role in the swarm. */
export interface SwarmRoleSpec {
  /** Role key (`researcher`, `implementer`, `reviewer`…). */
  role: string
  /** The instruction the role's sub-agent runs with. */
  instruction: string
  /** Tool names the role is granted. */
  tools: readonly string[]
  /** Whether the role may hand its work off to others. */
  canHandOff: boolean
}

/** A handoff edge: from-role → to-role with the payload contract. */
export interface SwarmHandoffSpec {
  from: string
  to: string
  /** What travels with the handoff. */
  payload: string
}

/** One human checkpoint in the swarm's plan. */
export interface SwarmCheckpointSpec {
  /** Which role's completion triggers the checkpoint. */
  afterRole: string
  /** What the human is asked to confirm. */
  question: string
}

/** The full swarm spec. */
export interface SwarmSpec {
  name: string
  roles: readonly SwarmRoleSpec[]
  handoffs: readonly SwarmHandoffSpec[]
  checkpoints: readonly SwarmCheckpointSpec[]
}

// ---------------------------------------------------------------------------
// Swarm state (event-sourced)
// ---------------------------------------------------------------------------

/** The event kinds in the swarm log. */
export type SwarmEvent =
  | { kind: 'swarm_created'; at: string; spec: SwarmSpec }
  | { kind: 'role_assigned'; at: string; role: string; coworkerId: string }
  | { kind: 'role_started'; at: string; role: string }
  | { kind: 'role_output'; at: string; role: string; output: unknown }
  | { kind: 'handoff'; at: string; from: string; to: string; payload: unknown }
  | { kind: 'checkpoint_raised'; at: string; checkpoint: SwarmCheckpointSpec; suspensionId: string }
  | { kind: 'checkpoint_cleared'; at: string; checkpoint: SwarmCheckpointSpec; decision: 'approved' | 'rejected' }
  | { kind: 'role_completed'; at: string; role: string }
  | { kind: 'role_failed'; at: string; role: string; error: { code: string; message: string } }
  | { kind: 'swarm_completed'; at: string }
  | { kind: 'swarm_aborted'; at: string; reason: string }

/** The replayed swarm state. */
export interface SwarmState {
  spec: SwarmSpec
  assignments: ReadonlyMap<string, string>
  started: ReadonlySet<string>
  completed: ReadonlySet<string>
  failed: ReadonlySet<string>
  outputs: ReadonlyMap<string, unknown>
  lastHandoff: { from: string; to: string; at: string } | null
  openCheckpoints: readonly SwarmCheckpointSpec[]
  clearedCheckpoints: ReadonlySet<string>
  status: 'pending' | 'running' | 'suspended' | 'completed' | 'aborted'
  createdAt: string
  updatedAt: string
}

/** Validate a swarm spec: unique roles, handoffs reference known roles,
 *  checkpoints reference known roles, at least one role. */
export function validateSwarmSpec(spec: unknown): SwarmSpec {
  if (!isRecord(spec)) {
    throw new SelfImpulseError('INVALID_INPUT', 'swarm spec must be a plain object')
  }
  const name = typeof spec.name === 'string' ? spec.name.trim() : ''
  if (name.length === 0 || name.length > 160) {
    throw new SelfImpulseError('INVALID_INPUT', 'swarm spec name must be 1..160 characters')
  }
  const roles: unknown[] = Array.isArray((spec as { roles?: unknown }).roles) ? (spec as { roles: unknown[] }).roles : []
  if (roles.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'swarm spec needs at least one role')
  }
  const roleKeys = new Set<string>()
  for (const r of roles) {
    if (!isRecord(r)) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm roles must be plain objects')
    }
    if (typeof r.role !== 'string' || r.role.length === 0 || r.role.length > 64) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm role key must be 1..64 characters')
    }
    if (typeof r.instruction !== 'string' || r.instruction.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `swarm role ${String(r.role)} needs an instruction`)
    }
    if (!Array.isArray(r.tools) || r.tools.some((t) => typeof t !== 'string')) {
      throw new SelfImpulseError('INVALID_INPUT', `swarm role ${String(r.role)} tools must be string[]`)
    }
    if (typeof r.canHandOff !== 'boolean') {
      throw new SelfImpulseError('INVALID_INPUT', `swarm role ${String(r.role)} canHandOff must be boolean`)
    }
    if (roleKeys.has(r.role)) {
      throw new SelfImpulseError('INVALID_INPUT', `duplicate swarm role '${r.role}'`)
    }
    roleKeys.add(r.role)
  }
  const handoffs: unknown[] = Array.isArray((spec as { handoffs?: unknown }).handoffs) ? (spec as { handoffs: unknown[] }).handoffs : []
  for (const h of handoffs) {
    if (!isRecord(h) || typeof h.from !== 'string' || typeof h.to !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm handoffs need from/to role keys')
    }
    if (!roleKeys.has(h.from) || !roleKeys.has(h.to)) {
      throw new SelfImpulseError('INVALID_INPUT', `swarm handoff references unknown role (${String(h.from)} → ${String(h.to)})`)
    }
    if (typeof h.payload !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm handoff payload must be a string')
    }
  }
  const checkpoints: unknown[] = Array.isArray((spec as { checkpoints?: unknown }).checkpoints) ? (spec as { checkpoints: unknown[] }).checkpoints : []
  for (const c of checkpoints) {
    if (!isRecord(c) || typeof c.afterRole !== 'string' || !roleKeys.has(c.afterRole)) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm checkpoint references an unknown role')
    }
    if (typeof c.question !== 'string' || c.question.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm checkpoint question must be non-empty')
    }
  }
  return spec as unknown as SwarmSpec
}

/** Replay events into the swarm state — the reconstruction rule set. */
export function replaySwarm(events: readonly SwarmEvent[]): SwarmState {
  if (events.length === 0 || events[0].kind !== 'swarm_created') {
    throw new SelfImpulseError('INVALID_INPUT', 'swarm log must start with swarm_created')
  }
  const spec = events[0].spec
  const assignments = new Map<string, string>()
  const started = new Set<string>()
  const completed = new Set<string>()
  const failed = new Set<string>()
  const outputs = new Map<string, unknown>()
  const cleared = new Set<string>()
  const open: SwarmCheckpointSpec[] = []
  let lastHandoff: SwarmState['lastHandoff'] = null
  let status: SwarmState['status'] = 'pending'
  let createdAt = events[0].at
  let updatedAt = events[0].at

  for (const ev of events) {
    updatedAt = ev.at
    switch (ev.kind) {
      case 'swarm_created':
        createdAt = ev.at
        break
      case 'role_assigned':
        assignments.set(ev.role, ev.coworkerId)
        break
      case 'role_started':
        started.add(ev.role)
        status = 'running'
        break
      case 'role_output':
        outputs.set(ev.role, ev.output)
        break
      case 'handoff':
        if (!spec.handoffs.some((h) => h.from === ev.from && h.to === ev.to)) {
          throw new SelfImpulseError('INVALID_INPUT', `swarm log has an undeclared handoff ${ev.from} → ${ev.to}`)
        }
        lastHandoff = { from: ev.from, to: ev.to, at: ev.at }
        break
      case 'checkpoint_raised':
        if (!open.some((c) => c.afterRole === ev.checkpoint.afterRole)) open.push(ev.checkpoint)
        status = 'suspended'
        break
      case 'checkpoint_cleared': {
        const idx = open.findIndex((c) => c.afterRole === ev.checkpoint.afterRole)
        if (idx >= 0) open.splice(idx, 1)
        cleared.add(ev.checkpoint.afterRole)
        status = 'running'
        break
      }
      case 'role_completed':
        completed.add(ev.role)
        break
      case 'role_failed':
        failed.add(ev.role)
        break
      case 'swarm_completed':
        status = 'completed'
        break
      case 'swarm_aborted':
        status = 'aborted'
        break
    }
  }
  return {
    spec,
    assignments,
    started,
    completed,
    failed,
    outputs,
    lastHandoff,
    openCheckpoints: open,
    clearedCheckpoints: cleared,
    status,
    createdAt,
    updatedAt
  }
}

// ---------------------------------------------------------------------------
// The swarm runtime
// ---------------------------------------------------------------------------

interface SwarmLogDoc {
  events: SwarmEvent[]
}

/**
 * The durable swarm runtime. Every mutation appends an event, persists,
 * and the state is derived by replay — there is no second source of
 * truth to drift.
 */
export class SwarmRun {
  private readonly file: AtomicJsonFile<SwarmLogDoc>
  private readonly runId: string
  private readonly suspensions: SuspensionLedger | null

  constructor(storeDir: string, runId: string, suspensions: SuspensionLedger | null = null) {
    if (!isId(runId, 'srun')) {
      throw new SelfImpulseError('INVALID_INPUT', 'SwarmRun: runId must be an srun_ identifier')
    }
    this.runId = runId
    this.suspensions = suspensions
    this.file = new AtomicJsonFile<SwarmLogDoc>(
      `${storeDir}/swarm/${runId}.json`,
      (raw: unknown): SwarmLogDoc => {
        if (!isRecord(raw) || !Array.isArray(raw.events)) {
          throw new SelfImpulseError('INVALID_INPUT', 'swarm log is malformed')
        }
        return raw as unknown as SwarmLogDoc
      },
      (): SwarmLogDoc => ({ events: [] })
    )
  }

  /** Create the swarm from a spec (idempotent: second call is a no-op read). */
  async create(spec: SwarmSpec): Promise<SwarmState> {
    const existing = await this.state()
    if (existing !== null) return existing
    const ev: SwarmEvent = { kind: 'swarm_created', at: nowIso(), spec }
    await this.appendEvent(ev)
    return replaySwarm([ev])
  }

  /** Replay the log; `null` when the swarm was never created. */
  async state(): Promise<SwarmState | null> {
    const doc = await this.file.read()
    if (doc.events.length === 0) return null
    return replaySwarm(doc.events)
  }

  /** Assign a coworker to a role. */
  async assign(role: string, coworkerId: string): Promise<SwarmState> {
    await this.assertRole(role)
    if (!isId(coworkerId, 'cwk')) {
      throw new SelfImpulseError('INVALID_INPUT', 'assign: coworkerId must be a cwk_ identifier')
    }
    return this.appendEvent({ kind: 'role_assigned', at: nowIso(), role, coworkerId })
  }

  /** Mark a role started. */
  async start(role: string): Promise<SwarmState> {
    await this.assertRole(role)
    return this.appendEvent({ kind: 'role_started', at: nowIso(), role })
  }

  /** Record a role's output. */
  async output(role: string, output: unknown): Promise<SwarmState> {
    await this.assertRole(role)
    try {
      stableStringify(output)
    } catch {
      throw new SelfImpulseError('INVALID_INPUT', 'role output must be JSON-safe')
    }
    return this.appendEvent({ kind: 'role_output', at: nowIso(), role, output })
  }

  /** Hand off from one role to another (declared edges only). */
  async handoff(from: string, to: string, payload: unknown): Promise<SwarmState> {
    const state = await this.state()
    if (state === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm has not been created')
    }
    if (!state.spec.handoffs.some((h) => h.from === from && h.to === to)) {
      throw new SelfImpulseError('INVALID_INPUT', `handoff ${from} → ${to} is not declared in the spec`)
    }
    return this.appendEvent({ kind: 'handoff', at: nowIso(), from, to, payload })
  }

  /**
   * Raise a checkpoint: records the checkpoint and (when a suspension
   * ledger is wired) parks the run at zero compute until cleared.
   */
  async raiseCheckpoint(afterRole: string): Promise<SwarmState> {
    const state = await this.state()
    if (state === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm has not been created')
    }
    const checkpoint = state.spec.checkpoints.find((c) => c.afterRole === afterRole)
    if (checkpoint === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', `no checkpoint declared after role '${afterRole}'`)
    }
    let suspensionId = ''
    if (this.suspensions !== null) {
      const suspension = await this.suspensions.create({
        runId: this.runId as never,
        reason: 'human_approval',
        wakeAt: null,
        afterSeq: 1,
        graphId: null,
        nodeId: null
      })
      suspensionId = suspension.id
    }
    return this.appendEvent({ kind: 'checkpoint_raised', at: nowIso(), checkpoint, suspensionId })
  }

  /** Clear a checkpoint with the human decision. */
  async clearCheckpoint(afterRole: string, decision: 'approved' | 'rejected'): Promise<SwarmState> {
    const state = await this.state()
    if (state === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm has not been created')
    }
    const checkpoint = state.spec.checkpoints.find((c) => c.afterRole === afterRole)
    if (checkpoint === undefined) {
      throw new SelfImpulseError('INVALID_INPUT', `no checkpoint declared after role '${afterRole}'`)
    }
    const next = await this.appendEvent({ kind: 'checkpoint_cleared', at: nowIso(), checkpoint, decision })
    if (decision === 'rejected') {
      return this.appendEvent({ kind: 'swarm_aborted', at: nowIso(), reason: `checkpoint rejected: ${checkpoint.question}` })
    }
    return next
  }

  /** Complete a role (fires any checkpoint declared after it). */
  async complete(role: string): Promise<SwarmState> {
    await this.assertRole(role)
    let state = await this.appendEvent({ kind: 'role_completed', at: nowIso(), role })
    const checkpoint = state.spec.checkpoints.find((c) => c.afterRole === role)
    if (checkpoint !== undefined && !state.clearedCheckpoints.has(role)) {
      state = await this.raiseCheckpoint(role)
    }
    if (state.completed.size === state.spec.roles.length) {
      state = await this.appendEvent({ kind: 'swarm_completed', at: nowIso() })
    }
    return state
  }

  /** Fail a role. */
  async fail(role: string, code: string, message: string): Promise<SwarmState> {
    await this.assertRole(role)
    return this.appendEvent({ kind: 'role_failed', at: nowIso(), role, error: { code, message } })
  }

  /** Abort the swarm. */
  async abort(reason: string): Promise<SwarmState> {
    return this.appendEvent({ kind: 'swarm_aborted', at: nowIso(), reason })
  }

  private async assertRole(role: string): Promise<void> {
    const state = await this.state()
    if (state === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'swarm has not been created')
    }
    if (!state.spec.roles.some((r) => r.role === role)) {
      throw new SelfImpulseError('NOT_FOUND', `swarm role '${role}' is not declared`)
    }
  }

  private async appendEvent(ev: SwarmEvent): Promise<SwarmState> {
    const doc = await this.file.mutate((current: SwarmLogDoc): SwarmLogDoc => {
      if (current.events.length === 0 && ev.kind !== 'swarm_created') {
        throw new SelfImpulseError('INVALID_INPUT', 'swarm log must start with swarm_created')
      }
      return { events: [...current.events, ev] }
    })
    return replaySwarm(doc.events)
  }
}

/** Mint a fresh sovereign run id for a swarm. */
export function newSwarmRunId(): string {
  return newId('srun')
}
