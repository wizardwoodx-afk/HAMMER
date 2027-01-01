import { randomUUID } from 'node:crypto'
import type { EngineId } from '@shared/engines'
import { isQuietHours, isTimeZone } from '../../services/proactive/watcherPolicy'
import { EventBus } from './eventBus'
import { createDefaultRules, renderRuleInstruction, RuleEngine, serializeRule } from './ruleEngine'
import { SubagentSpawner } from './spawner'
import {
  EventSwarmError,
  PROACTIVE_MODES,
  type EmitOutcome,
  type EventSpawnRule,
  type EventSpawnRuleInput,
  type EventSwarmOptions,
  type EventSwarmStats,
  type ProactiveMode,
  type ProactiveProposal,
  type ProactiveStatusSnapshot,
  type ProposalReason,
  type ProposalStatus,
  type QuietHoursConfig,
  type SpawnRecord,
  type SpawnStatus,
  type SubagentRunner,
  type SwarmEvent,
  type SwarmEventInput
} from './types'

const DEFAULT_QUIET_HOURS: QuietHoursConfig = Object.freeze({
  enabled: false,
  startHour: 22,
  endHour: 7,
  timezone: 'UTC',
  allowCriticalBypass: true
})

const DEFAULT_MAX_PROPOSALS = 200
const DEFAULT_PROPOSAL_TTL_MS = 24 * 3_600_000

function isProactiveMode(value: unknown): value is ProactiveMode {
  return typeof value === 'string' && (PROACTIVE_MODES as readonly string[]).includes(value)
}

function normalizeHour(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 23) {
    throw new EventSwarmError('INVALID_RULE', `${label} must be an integer hour between 0 and 23.`)
  }
  return value
}

function cloneProposal(proposal: ProactiveProposal): ProactiveProposal {
  return {
    ...proposal,
    event: { ...proposal.event }
  }
}

/**
 * Proactive Mode & Event-Based Sub-Agent Spawning Engine.
 *
 * Combines:
 * - `EventBus` (ring-buffered, backpressure-safe, subscriber-isolated)
 * - `RuleEngine` (engine-scoped declarative rules, dedupe, cooldown, rolling-hour limit)
 * - `SubagentSpawner` (per-engine concurrency cap, depth cap, permission ceiling, lineage)
 *
 * Modes:
 * - `off`: zero automatic spawns and zero automatic proposals.
 * - `suggest`: queues proposals requiring explicit `acceptProposal()` before spawning.
 * - `auto`: spawns automatically inside caps; defers non-critical spawns during quiet hours.
 */
export class ProactiveEventSwarm {
  readonly bus: EventBus
  readonly ruleEngine: RuleEngine
  readonly spawner: SubagentSpawner

  private readonly clock: () => number
  private readonly idFactory: (prefix: string) => string
  private readonly proposalTtlMs: number | null
  private readonly maxProposals: number

  private mode: ProactiveMode
  private paused: boolean
  private quietHours: QuietHoursConfig
  private lastEventAt: number | null = null

  private readonly proposals = new Map<string, ProactiveProposal>()
  private readonly proposalOrder: string[] = []
  private readonly unsubscribeBus: () => void

  constructor(options: EventSwarmOptions = {}) {
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)
    this.proposalTtlMs =
      options.proposalTtlMs === undefined ? DEFAULT_PROPOSAL_TTL_MS : options.proposalTtlMs
    this.maxProposals = Math.max(20, Math.floor(options.maxProposals ?? DEFAULT_MAX_PROPOSALS))

    const mode = options.mode ?? 'suggest'
    if (!isProactiveMode(mode)) {
      throw new EventSwarmError('INVALID_MODE', `Invalid proactive mode "${String(mode)}".`)
    }
    this.mode = mode
    this.paused = options.paused ?? false
    this.quietHours = this.validateQuietHours({
      ...DEFAULT_QUIET_HOURS,
      ...options.quietHours
    })

    const initialRules: EventSpawnRuleInput[] = []
    if (options.includeDefaultRules !== false) {
      initialRules.push(...createDefaultRules(options.enableDefaultRules))
    }
    if (options.rules) {
      initialRules.push(...options.rules)
    }

    this.bus = new EventBus({
      ...options.bus,
      clock: options.bus?.clock ?? this.clock,
      idFactory: options.bus?.idFactory ?? this.idFactory
    })
    this.ruleEngine = new RuleEngine({
      clock: this.clock,
      rules: initialRules
    })
    this.spawner = new SubagentSpawner({
      ...options.spawner,
      runner: options.runner !== undefined ? options.runner : options.spawner?.runner,
      clock: options.spawner?.clock ?? this.clock,
      idFactory: options.spawner?.idFactory ?? this.idFactory
    })

    this.unsubscribeBus = this.bus.subscribe((event) => {
      void this.handleBusEvent(event)
    })
  }

  /**
   * Publish an event through the bus and evaluate rules so the caller receives
   * exact dispatch/proposal/suppression receipts without double-evaluating.
   */
  async emit<TPayload = Record<string, unknown>>(
    input: SwarmEventInput<TPayload>
  ): Promise<EmitOutcome> {
    const eventId =
      input.id && input.id.trim().length > 0 ? input.id.trim() : this.idFactory('evt')
    this.directEmitIds.add(eventId)
    let publish: EmitOutcome['publish']
    try {
      publish = await this.bus.publish({ ...input, id: eventId })
    } finally {
      this.directEmitIds.delete(eventId)
    }
    if (!publish.accepted) {
      return {
        publish,
        matchedRules: [],
        suppressed: [],
        spawned: [],
        proposals: [],
        errors: []
      }
    }
    this.lastEventAt = publish.event.at
    return this.processEvent(publish.event, publish)
  }

  private readonly directEmitIds = new Set<string>()
  private readonly handledEventIds = new Set<string>()
  private readonly handledEventOrder: string[] = []

  private async handleBusEvent(event: Readonly<SwarmEvent>): Promise<void> {
    if (this.directEmitIds.has(event.id)) return
    this.lastEventAt = event.at
    await this.processEvent(event)
  }

  private markHandled(eventId: string): boolean {
    if (this.handledEventIds.has(eventId)) return false
    this.handledEventIds.add(eventId)
    this.handledEventOrder.push(eventId)
    while (this.handledEventOrder.length > 2_048) {
      const oldest = this.handledEventOrder.shift()
      if (oldest) this.handledEventIds.delete(oldest)
    }
    return true
  }

  private async processEvent(
    event: Readonly<SwarmEvent>,
    publishResult?: EmitOutcome['publish']
  ): Promise<EmitOutcome> {
    const publish: EmitOutcome['publish'] = publishResult ?? {
      accepted: true,
      event,
      delivered: 0,
      failed: 0,
      droppedFromRing: 0
    }
    if (!this.markHandled(event.id)) {
      return {
        publish,
        matchedRules: [],
        suppressed: [],
        spawned: [],
        proposals: [],
        errors: []
      }
    }

    const nowMs = event.at
    this.expireProposals(nowMs)

    if (this.mode === 'off' || this.paused) {
      return {
        publish,
        matchedRules: [],
        suppressed: [],
        spawned: [],
        proposals: [],
        errors: []
      }
    }

    const outcomes = this.ruleEngine.evaluate(event, nowMs)
    const matchedRules: string[] = []
    const suppressed: Array<{ ruleId: string; reason: NonNullable<(typeof outcomes)[number]['reason']> }> = []
    const spawned: SpawnRecord[] = []
    const proposals: ProactiveProposal[] = []
    const errors: Array<{ ruleId: string; code: EventSwarmError['code']; message: string }> = []

    const quietNow = this.isQuietNow(nowMs)

    for (const outcome of outcomes) {
      if (!outcome.matched) {
        if (outcome.reason) suppressed.push({ ruleId: outcome.rule.id, reason: outcome.reason })
        continue
      }

      const rule = outcome.rule
      matchedRules.push(rule.id)

      if (this.mode === 'suggest') {
        this.ruleEngine.recordDedupe(rule.id, event, nowMs)
        proposals.push(this.enqueueProposal(rule, event, 'suggest_mode', nowMs))
        continue
      }

      // Auto mode: defer non-critical spawns when inside quiet hours.
      const bypassQuiet = this.quietHours.allowCriticalBypass && event.severity === 'critical'
      if (quietNow && rule.respectQuietHours && !bypassQuiet) {
        this.ruleEngine.recordDedupe(rule.id, event, nowMs)
        proposals.push(this.enqueueProposal(rule, event, 'quiet_hours', nowMs))
        continue
      }

      // Auto mode: dispatch through the spawner and commit dedupe + spawn quota on dispatch.
      try {
        const record = await this.spawner.spawn(event, rule)
        this.ruleEngine.recordDedupe(rule.id, event, nowMs)
        this.ruleEngine.recordSpawn(rule.id, nowMs)
        spawned.push(record)
      } catch (err) {
        if (err instanceof EventSwarmError) {
          errors.push({ ruleId: rule.id, code: err.code, message: err.message })
        } else {
          errors.push({
            ruleId: rule.id,
            code: 'INVALID_EVENT',
            message: err instanceof Error ? err.message : String(err)
          })
        }
      }
    }

    return {
      publish,
      matchedRules,
      suppressed,
      spawned,
      proposals,
      errors
    }
  }

  getMode(): ProactiveMode {
    return this.mode
  }

  setMode(mode: ProactiveMode): ProactiveMode {
    if (!isProactiveMode(mode)) {
      throw new EventSwarmError('INVALID_MODE', `Invalid proactive mode "${String(mode)}".`)
    }
    this.mode = mode
    return this.mode
  }

  isPaused(): boolean {
    return this.paused
  }

  pause(): void {
    this.paused = true
  }

  resume(): void {
    this.paused = false
  }

  getQuietHours(): QuietHoursConfig {
    return { ...this.quietHours }
  }

  setQuietHours(patch: Partial<QuietHoursConfig>): QuietHoursConfig {
    this.quietHours = this.validateQuietHours({
      ...this.quietHours,
      ...patch
    })
    return { ...this.quietHours }
  }

  /** True when `atMs` (default now) falls inside the configured quiet-hours window. */
  isQuietNow(atMs = this.clock()): boolean {
    if (!this.quietHours.enabled) return false
    return isQuietHours(atMs, this.quietHours.timezone, {
      start: this.quietHours.startHour,
      end: this.quietHours.endHour
    })
  }

  setRunner(runner: SubagentRunner | null): void {
    this.spawner.setRunner(runner)
  }

  registerRule(input: EventSpawnRuleInput): EventSpawnRule {
    return this.ruleEngine.register(input)
  }

  removeRule(ruleId: string): boolean {
    return this.ruleEngine.remove(ruleId)
  }

  setRuleEnabled(ruleId: string, enabled: boolean): EventSpawnRule {
    return this.ruleEngine.setEnabled(ruleId, enabled)
  }

  listRules(filter?: { engine?: EngineId; enabled?: boolean }): EventSpawnRule[] {
    return this.ruleEngine.list(filter)
  }

  listProposals(filter?: {
    engine?: EngineId
    status?: ProposalStatus
    limit?: number
  }): ProactiveProposal[] {
    this.expireProposals(this.clock())
    const limit =
      filter?.limit !== undefined && Number.isInteger(filter.limit) && filter.limit > 0
        ? Math.min(filter.limit, this.proposalOrder.length)
        : this.proposalOrder.length
    const out: ProactiveProposal[] = []
    for (let i = this.proposalOrder.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const proposal = this.proposals.get(this.proposalOrder[i])
      if (!proposal) continue
      if (filter?.engine !== undefined && proposal.engine !== filter.engine) continue
      if (filter?.status !== undefined && proposal.status !== filter.status) continue
      out.push(cloneProposal(proposal))
    }
    return out
  }

  /**
   * Approve a pending or deferred proposal and dispatch its sub-agent through
   * the spawner, honoring engine isolation, rule cooldown/rate-limits, and caps.
   */
  async acceptProposal(
    proposalId: string,
    options?: { engine?: EngineId; note?: string }
  ): Promise<SpawnRecord> {
    const nowMs = this.clock()
    this.expireProposals(nowMs)
    const proposal = this.proposals.get(proposalId)
    if (!proposal) {
      throw new EventSwarmError('PROPOSAL_NOT_FOUND', `Proposal "${proposalId}" not found.`)
    }
    if (options?.engine !== undefined && proposal.engine !== options.engine) {
      throw new EventSwarmError(
        'CROSS_ENGINE_SPAWN_FORBIDDEN',
        `Cannot accept ${proposal.engine} proposal "${proposalId}" from ${options.engine} engine.`
      )
    }
    if (proposal.status !== 'pending' && proposal.status !== 'deferred') {
      throw new EventSwarmError(
        'PROPOSAL_ALREADY_DECIDED',
        `Proposal "${proposalId}" is already ${proposal.status}.`
      )
    }
    const rule = this.ruleEngine.get(proposal.ruleId)
    if (!rule) {
      throw new EventSwarmError('INVALID_RULE', `Rule "${proposal.ruleId}" no longer exists.`)
    }
    if (rule.engine !== proposal.engine || rule.targetEngine !== proposal.engine) {
      throw new EventSwarmError(
        'CROSS_ENGINE_SPAWN_FORBIDDEN',
        `Proposal "${proposalId}" rule "${rule.id}" violates engine boundary.`
      )
    }

    const record = await this.spawner.spawn(proposal.event, rule, {
      proposalId: proposal.proposalId,
      instructionOverride: proposal.instruction,
      permissionOverride: proposal.permissionMode
    })

    this.ruleEngine.recordSpawn(rule.id, nowMs)
    proposal.status = 'accepted'
    proposal.decidedAt = nowMs
    proposal.decisionNote = options?.note ?? null
    proposal.spawnId = record.spawnId
    return record
  }

  dismissProposal(
    proposalId: string,
    options?: { engine?: EngineId; note?: string }
  ): ProactiveProposal {
    const nowMs = this.clock()
    const proposal = this.proposals.get(proposalId)
    if (!proposal) {
      throw new EventSwarmError('PROPOSAL_NOT_FOUND', `Proposal "${proposalId}" not found.`)
    }
    if (options?.engine !== undefined && proposal.engine !== options.engine) {
      throw new EventSwarmError(
        'CROSS_ENGINE_SPAWN_FORBIDDEN',
        `Cannot dismiss ${proposal.engine} proposal "${proposalId}" from ${options.engine} engine.`
      )
    }
    if (proposal.status !== 'pending' && proposal.status !== 'deferred') {
      throw new EventSwarmError(
        'PROPOSAL_ALREADY_DECIDED',
        `Proposal "${proposalId}" is already ${proposal.status}.`
      )
    }
    proposal.status = 'dismissed'
    proposal.decidedAt = nowMs
    proposal.decisionNote = options?.note ?? null
    return cloneProposal(proposal)
  }

  /**
   * Dispatch deferred quiet-hours proposals once outside quiet hours (and only
   * while in `auto` mode and unpaused).
   */
  async flushDeferred(atMs = this.clock()): Promise<SpawnRecord[]> {
    this.expireProposals(atMs)
    if (this.mode !== 'auto' || this.paused || this.isQuietNow(atMs)) {
      return []
    }
    const deferred = [...this.proposals.values()]
      .filter((proposal) => proposal.status === 'deferred')
      .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)

    const spawned: SpawnRecord[] = []
    for (const proposal of deferred) {
      const rule = this.ruleEngine.get(proposal.ruleId)
      if (!rule || !rule.enabled) continue
      const gate = this.ruleEngine.canSpawnRule(rule.id, atMs)
      if (!gate.allowed) continue
      try {
        const record = await this.spawner.spawn(proposal.event, rule, {
          proposalId: proposal.proposalId,
          instructionOverride: proposal.instruction,
          permissionOverride: proposal.permissionMode
        })
        this.ruleEngine.recordSpawn(rule.id, atMs)
        proposal.status = 'accepted'
        proposal.decidedAt = atMs
        proposal.decisionNote = 'Dispatched after quiet hours ended.'
        proposal.spawnId = record.spawnId
        spawned.push(record)
      } catch {
        // Leave deferred if concurrency cap or runner is temporarily unavailable.
      }
    }
    return spawned
  }

  listSpawns(filter?: {
    engine?: EngineId
    status?: SpawnStatus
    ruleId?: string
    limit?: number
  }): SpawnRecord[] {
    return this.spawner.list(filter)
  }

  getSpawn(spawnId: string): SpawnRecord | undefined {
    return this.spawner.get(spawnId)
  }

  cancelSpawn(spawnId: string): boolean {
    return this.spawner.cancel(spawnId)
  }

  getStats(): EventSwarmStats {
    const nowMs = this.clock()
    this.expireProposals(nowMs)
    const rules = this.ruleEngine.list()
    const enabledCount = rules.filter((rule) => rule.enabled).length
    const spawnStats = this.spawner.getStats()

    let pending = 0
    let deferred = 0
    let accepted = 0
    let dismissed = 0
    let expired = 0
    for (const proposal of this.proposals.values()) {
      if (proposal.status === 'pending') pending += 1
      else if (proposal.status === 'deferred') deferred += 1
      else if (proposal.status === 'accepted') accepted += 1
      else if (proposal.status === 'dismissed') dismissed += 1
      else if (proposal.status === 'expired') expired += 1
    }

    return {
      mode: this.mode,
      paused: this.paused,
      quietHoursActive: this.isQuietNow(nowMs),
      bus: this.bus.getStats(),
      rules: {
        total: rules.length,
        enabled: enabledCount,
        suppressed: this.ruleEngine.getSuppressionStats()
      },
      spawns: {
        total: spawnStats.total,
        active: spawnStats.active,
        activeByEngine: spawnStats.activeByEngine,
        completed: spawnStats.completed,
        failed: spawnStats.failed,
        cancelled: spawnStats.cancelled,
        rejected: spawnStats.rejected
      },
      proposals: {
        total: this.proposals.size,
        pending,
        deferred,
        accepted,
        dismissed,
        expired
      },
      lastEventAt: this.lastEventAt,
      lastSpawnAt: spawnStats.lastSpawnAt
    }
  }

  getStatus(): ProactiveStatusSnapshot {
    const stats = this.getStats()
    return {
      mode: this.mode,
      paused: this.paused,
      quietHours: this.getQuietHours(),
      quietHoursActive: stats.quietHoursActive,
      stats,
      rules: this.ruleEngine.list().map(serializeRule)
    }
  }

  async dispose(): Promise<void> {
    this.unsubscribeBus()
    this.bus.dispose()
    await this.spawner.dispose()
  }

  private enqueueProposal(
    rule: EventSpawnRule,
    event: Readonly<SwarmEvent>,
    reason: ProposalReason,
    nowMs: number
  ): ProactiveProposal {
    const { depth } = this.spawner.computeDepth(event)
    const { effective } = this.spawner.resolveEffectivePermission(
      event.engine,
      rule.targetPermissionMode,
      event.permissionMode
    )
    const proposal: ProactiveProposal = {
      proposalId: this.idFactory('prp'),
      engine: event.engine,
      ruleId: rule.id,
      ruleName: rule.name,
      targetRole: rule.targetRole,
      permissionMode: effective,
      instruction: renderRuleInstruction(rule, event),
      event: { ...event },
      parentEventId: event.id,
      parentRunId: event.parentRunId ?? null,
      depth,
      priority: rule.priority,
      status: reason === 'quiet_hours' ? 'deferred' : 'pending',
      reason,
      createdAt: nowMs,
      expiresAt: this.proposalTtlMs !== null ? nowMs + this.proposalTtlMs : null,
      decidedAt: null,
      decisionNote: null,
      spawnId: null
    }
    this.proposals.set(proposal.proposalId, proposal)
    this.proposalOrder.push(proposal.proposalId)
    while (this.proposalOrder.length > this.maxProposals) {
      const oldest = this.proposalOrder.shift()
      if (!oldest) break
      const candidate = this.proposals.get(oldest)
      if (candidate && (candidate.status === 'pending' || candidate.status === 'deferred')) {
        // Evict oldest decided proposal first; otherwise drop oldest to cap memory.
        const decidedIdx = this.proposalOrder.findIndex((id) => {
          const item = this.proposals.get(id)
          return item && item.status !== 'pending' && item.status !== 'deferred'
        })
        if (decidedIdx >= 0) {
          const [decidedId] = this.proposalOrder.splice(decidedIdx, 1)
          this.proposals.delete(decidedId)
          this.proposalOrder.unshift(oldest)
          break
        }
      }
      this.proposals.delete(oldest)
    }
    return cloneProposal(proposal)
  }

  private expireProposals(nowMs: number): void {
    for (const proposal of this.proposals.values()) {
      if (
        (proposal.status === 'pending' || proposal.status === 'deferred') &&
        proposal.expiresAt !== null &&
        nowMs >= proposal.expiresAt
      ) {
        proposal.status = 'expired'
        proposal.decidedAt = nowMs
        proposal.decisionNote = 'Expired before approval.'
      }
    }
  }

  private validateQuietHours(config: QuietHoursConfig): QuietHoursConfig {
    const startHour = normalizeHour(config.startHour, 'quietHours.startHour')
    const endHour = normalizeHour(config.endHour, 'quietHours.endHour')
    const timezone = config.timezone?.trim() || 'UTC'
    if (timezone !== 'UTC' && !isTimeZone(timezone)) {
      throw new EventSwarmError(
        'INVALID_TIMEZONE',
        `Unknown IANA timezone "${timezone}". Use a valid IANA zone or "UTC".`
      )
    }
    return {
      enabled: Boolean(config.enabled),
      startHour,
      endHour,
      timezone,
      allowCriticalBypass: config.allowCriticalBypass !== false
    }
  }
}

/* ── Factory & Singleton Helpers ────────────────────────────────────────── */

export function createEventSwarm(options?: EventSwarmOptions): ProactiveEventSwarm {
  return new ProactiveEventSwarm(options)
}

let singleton: ProactiveEventSwarm | null = null

export function getEventSwarm(): ProactiveEventSwarm {
  if (!singleton) {
    singleton = createEventSwarm()
  }
  return singleton
}

export function configureEventSwarm(options: EventSwarmOptions): ProactiveEventSwarm {
  if (singleton) {
    void singleton.dispose()
  }
  singleton = createEventSwarm(options)
  return singleton
}

export function resetEventSwarm(): void {
  if (singleton) {
    void singleton.dispose()
    singleton = null
  }
}
