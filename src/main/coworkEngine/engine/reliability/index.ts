/**
 * Reliability — public barrel for the engine's resilience primitives.
 *
 * The module groups failure classification, retry and deadlines, idempotency,
 * circuit breakers, sagas, watchdogs, a dead-letter queue, backpressure and the
 * remediation runbooks behind one stable surface. Composition wires the
 * repository ports through bindReliability; the primitives themselves never
 * import a concrete store.
 */

export {
  FAILURE_CLASS_META,
  classifyFailure,
  isFailureClass,
  isRetryable,
  retryPolicyFor,
} from './failure-taxonomy'
export type { FailureClassMeta, RetryPolicy } from './failure-taxonomy'

export { backoffDelayMs, withDeadline, withRetry } from './retry'
export type { RetryOptions } from './retry'

export {
  IDEMPOTENCY_LOCK_TTL_MS,
  IDEMPOTENCY_MAX_ATTEMPTS,
  IDEMPOTENCY_TTL_MS,
  idempotency,
} from './idempotency'
export type { IdempotencyOptions, IdempotencyView } from './idempotency'

export {
  CIRCUIT_COOLDOWN_MS,
  CIRCUIT_FAILURE_THRESHOLD,
  CIRCUIT_HALF_OPEN_SUCCESSES,
  CIRCUIT_PROBE_RETRY_MS,
  DEFAULT_CIRCUIT_CONFIG,
  circuitBreaker,
  flushPendingWrites,
} from './circuit-breaker'
export type { CircuitBreakerConfig, CircuitSnapshot } from './circuit-breaker'

export {
  SAGA_COMPENSATION_SEQ_OFFSET,
  SAGA_MAX_STEP_ATTEMPTS,
  SAGA_MAX_STEPS,
  saga,
} from './saga'
export type { SagaDefinition, SagaRunView, SagaStepDef, SagaStepView } from './saga'

export {
  WATCHDOG_DEADLOCK_MIN_STEPS,
  WATCHDOG_DEADLOCK_SUSPECT_MIN,
  WATCHDOG_DEADLOCK_WINDOW,
  WATCHDOG_DLQ_BACKLOG_THRESHOLD,
  WATCHDOG_SCHEDULER_MISS_FACTOR,
  WATCHDOG_SCHEDULER_TICK_MS,
  WATCHDOG_STALL_ABORT_MS,
  WATCHDOG_STALL_WARN_MS,
  WATCHDOG_TRIGGER_BACKLOG_THRESHOLD,
  runLiveness,
  setSchedulerProbe,
  watchdog,
} from './watchdog'
export type { ObserveInput, WatchdogView } from './watchdog'

export {
  DEAD_LETTER_DEFAULT_LIMIT,
  DEAD_LETTER_DEFAULT_MAX_ATTEMPTS,
  DEAD_LETTER_REPLAY_STALE_MS,
  deadLetter,
} from './dead-letter'
export type { DeadLetterListFilter, DeadLetterStats, DeadLetterView } from './dead-letter'

export {
  BACKPRESSURE_QUEUES,
  DEFAULT_QUEUE_CONFIG,
  backpressure,
  isBackpressureQueue,
  shedError,
} from './backpressure'
export type { AdmissionDecision, BackpressureQueue, QueueConfig, QueueDepthSnapshot } from './backpressure'

export {
  RUNBOOK_CATALOG,
  RUNBOOK_STALE_CIRCUIT_MS,
  RUNBOOK_STALE_LOCK_MS,
  RUNBOOK_STALE_WATCHDOG_MS,
  RUNBOOK_STUCK_TRIGGER_MS,
  escalateStaleWatchdogs,
  evaluate,
  failStuckTriggerEvents,
  purgeStaleLocks,
  resetStaleCircuits,
  runbooks,
  scanDueDeadLetters,
} from './runbooks'
export type { RunbookCatalogEntry, RunbookCheckResult, RunbookEvaluation } from './runbooks'

export {
  bindInMemoryReliability,
  bindReliability,
  createInMemoryRepositories,
  domainError,
  err,
  ok,
  systemClock,
  unbindReliability,
} from './types'
export type {
  CircuitStateRepo,
  Clock,
  DeadLetterRepo,
  IdempotencyRepo,
  InMemoryRepositories,
  ReliabilityBinding,
  ReliabilityRepositories,
  ReliabilitySeed,
  Result,
  RunRepo,
  SagaRepo,
  TriggerEventRepo,
  WatchdogRecordRepo,
} from './types'
export type { DomainError, ErrorCode } from './types'
