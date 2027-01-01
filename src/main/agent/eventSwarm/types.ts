import type { EngineId } from '@shared/engines'
import type { PermissionMode, SubagentStaffRole } from '@shared/types'

/**
 * Event-Based Sub-Agent Spawning & Proactive Mode types.
 *
 * All data shapes returned from `getStatus`, `listProposals`, `listSpawns`,
 * and `getStats` are strictly JSON-serializable so IPC handlers can forward
 * them directly to the renderer without stripping runtime handles.
 */

export const EVENT_SWARM_TYPES = [
  'timer.fired',
  'approval.waiting',
  'approval.expired',
  'run.failed',
  'run.completed',
  'goal.stalled',
  'file.changed',
  'channel.message',
  'memory.updated',
  'budget.warning',
  'manual.trigger'
] as const

export type EventSwarmType = (typeof EVENT_SWARM_TYPES)[number]

export const EVENT_SEVERITIES = ['info', 'low', 'warning', 'high', 'critical'] as const

export type EventSeverity = (typeof EVENT_SEVERITIES)[number]

export const EVENT_SEVERITY_RANK: Readonly<Record<EventSeverity, number>> = Object.freeze({
  info: 0,
  low: 1,
  warning: 2,
  high: 3,
  critical: 4
})

export const PROACTIVE_MODES = ['off', 'suggest', 'auto'] as const

export type ProactiveMode = (typeof PROACTIVE_MODES)[number]

export const PERMISSION_MODE_RANK: Readonly<Record<PermissionMode, number>> = Object.freeze({
  plan: 0,
  manual: 1,
  auto: 2,
  skip: 3
})

export type EventSwarmErrorCode =
  | 'INVALID_EVENT'
  | 'INVALID_RULE'
  | 'CROSS_ENGINE_SPAWN_FORBIDDEN'
  | 'CONCURRENCY_LIMIT_REACHED'
  | 'MAX_DEPTH_EXCEEDED'
  | 'PERMISSION_CEILING_VIOLATED'
  | 'RUNNER_MISSING'
  | 'PROPOSAL_NOT_FOUND'
  | 'PROPOSAL_ALREADY_DECIDED'
  | 'INVALID_TIMEZONE'
  | 'INVALID_MODE'
  | 'SPAWN_NOT_FOUND'
  | 'BACKPRESSURE_REJECTED'
  | 'BUS_DISPOSED'

export class EventSwarmError extends Error {
  readonly code: EventSwarmErrorCode
  readonly details?: Readonly<Record<string, unknown>>

  constructor(
    code: EventSwarmErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>
  ) {
    super(message)
    this.name = 'EventSwarmError'
    this.code = code
    this.details = details
  }
}

export interface SwarmEvent<TPayload = Record<string, unknown>> {
  id: string
  type: EventSwarmType
  engine: EngineId
  source: string
  agentId?: string
  workspaceId?: string
  tenantId?: string
  severity: EventSeverity
  dedupeKey: string
  payload: TPayload
  at: number
  parentRunId?: string | null
  parentEventId?: string | null
  /** Lineage depth of the emitter (undefined for root/external events). */
  depth?: number
  /** Parent run's effective permission mode, used to enforce ceiling narrowing. */
  permissionMode?: PermissionMode
}

export interface SwarmEventInput<TPayload = Record<string, unknown>> {
  id?: string
  type: EventSwarmType
  engine: EngineId
  source?: string
  agentId?: string
  workspaceId?: string
  tenantId?: string
  severity?: EventSeverity
  dedupeKey?: string
  payload?: TPayload
  at?: number
  parentRunId?: string | null
  parentEventId?: string | null
  depth?: number
  permissionMode?: PermissionMode
}

export type OverflowStrategy = 'drop_oldest' | 'reject'

export interface EventBusOptions {
  capacity?: number
  maxQueueDepth?: number
  overflowStrategy?: OverflowStrategy
  subscriberTimeoutMs?: number
  clock?: () => number
  idFactory?: (prefix: string) => string
}

export interface EventSubscriptionFilter {
  eventTypes?: readonly EventSwarmType[]
  engines?: readonly EngineId[]
  minSeverity?: EventSeverity
}

export type EventSubscriber<TPayload = Record<string, unknown>> = (
  event: Readonly<SwarmEvent<TPayload>>
) => void | Promise<void>

export type EventBusPublishResult =
  | {
      accepted: true
      event: SwarmEvent
      delivered: number
      failed: number
      droppedFromRing: number
    }
  | {
      accepted: false
      reason: 'backpressure' | 'invalid_event' | 'disposed'
      error: string
    }

export interface EventBusStats {
  published: number
  rejected: number
  evicted: number
  subscriberErrors: number
  subscriberTimeouts: number
  inFlightDeliveries: number
  ringSize: number
  capacity: number
  subscriberCount: number
}

export type RuleSourceFilter = readonly string[] | RegExp | ((source: string) => boolean)

export interface EventSpawnRule {
  id: string
  name: string
  description: string
  enabled: boolean
  engine: EngineId
  targetEngine: EngineId
  eventTypes: readonly EventSwarmType[]
  minSeverity: EventSeverity
  sourceFilter?: RuleSourceFilter
  predicate?: (event: Readonly<SwarmEvent>) => boolean
  targetRole: SubagentStaffRole
  targetPermissionMode: PermissionMode
  requestedTools?: readonly string[]
  instructionTemplate: string | ((event: Readonly<SwarmEvent>) => string)
  dedupeMs: number
  cooldownMs: number
  maxSpawnsPerHour: number
  priority: number
  respectQuietHours: boolean
  builtIn: boolean
}

export interface EventSpawnRuleInput {
  id: string
  name: string
  description?: string
  enabled?: boolean
  engine: EngineId
  targetEngine?: EngineId
  eventTypes: readonly EventSwarmType[]
  minSeverity?: EventSeverity
  sourceFilter?: RuleSourceFilter
  predicate?: (event: Readonly<SwarmEvent>) => boolean
  targetRole: SubagentStaffRole
  targetPermissionMode?: PermissionMode
  requestedTools?: readonly string[]
  instructionTemplate: string | ((event: Readonly<SwarmEvent>) => string)
  dedupeMs?: number
  cooldownMs?: number
  maxSpawnsPerHour?: number
  priority?: number
  respectQuietHours?: boolean
  builtIn?: boolean
}

export interface SerializedRuleSummary {
  id: string
  name: string
  description: string
  enabled: boolean
  engine: EngineId
  targetEngine: EngineId
  eventTypes: readonly EventSwarmType[]
  minSeverity: EventSeverity
  targetRole: SubagentStaffRole
  targetPermissionMode: PermissionMode
  dedupeMs: number
  cooldownMs: number
  maxSpawnsPerHour: number
  priority: number
  respectQuietHours: boolean
  builtIn: boolean
}

export type RuleSuppressionReason =
  | 'disabled'
  | 'engine_mismatch'
  | 'event_type_mismatch'
  | 'severity_below_min'
  | 'source_mismatch'
  | 'predicate_false'
  | 'deduped'
  | 'cooldown'
  | 'rate_limited'

export interface RuleEvaluationOutcome {
  rule: EventSpawnRule
  matched: boolean
  reason?: RuleSuppressionReason
}

export type SpawnStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'rejected'

export type PermissionCeilingPolicy = 'clamp' | 'reject'

export interface EngineCeilingConfig {
  maxPermissionMode: PermissionMode
  maxDepth: number
  maxConcurrent: number
}

export interface SpawnRecord {
  spawnId: string
  engine: EngineId
  ruleId: string
  ruleName: string
  targetRole: SubagentStaffRole
  instruction: string
  permissionMode: PermissionMode
  requestedPermissionMode: PermissionMode
  permissionClamped: boolean
  requestedTools: string[]
  deniedBoundaryTools: string[]
  parentEventId: string
  parentRunId: string | null
  parentDepth: number
  depth: number
  workspaceId?: string
  tenantId?: string
  agentId?: string
  status: SpawnStatus
  startedAt: number
  endedAt: number | null
  error: string | null
  rejectionCode?: EventSwarmErrorCode
  summary?: string
  runId?: string
  proposalId?: string
}

export interface SubagentRunnerRequest {
  spawnId: string
  engine: EngineId
  role: SubagentStaffRole
  instruction: string
  permissionMode: PermissionMode
  parentEvent: Readonly<SwarmEvent>
  parentRunId: string | null
  depth: number
  ruleId: string
  workspaceId?: string
  tenantId?: string
  agentId?: string
  requestedTools: readonly string[]
  signal: AbortSignal
}

export interface SubagentRunnerResult {
  summary?: string
  output?: unknown
}

export interface SubagentRunHandle {
  runId: string
  abortController: AbortController
  done: Promise<SubagentRunnerResult>
  cancel?: () => void
}

/**
 * Execution contract implemented by the real sub-agent runtime.
 * Returning a run handle plus `AbortController` guarantees every spawn is
 * genuinely cancellable, tracked, and settled — no fake timers or mocks.
 */
export interface SubagentRunner {
  spawn(request: SubagentRunnerRequest): SubagentRunHandle | Promise<SubagentRunHandle>
}

export interface SpawnerOptions {
  runner?: SubagentRunner | null
  maxConcurrentPerEngine?: number | Partial<Record<EngineId, number>>
  maxDepth?: number | Partial<Record<EngineId, number>>
  maxPermissionModeByEngine?: Partial<Record<EngineId, PermissionMode>>
  permissionPolicy?: PermissionCeilingPolicy
  maxHistory?: number
  clock?: () => number
  idFactory?: (prefix: string) => string
  onSpawnSettled?: (record: SpawnRecord) => void
}

export type ProposalStatus = 'pending' | 'accepted' | 'dismissed' | 'expired' | 'deferred'

export type ProposalReason = 'suggest_mode' | 'quiet_hours'

export interface ProactiveProposal {
  proposalId: string
  engine: EngineId
  ruleId: string
  ruleName: string
  targetRole: SubagentStaffRole
  permissionMode: PermissionMode
  instruction: string
  event: SwarmEvent
  parentEventId: string
  parentRunId: string | null
  depth: number
  priority: number
  status: ProposalStatus
  reason: ProposalReason
  createdAt: number
  expiresAt: number | null
  decidedAt: number | null
  decisionNote: string | null
  spawnId: string | null
}

export interface QuietHoursConfig {
  enabled: boolean
  /** Local hour 0..23 inclusive where quiet window begins. */
  startHour: number
  /** Local hour 0..23 exclusive where quiet window ends. Wraps past midnight when start > end. */
  endHour: number
  /** IANA timezone name (or `'UTC'`). */
  timezone: string
  /** When true, `severity: 'critical'` events may bypass quiet hours. */
  allowCriticalBypass: boolean
}

export interface EventSwarmStats {
  mode: ProactiveMode
  paused: boolean
  quietHoursActive: boolean
  bus: EventBusStats
  rules: {
    total: number
    enabled: number
    suppressed: Record<RuleSuppressionReason, number>
  }
  spawns: {
    total: number
    active: number
    activeByEngine: Record<EngineId, number>
    completed: number
    failed: number
    cancelled: number
    rejected: number
  }
  proposals: {
    total: number
    pending: number
    deferred: number
    accepted: number
    dismissed: number
    expired: number
  }
  lastEventAt: number | null
  lastSpawnAt: number | null
}

export interface ProactiveStatusSnapshot {
  mode: ProactiveMode
  paused: boolean
  quietHours: QuietHoursConfig
  quietHoursActive: boolean
  stats: EventSwarmStats
  rules: SerializedRuleSummary[]
}

export interface EmitOutcome {
  publish: EventBusPublishResult
  matchedRules: string[]
  suppressed: Array<{ ruleId: string; reason: RuleSuppressionReason }>
  spawned: SpawnRecord[]
  proposals: ProactiveProposal[]
  errors: Array<{ ruleId: string; code: EventSwarmErrorCode; message: string }>
}

export interface EventSwarmOptions {
  mode?: ProactiveMode
  paused?: boolean
  quietHours?: Partial<QuietHoursConfig>
  proposalTtlMs?: number | null
  maxProposals?: number
  rules?: readonly EventSpawnRuleInput[]
  includeDefaultRules?: boolean
  enableDefaultRules?: boolean | readonly string[]
  bus?: EventBusOptions
  spawner?: SpawnerOptions
  runner?: SubagentRunner | null
  clock?: () => number
  idFactory?: (prefix: string) => string
}
