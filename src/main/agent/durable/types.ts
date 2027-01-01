/**
 * Atropos — Desktop-Native Durable Agent Execution Engine.
 *
 * Implements deterministic replayable steps, crash-proof awakeables,
 * durable wall-clock timers, and scoped key-value actor memory entirely
 * in-process via local append-only journals.
 *
 * Under no circumstances does this require localhost, webservers, daemons,
 * or open TCP network ports.
 */

export type AtroposEntryKind = 'step' | 'awakeable' | 'timer' | 'kv'

export interface AtroposStepRecord {
  kind: 'step'
  name: string
  status: 'running' | 'completed' | 'failed'
  result?: unknown
  error?: string
  startedAt: string
  completedAt?: string
}

export interface AtroposAwakeableRecord {
  kind: 'awakeable'
  id: string
  name?: string
  status: 'pending' | 'resolved' | 'rejected'
  result?: unknown
  error?: string
  createdAt: string
  resolvedAt?: string
}

export interface AtroposTimerRecord {
  kind: 'timer'
  name: string
  dueAt: number
  durationMs: number
  status: 'sleeping' | 'completed'
  startedAt: string
  completedAt?: string
}

export interface AtroposKvRecord {
  kind: 'kv'
  op: 'set' | 'delete' | 'clear'
  key?: string
  value?: unknown
  at: string
}

export type AtroposJournalEntry =
  | AtroposStepRecord
  | AtroposAwakeableRecord
  | AtroposTimerRecord
  | AtroposKvRecord

export interface AtroposActorSnapshot {
  actorId: string
  steps: Map<string, AtroposStepRecord>
  awakeables: Map<string, AtroposAwakeableRecord>
  timers: Map<string, AtroposTimerRecord>
  kv: Map<string, unknown>
}

export interface AtroposContext {
  readonly actorId: string

  /**
   * Run a step durably. If this step has previously succeeded in the journal,
   * its cached outcome is returned immediately without re-executing `fn`.
   */
  run<T>(name: string, fn: () => Promise<T>): Promise<T>

  /**
   * Create a durable awakeable promise waiting for external signal resolution.
   * Survives desktop application restarts.
   */
  awakeable<T>(name?: string): { id: string; promise: Promise<T> }

  /**
   * Sleep for a specific duration durably. Recomputes remaining time across
   * application restarts.
   */
  sleep(name: string, durationMs: number): Promise<void>

  /** Get a value from the durable virtual actor's persistent KV state. */
  get<T>(key: string): Promise<T | undefined>

  /** Set a value in the durable virtual actor's persistent KV state. */
  set<T>(key: string, value: T): Promise<void>

  /** Delete a key from the persistent KV state. */
  delete(key: string): Promise<void>

  /** Clear all keys in the actor's KV state. */
  clear(): Promise<void>
}

// ---------------------------------------------------------------------------
// 8-Slide Long-Running Agent Architecture (SQLite-backed, WAL, user_version=1)
// ---------------------------------------------------------------------------

export const DURABLE_SCHEMA_VERSION = 1

export const DURABLE_STATES = [
  'SCHEDULED',
  'RUNNING',
  'WAITING_HUMAN',
  'WAITING_TIMER',
  'COMPENSATING',
  'NEEDS_HUMAN',
  'EXPIRED',
  'CANCELLED',
  'COMPLETED',
  'FAILED'
] as const

export type DurableRunState = (typeof DURABLE_STATES)[number]

export const TERMINAL_STATES: readonly DurableRunState[] = [
  'EXPIRED',
  'CANCELLED',
  'COMPLETED',
  'FAILED'
] as const

export const PARKED_STATES: readonly DurableRunState[] = [
  'WAITING_HUMAN',
  'WAITING_TIMER'
] as const

export const LEGAL_TRANSITIONS: Readonly<Record<DurableRunState, readonly DurableRunState[]>> = {
  SCHEDULED: ['RUNNING', 'WAITING_TIMER', 'CANCELLED', 'EXPIRED', 'FAILED'],
  RUNNING: [
    'WAITING_HUMAN',
    'WAITING_TIMER',
    'COMPENSATING',
    'NEEDS_HUMAN',
    'EXPIRED',
    'CANCELLED',
    'COMPLETED',
    'FAILED'
  ],
  WAITING_HUMAN: [
    'RUNNING',
    'WAITING_TIMER',
    'COMPENSATING',
    'NEEDS_HUMAN',
    'EXPIRED',
    'CANCELLED',
    'FAILED'
  ],
  WAITING_TIMER: [
    'RUNNING',
    'WAITING_HUMAN',
    'COMPENSATING',
    'NEEDS_HUMAN',
    'EXPIRED',
    'CANCELLED',
    'FAILED'
  ],
  COMPENSATING: ['CANCELLED', 'FAILED', 'NEEDS_HUMAN', 'EXPIRED', 'COMPLETED'],
  NEEDS_HUMAN: ['RUNNING', 'COMPENSATING', 'EXPIRED', 'CANCELLED', 'FAILED'],
  EXPIRED: [],
  CANCELLED: [],
  COMPLETED: [],
  FAILED: []
}

export type DurableErrorCode =
  | 'INVALID_TRANSITION'
  | 'WORKFLOW_VERSION_MISMATCH'
  | 'SCHEMA_VERSION_MISMATCH'
  | 'RUN_NOT_FOUND'
  | 'LEASE_HELD'
  | 'STALE_FENCE'
  | 'IDEMPOTENCY_CONFLICT'
  | 'LLM_IN_FLIGHT'
  | 'LLM_RECONCILE_REQUIRED'
  | 'MUTATION_IN_DOUBT'
  | 'CONFLICTING_MUTATION_IN_FLIGHT'
  | 'MUTATION_OUTCOME_UNKNOWN'
  | 'MUTATION_NOT_FOUND'
  | 'KILL_SWITCH_ACTIVE'
  | 'DRIFT_ABORT'
  | 'APPROVAL_NOT_FOUND'
  | 'APPROVAL_ALREADY_CONSUMED'
  | 'APPROVAL_INVALID_STATE'
  | 'APPROVAL_BINDING_MISMATCH'
  | 'APPROVAL_EXPIRED'
  | 'BUDGET_EXCEEDED'
  | 'INVALID_CRON_EXPRESSION'
  | 'INVALID_TIMEZONE'
  | 'SCHEDULE_NOT_FOUND'

export class DurableExecutionError extends Error {
  readonly code: DurableErrorCode
  readonly details?: Readonly<Record<string, unknown>>

  constructor(
    code: DurableErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>
  ) {
    super(message)
    this.name = 'DurableExecutionError'
    this.code = code
    this.details = details
  }
}

export type LlmInvocationStatus =
  | 'PENDING'
  | 'IN_FLIGHT'
  | 'SUCCEEDED'
  | 'FAILED_FINAL'
  | 'UNKNOWN'

export type ToolMutationStatus = 'PREPARED' | 'DISPATCHED' | 'CONFIRMED' | 'UNKNOWN'

export type DurableTimerStatus = 'pending' | 'fired' | 'cancelled'

export type CronTimeBasis = 'utc' | 'iana'
export type CronOverlapPolicy = 'forbid' | 'queue' | 'cancel_previous'
export type CronMisfirePolicy = 'coalesce' | 'skip' | 'backfill'

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'superseded'
  | 'expired'
  | 'consumed'

export type ApprovalTimeoutAction = 'escalate' | 'fail_closed'

export type KillSwitchScope = 'run' | 'schedule' | 'global_mutations'

export type BudgetAxis = 'deadline' | 'steps' | 'loop' | 'tokens' | 'cost' | 'retries'

export type CompensationStatus =
  | 'pending'
  | 'verified_absent'
  | 'verified_present'
  | 'compensated'
  | 'needs_human'
  | 'failed'

export interface WorkflowRunRecord {
  runId: string
  tenantId: string
  workflowName: string
  workflowVersion: string
  state: DurableRunState
  checkpointId: string | null
  checkpointSeq: number
  fenceTok: number
  leaseOwner: string | null
  leaseExpiresAt: number | null
  configRevision: string
  deadlineAt: number | null
  stepCount: number
  lastError: string | null
  metadata: Record<string, unknown>
  createdAt: number
  updatedAt: number
  parkedAt: number | null
}

export interface WorkflowJournalRecord {
  journalSeq: number
  runId: string
  tenantId: string
  eventType: string
  fromState: DurableRunState | null
  toState: DurableRunState | null
  stepId: string | null
  workflowVersion: string
  fenceTok: number | null
  summary: string
  payload: Record<string, unknown>
  createdAt: number
}

export interface WorkflowCheckpointRecord {
  checkpointId: string
  runId: string
  tenantId: string
  seq: number
  workflowVersion: string
  state: DurableRunState
  data: Record<string, unknown>
  stateHash: string
  createdAt: number
}

export interface OutboxEventRecord {
  eventId: string
  runId: string
  tenantId: string
  topic: string
  payload: Record<string, unknown>
  status: 'pending' | 'dispatched'
  attempts: number
  createdAt: number
  dispatchedAt: number | null
}

export interface LeaseGrant {
  runId: string
  workerId: string
  fenceTok: number
  leaseExpiresAt: number
}

export interface LlmInvocationRecord {
  invocationId: string
  runId: string
  tenantId: string
  stepId: string
  idempotencyKey: string
  requestHash: string
  model: string
  status: LlmInvocationStatus
  response: unknown
  error: string | null
  promptTokens: number
  completionTokens: number
  costUsd: number
  attemptCount: number
  fenceTok: number | null
  createdAt: number
  updatedAt: number
}

export interface ToolMutationRecord {
  mutationId: string
  runId: string
  tenantId: string
  stepId: string
  op: string
  target: string
  payloadHash: string
  idempotencyKey: string
  payload: unknown
  status: ToolMutationStatus
  irreversible: boolean
  externalRef: string | null
  result: unknown
  error: string | null
  fenceTok: number
  approvalId: string | null
  attempts: number
  createdAt: number
  updatedAt: number
}

export interface DurableTimerRecord {
  timerId: string
  runId: string
  tenantId: string
  kind: string
  wakeAt: number
  status: DurableTimerStatus
  payloadRef: string | null
  scheduleId: string | null
  firedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface CronScheduleRecord {
  scheduleId: string
  tenantId: string
  workflowName: string
  workflowVersion: string
  cronExpr: string
  timeBasis: CronTimeBasis
  timezone: string
  overlapPolicy: CronOverlapPolicy
  misfirePolicy: CronMisfirePolicy
  jitterMs: number
  rateLimitPerWindow: number
  rateLimitWindowMs: number
  enabled: boolean
  nextRunAt: number
  lastRunAt: number | null
  activeRunId: string | null
  queuedSlots: number
  payloadRef: string | null
  createdAt: number
  updatedAt: number
}

export interface ApprovalRecord {
  approvalId: string
  tenantId: string
  runId: string
  stepId: string
  op: string
  target: string
  argsHash: string
  policyVersion: string
  configRevision: string
  approver: string | null
  status: ApprovalStatus
  decisionNote: string | null
  editedArgs: unknown
  escalationTimerId: string | null
  originalDeadlineAt: number
  expiresAt: number
  escalationLevel: number
  maxEscalations: number
  timeoutAction: ApprovalTimeoutAction
  createdAt: number
  decidedAt: number | null
  consumedAt: number | null
}

export interface RunBudgetRecord {
  runId: string
  tenantId: string
  deadlineAt: number | null
  maxSteps: number | null
  stepsUsed: number
  maxRepeatedActions: number | null
  maxTokens: number | null
  tokensUsed: number
  maxCostUsd: number | null
  costUsedUsd: number
  maxRetries: number | null
  retriesUsed: number
  loopWindow: string[]
  breachedAxis: BudgetAxis | null
  updatedAt: number
}

export interface KillSwitchRecord {
  switchId: string
  scope: KillSwitchScope
  targetId: string
  reason: string
  active: boolean
  activatedBy: string
  activatedAt: number
  clearedAt: number | null
}

export interface CompensationActionRecord {
  compId: string
  runId: string
  tenantId: string
  mutationId: string
  compensateOp: string | null
  target: string
  irreversible: boolean
  status: CompensationStatus
  verifyResult: unknown
  compensationMutationId: string | null
  error: string | null
  createdAt: number
  updatedAt: number
}

export interface DurableTelemetrySnapshot {
  capturedAt: number
  parkedWaitingHuman: number
  parkedWaitingTimer: number
  oldestApprovalAgeMs: number
  timerFiringLagMs: number
  timerFiringLagMaxMs: number
  staleFenceRejects: number
  unknownInvocations: number
  unknownLlmInvocations: number
  unknownToolMutations: number
  budgetHits: number
  driftAborts: number
  needsHumanCount: number
  activeKillSwitches: KillSwitchRecord[]
}

export interface WakeContext {
  runId: string
  tenantId: string
  workflowName: string
  workflowVersion: string
  state: DurableRunState
  checkpointId: string | null
  checkpointSeq: number
  checkpointData: Record<string, unknown>
  recentEvents: Array<{
    journalSeq: number
    eventType: string
    fromState: DurableRunState | null
    toState: DurableRunState | null
    stepId: string | null
    summary: string
    createdAt: number
  }>
  truncatedEventCount: number
  pendingApprovals: Array<{
    approvalId: string
    stepId: string
    op: string
    target: string
    status: ApprovalStatus
    expiresAt: number
    originalDeadlineAt: number
  }>
  pendingTimers: Array<{
    timerId: string
    kind: string
    wakeAt: number
    payloadRef: string | null
  }>
  budget: {
    deadlineAt: number | null
    stepsUsed: number
    maxSteps: number | null
    tokensUsed: number
    maxTokens: number | null
    costUsedUsd: number
    maxCostUsd: number | null
    retriesUsed: number
    maxRetries: number | null
    breachedAxis: BudgetAxis | null
  } | null
  builtAt: number
  contextBytes: number
}
