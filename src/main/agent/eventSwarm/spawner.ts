import { randomUUID } from 'node:crypto'
import type { EngineId } from '@shared/engines'
import type { PermissionMode } from '@shared/types'
import {
  boundaryToolRefusals,
  delegationDepthForEngine,
  delegationFanoutForEngine
} from '../subagents/guards'
import { narrowPermissionMode } from '../subagents/permissions'
import { renderRuleInstruction } from './ruleEngine'
import {
  EventSwarmError,
  PERMISSION_MODE_RANK,
  type EventSpawnRule,
  type PermissionCeilingPolicy,
  type SpawnRecord,
  type SpawnStatus,
  type SpawnerOptions,
  type SubagentRunHandle,
  type SubagentRunner,
  type SwarmEvent
} from './types'

const DEFAULT_OUTER_FANOUT = 4
const HARD_MAX_DEPTH = 8
const DEFAULT_MAX_HISTORY = 200

const DEFAULT_MAX_PERMISSION_BY_ENGINE: Readonly<Record<EngineId, PermissionMode>> = Object.freeze({
  personal: 'manual',
  work: 'auto'
})

function cloneRecord(record: SpawnRecord): SpawnRecord {
  return {
    ...record,
    requestedTools: [...record.requestedTools],
    deniedBoundaryTools: [...record.deniedBoundaryTools]
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function resolvePerEngineInt(
  value: number | Partial<Record<EngineId, number>> | undefined,
  defaults: Record<EngineId, number>,
  min: number,
  max: number
): Record<EngineId, number> {
  if (typeof value === 'number') {
    const clamped = Math.min(max, Math.max(min, Math.floor(value)))
    return { personal: clamped, work: clamped }
  }
  const personal =
    value?.personal !== undefined
      ? Math.min(max, Math.max(min, Math.floor(value.personal)))
      : defaults.personal
  const work =
    value?.work !== undefined
      ? Math.min(max, Math.max(min, Math.floor(value.work)))
      : defaults.work
  return { personal, work }
}

/**
 * Concurrency-capped, depth-bounded, permission-narrowing sub-agent dispatcher.
 *
 * Delegates actual execution exclusively through the injected `SubagentRunner`
 * interface (no fake timers, no mock results). Every attempt — including
 * rejections — produces a full lineage record.
 */
export class SubagentSpawner {
  private runner: SubagentRunner | null
  private readonly maxConcurrentByEngine: Record<EngineId, number>
  private readonly maxDepthByEngine: Record<EngineId, number>
  private readonly maxPermissionByEngine: Record<EngineId, PermissionMode>
  private readonly permissionPolicy: PermissionCeilingPolicy
  private readonly maxHistory: number
  private readonly clock: () => number
  private readonly idFactory: (prefix: string) => string
  private readonly onSpawnSettled?: (record: SpawnRecord) => void

  private readonly activeByEngine: Record<EngineId, number> = { personal: 0, work: 0 }
  private readonly activeHandles = new Map<string, SubagentRunHandle>()
  private readonly pendingControllers = new Map<string, AbortController>()
  private readonly activePromises = new Map<string, Promise<void>>()
  private readonly records = new Map<string, SpawnRecord>()
  private readonly order: string[] = []
  private lastSpawnAt: number | null = null

  constructor(options: SpawnerOptions = {}) {
    this.runner = options.runner ?? null
    this.maxConcurrentByEngine = resolvePerEngineInt(
      options.maxConcurrentPerEngine,
      {
        personal: delegationFanoutForEngine('personal', DEFAULT_OUTER_FANOUT),
        work: delegationFanoutForEngine('work', DEFAULT_OUTER_FANOUT)
      },
      1,
      64
    )
    this.maxDepthByEngine = resolvePerEngineInt(
      options.maxDepth,
      {
        personal: delegationDepthForEngine('personal'),
        work: delegationDepthForEngine('work')
      },
      0,
      HARD_MAX_DEPTH
    )
    this.maxPermissionByEngine = {
      personal:
        options.maxPermissionModeByEngine?.personal ?? DEFAULT_MAX_PERMISSION_BY_ENGINE.personal,
      work: options.maxPermissionModeByEngine?.work ?? DEFAULT_MAX_PERMISSION_BY_ENGINE.work
    }
    this.permissionPolicy = options.permissionPolicy ?? 'clamp'
    this.maxHistory = Math.max(20, Math.floor(options.maxHistory ?? DEFAULT_MAX_HISTORY))
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)
    this.onSpawnSettled = options.onSpawnSettled
  }

  setRunner(runner: SubagentRunner | null): void {
    this.runner = runner
  }

  hasRunner(): boolean {
    return this.runner !== null
  }

  getEngineLimits(engine: EngineId): {
    maxConcurrent: number
    maxDepth: number
    maxPermissionMode: PermissionMode
    active: number
  } {
    return {
      maxConcurrent: this.maxConcurrentByEngine[engine],
      maxDepth: this.maxDepthByEngine[engine],
      maxPermissionMode: this.maxPermissionByEngine[engine],
      active: this.activeByEngine[engine]
    }
  }

  /**
   * Compute the effective permission mode a spawned helper may hold.
   * Never wider than either the engine ceiling or the parent run's mode.
   */
  resolveEffectivePermission(
    engine: EngineId,
    requested: PermissionMode,
    parentMode?: PermissionMode
  ): { effective: PermissionMode; ceiling: PermissionMode; clamped: boolean } {
    const ceiling = narrowPermissionMode(this.maxPermissionByEngine[engine], parentMode)
    const effective = narrowPermissionMode(ceiling, requested)
    return {
      effective,
      ceiling,
      clamped: PERMISSION_MODE_RANK[requested] > PERMISSION_MODE_RANK[ceiling]
    }
  }

  /**
   * Compute whether a spawn would exceed the engine's depth ceiling.
   * Root/external events (`parentRunId` absent and `depth` undefined) spawn at depth 0;
   * child events spawned from an existing run increment `parentDepth + 1`.
   */
  computeDepth(event: Readonly<SwarmEvent>): { parentDepth: number; depth: number } {
    const isChild =
      (event.parentRunId !== undefined && event.parentRunId !== null && event.parentRunId !== '') ||
      event.depth !== undefined
    if (!isChild) return { parentDepth: -1, depth: 0 }
    const parentDepth = event.depth ?? 0
    return { parentDepth, depth: parentDepth + 1 }
  }

  /**
   * Validate all safety invariants (engine isolation, depth, concurrency,
   * permission ceiling, boundary tools, runner presence) and dispatch a
   * sub-agent through the injected `SubagentRunner`.
   *
   * Returns the live `SpawnRecord` immediately once dispatched; background
   * settlement updates `status`, `endedAt`, `summary`, and `error` cleanly.
   */
  async spawn(
    event: Readonly<SwarmEvent>,
    rule: EventSpawnRule,
    options?: {
      proposalId?: string
      instructionOverride?: string
      permissionOverride?: PermissionMode
    }
  ): Promise<SpawnRecord> {
    const spawnId = this.idFactory('spn')
    const startedAt = this.clock()
    const { parentDepth, depth } = this.computeDepth(event)
    const requestedPermissionMode = options?.permissionOverride ?? rule.targetPermissionMode
    const { effective, ceiling, clamped } = this.resolveEffectivePermission(
      event.engine,
      requestedPermissionMode,
      event.permissionMode
    )

    const rawTools = rule.requestedTools ?? []
    const deniedBoundaryTools = boundaryToolRefusals(rawTools)
    const allowedTools = rawTools.filter((tool) => !deniedBoundaryTools.includes(tool))
    const instruction = (options?.instructionOverride ?? renderRuleInstruction(rule, event)).trim()

    const baseRecord: SpawnRecord = {
      spawnId,
      engine: event.engine,
      ruleId: rule.id,
      ruleName: rule.name,
      targetRole: rule.targetRole,
      instruction,
      permissionMode: effective,
      requestedPermissionMode,
      permissionClamped: clamped,
      requestedTools: allowedTools,
      deniedBoundaryTools,
      parentEventId: event.id,
      parentRunId: event.parentRunId ?? null,
      parentDepth,
      depth,
      ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
      ...(event.tenantId ? { tenantId: event.tenantId } : {}),
      ...(event.agentId ? { agentId: event.agentId } : {}),
      status: 'pending',
      startedAt,
      endedAt: null,
      error: null,
      ...(options?.proposalId ? { proposalId: options.proposalId } : {})
    }

    // 1. Cross-engine spawn forbidden.
    if (rule.engine !== event.engine || rule.targetEngine !== event.engine) {
      return this.reject(
        baseRecord,
        'CROSS_ENGINE_SPAWN_FORBIDDEN',
        `Cross-engine spawn forbidden: event engine "${event.engine}" cannot invoke rule "${rule.id}" targeting "${rule.targetEngine}".`
      )
    }

    // 2. Depth guard prevents infinite spawn storms / loops.
    const maxDepth = this.maxDepthByEngine[event.engine]
    if (depth > maxDepth) {
      return this.reject(
        baseRecord,
        'MAX_DEPTH_EXCEEDED',
        `Spawn depth ${depth} exceeds ${event.engine} maxDepth of ${maxDepth} (rule "${rule.id}").`
      )
    }

    // 3. Permission ceiling enforcement (strict reject mode when requested).
    if (this.permissionPolicy === 'reject' && clamped) {
      return this.reject(
        baseRecord,
        'PERMISSION_CEILING_VIOLATED',
        `Requested permission "${requestedPermissionMode}" exceeds ${event.engine} ceiling "${ceiling}".`
      )
    }

    // 4. Per-engine concurrency cap.
    const maxConcurrent = this.maxConcurrentByEngine[event.engine]
    if (this.activeByEngine[event.engine] >= maxConcurrent) {
      return this.reject(
        baseRecord,
        'CONCURRENCY_LIMIT_REACHED',
        `Engine "${event.engine}" reached concurrency cap (${this.activeByEngine[event.engine]}/${maxConcurrent}).`
      )
    }

    // 5. Real runner required — never simulate or mock execution.
    if (!this.runner) {
      return this.reject(
        baseRecord,
        'RUNNER_MISSING',
        'No SubagentRunner is configured for the event swarm spawner.'
      )
    }

    // Reserve concurrency slot synchronously before awaiting runner.spawn().
    this.activeByEngine[event.engine] += 1
    this.lastSpawnAt = startedAt
    const record: SpawnRecord = { ...baseRecord, status: 'running' }
    this.storeRecord(record)

    let handle: SubagentRunHandle
    const launchController = new AbortController()
    this.pendingControllers.set(spawnId, launchController)
    try {
      handle = await this.runner.spawn({
        spawnId,
        engine: event.engine,
        role: rule.targetRole,
        instruction,
        permissionMode: effective,
        parentEvent: event,
        parentRunId: record.parentRunId,
        depth,
        ruleId: rule.id,
        workspaceId: event.workspaceId,
        tenantId: event.tenantId,
        agentId: event.agentId,
        requestedTools: allowedTools,
        signal: launchController.signal
      })
    } catch (err) {
      this.pendingControllers.delete(spawnId)
      record.status = launchController.signal.aborted ? 'cancelled' : 'failed'
      record.endedAt = this.clock()
      record.error = launchController.signal.aborted
        ? (record.error ?? 'Spawn cancelled.')
        : errorMessage(err)
      this.activeByEngine[event.engine] = Math.max(0, this.activeByEngine[event.engine] - 1)
      this.notifySettled(record)
      return cloneRecord(record)
    }

    this.pendingControllers.delete(spawnId)
    record.runId = handle.runId
    this.activeHandles.set(spawnId, handle)
    if (launchController.signal.aborted && !handle.abortController.signal.aborted) {
      handle.abortController.abort(record.error ?? 'Spawn cancelled.')
      try {
        handle.cancel?.()
      } catch {
        // Ignore cancel hook error; AbortController already fired.
      }
    }

    const watch = Promise.resolve(handle.done)
      .then((result) => {
        if (handle.abortController.signal.aborted) {
          record.status = 'cancelled'
          record.error = record.error ?? 'Spawn cancelled.'
        } else {
          record.status = 'completed'
          if (result?.summary !== undefined) record.summary = result.summary
        }
      })
      .catch((err) => {
        if (handle.abortController.signal.aborted) {
          record.status = 'cancelled'
          record.error = record.error ?? 'Spawn cancelled.'
        } else {
          record.status = 'failed'
          record.error = errorMessage(err)
        }
      })
      .finally(() => {
        record.endedAt = this.clock()
        this.activeHandles.delete(spawnId)
        this.activePromises.delete(spawnId)
        this.activeByEngine[event.engine] = Math.max(0, this.activeByEngine[event.engine] - 1)
        this.notifySettled(record)
      })

    this.activePromises.set(spawnId, watch)
    return cloneRecord(record)
  }

  /** Cancel an active spawn via its handle's `AbortController` (and optional `cancel()`). */
  cancel(spawnId: string, reason = 'Cancelled by caller.'): boolean {
    const record = this.records.get(spawnId)
    if (!record || record.status !== 'running') return false
    const handle = this.activeHandles.get(spawnId)
    const launchController = this.pendingControllers.get(spawnId)
    if (!handle && !launchController) return false
    record.error = reason
    if (launchController && !launchController.signal.aborted) {
      launchController.abort(reason)
    }
    if (handle) {
      if (!handle.abortController.signal.aborted) {
        handle.abortController.abort(reason)
      }
      try {
        handle.cancel?.()
      } catch {
        // AbortController already fired; ignore runner cancel hook errors.
      }
    }
    return true
  }

  /** Await settlement of one spawn or all currently active spawns. */
  async waitFor(spawnId?: string): Promise<SpawnRecord | undefined> {
    if (spawnId !== undefined) {
      const promise = this.activePromises.get(spawnId)
      if (promise) await promise
      return this.get(spawnId)
    }
    if (this.activePromises.size > 0) {
      await Promise.allSettled([...this.activePromises.values()])
    }
    return undefined
  }

  get(spawnId: string): SpawnRecord | undefined {
    const record = this.records.get(spawnId)
    return record ? cloneRecord(record) : undefined
  }

  list(filter?: {
    engine?: EngineId
    status?: SpawnStatus
    ruleId?: string
    limit?: number
  }): SpawnRecord[] {
    const limit =
      filter?.limit !== undefined && Number.isInteger(filter.limit) && filter.limit > 0
        ? Math.min(filter.limit, this.order.length)
        : this.order.length
    const out: SpawnRecord[] = []
    for (let i = this.order.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const record = this.records.get(this.order[i])
      if (!record) continue
      if (filter?.engine !== undefined && record.engine !== filter.engine) continue
      if (filter?.status !== undefined && record.status !== filter.status) continue
      if (filter?.ruleId !== undefined && record.ruleId !== filter.ruleId) continue
      out.push(cloneRecord(record))
    }
    return out
  }

  getStats(): {
    total: number
    active: number
    activeByEngine: Record<EngineId, number>
    completed: number
    failed: number
    cancelled: number
    rejected: number
    lastSpawnAt: number | null
  } {
    let completed = 0
    let failed = 0
    let cancelled = 0
    let rejected = 0
    for (const record of this.records.values()) {
      if (record.status === 'completed') completed += 1
      else if (record.status === 'failed') failed += 1
      else if (record.status === 'cancelled') cancelled += 1
      else if (record.status === 'rejected') rejected += 1
    }
    return {
      total: this.records.size,
      active: this.activeByEngine.personal + this.activeByEngine.work,
      activeByEngine: { ...this.activeByEngine },
      completed,
      failed,
      cancelled,
      rejected,
      lastSpawnAt: this.lastSpawnAt
    }
  }

  async dispose(): Promise<void> {
    const activeIds = new Set([...this.activeHandles.keys(), ...this.pendingControllers.keys()])
    for (const spawnId of activeIds) {
      this.cancel(spawnId, 'Spawner disposed.')
    }
    await this.waitFor()
  }

  private reject(
    base: SpawnRecord,
    code: SpawnRecord['rejectionCode'],
    message: string
  ): never {
    const rejected: SpawnRecord = {
      ...base,
      status: 'rejected',
      endedAt: this.clock(),
      error: message,
      rejectionCode: code
    }
    this.storeRecord(rejected)
    this.notifySettled(rejected)
    throw new EventSwarmError(code ?? 'INVALID_EVENT', message, {
      spawnId: rejected.spawnId,
      engine: rejected.engine,
      ruleId: rejected.ruleId,
      depth: rejected.depth
    })
  }

  private storeRecord(record: SpawnRecord): void {
    this.records.set(record.spawnId, record)
    this.order.push(record.spawnId)
    while (this.order.length > this.maxHistory) {
      const oldest = this.order.shift()
      if (!oldest) break
      const candidate = this.records.get(oldest)
      if (candidate && candidate.status === 'running') {
        this.order.push(oldest)
        break
      }
      this.records.delete(oldest)
    }
  }

  private notifySettled(record: SpawnRecord): void {
    if (!this.onSpawnSettled) return
    try {
      this.onSpawnSettled(cloneRecord(record))
    } catch {
      // Observer failures must never corrupt spawn accounting.
    }
  }
}
