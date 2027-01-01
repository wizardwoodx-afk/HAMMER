/**
 * Local contracts and repository ports for the reliability module.
 *
 * The shared Result envelope defaults its error type to `Error`, while the
 * reliability pipeline carries a `DomainError` on every failure channel. This
 * alias re-pins that default and delegates the runtime helpers to the shared
 * module. Persistence is expressed as injected ports: the module never imports
 * a database client, so callers bind whichever store they use (the bundled
 * in-memory binding is sufficient for tests and local composition).
 */

import type { Result as SharedResult } from '../shared/result'
import type { DomainError } from '../shared/wireErrors'

export { err, ok } from '../shared/result'
export type { Err, Ok } from '../shared/result'
export { domainError, Errors, isDomainError } from '../shared/wireErrors'
export type { DomainError, ErrorCode } from '../shared/wireErrors'

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>

// ---------------------------------------------------------------------------
// Clock port
// ---------------------------------------------------------------------------

/** Injectable wall clock. */
export interface Clock {
  now(): number
}

/** Clock backed by the host wall clock. */
export const systemClock: Clock = { now: () => Date.now() }

// ---------------------------------------------------------------------------
// Persisted row shapes (timestamps are epoch milliseconds)
// ---------------------------------------------------------------------------

export interface CircuitStateRow {
  dependency: string
  state: string
  failureCount: number
  successCount: number
  consecutiveSuccesses: number
  lastFailureAt: number | null
  lastFailureClass: string
  lastSuccessAt: number | null
  openedAt: number | null
  cooldownMs: number
  configJson: string
}

export interface DeadLetterEntryRow {
  id: string
  source: string
  subjectRef: string
  payloadJson: string
  errorText: string
  errorClass: string
  attempts: number
  maxAttempts: number
  status: string
  nextRetryAt: number | null
  lastAttemptAt: number | null
  resolvedAt: number | null
  createdAt: number
}

export type NewDeadLetterEntry = Omit<DeadLetterEntryRow, 'id' | 'createdAt'>

export type DeadLetterEntryPatch = Partial<
  Pick<
    DeadLetterEntryRow,
    'status' | 'attempts' | 'errorText' | 'errorClass' | 'nextRetryAt' | 'lastAttemptAt' | 'resolvedAt'
  >
>

export interface IdempotencyRecordRow {
  id: string
  key: string
  scope: string
  requestHash: string
  status: string
  resultJson: string
  attempts: number
  lockedAt: number
  expiresAt: number
}

export type NewIdempotencyRecord = Omit<IdempotencyRecordRow, 'id'>

export type IdempotencyPatch = Partial<
  Pick<IdempotencyRecordRow, 'status' | 'resultJson' | 'attempts' | 'lockedAt'>
>

export interface SagaStepRow {
  id: string
  sagaId: string
  seq: number
  name: string
  kind: string
  status: string
  attemptCount: number
  payloadJson: string
  resultJson: string
  errorText: string
  startedAt: number | null
  finishedAt: number | null
}

export interface SagaRunRow {
  id: string
  name: string
  description: string
  status: string
  workspaceId: string | null
  stepCount: number
  completedSteps: number
  resultJson: string
  errorText: string
  startedAt: number
  finishedAt: number | null
}

export type NewSagaStep = Omit<SagaStepRow, 'id'>
export type NewSagaRun = Omit<SagaRunRow, 'id'>

export type SagaStepPatch = Partial<
  Pick<SagaStepRow, 'status' | 'attemptCount' | 'resultJson' | 'errorText' | 'startedAt' | 'finishedAt'>
>

export type SagaRunPatch = Partial<
  Pick<SagaRunRow, 'status' | 'completedSteps' | 'resultJson' | 'errorText' | 'finishedAt'>
>

export interface WatchdogRecordRow {
  id: string
  target: string
  targetId: string
  kind: string
  severity: string
  detail: string
  actionTaken: string
  observedAt: number
  resolvedAt: number | null
}

export type NewWatchdogRecord = Pick<
  WatchdogRecordRow,
  'target' | 'targetId' | 'kind' | 'severity' | 'detail' | 'actionTaken'
>

export interface RunLivenessRow {
  id: string
  status: string
  updatedAt: number
}

export interface RecentToolStep {
  runId: string
  toolName: string
  argsJson: string
}

export interface StuckTriggerRow {
  id: string
  triggerId: string
  attemptCount: number
}

// ---------------------------------------------------------------------------
// Repository ports
// ---------------------------------------------------------------------------

/** Persistence for per-dependency breaker state. */
export interface CircuitStateRepo {
  find(dependency: string): Promise<CircuitStateRow | null>
  upsert(row: CircuitStateRow): Promise<CircuitStateRow>
  listOpenedBefore(cutoff: number, limit: number): Promise<Array<{ dependency: string; openedAt: number | null }>>
}

/** Persistence for parked work awaiting replay. */
export interface DeadLetterRepo {
  create(data: NewDeadLetterEntry): Promise<DeadLetterEntryRow>
  findById(id: string): Promise<DeadLetterEntryRow | null>
  update(id: string, patch: DeadLetterEntryPatch): Promise<DeadLetterEntryRow>
  list(filter: { status?: string; source?: string; limit: number }): Promise<DeadLetterEntryRow[]>
  countByStatus(): Promise<Record<string, number>>
  countPendingBySource(): Promise<Record<string, number>>
  countPending(): Promise<number>
  oldestPending(): Promise<DeadLetterEntryRow | null>
  findDue(now: number, limit: number): Promise<DeadLetterEntryRow[]>
}

/** Persistence for idempotency leases and committed results. */
export interface IdempotencyRepo {
  findByKey(key: string): Promise<IdempotencyRecordRow | null>
  create(data: NewIdempotencyRecord): Promise<IdempotencyRecordRow>
  deleteById(id: string): Promise<number>
  deleteByIds(ids: readonly string[]): Promise<number>
  updateStatus(id: string, expectedStatus: string, patch: IdempotencyPatch): Promise<number>
  takeOver(id: string, expectedStatus: string, expectedLockedAt: number, patch: IdempotencyPatch): Promise<number>
  deleteExpired(now: number): Promise<number>
  listStaleInFlight(cutoff: number, limit: number): Promise<IdempotencyRecordRow[]>
}

/** Persistence for saga runs and their step rows. */
export interface SagaRepo {
  createRunWithSteps(run: NewSagaRun, steps: readonly NewSagaStep[]): Promise<SagaRunRow>
  findRun(id: string): Promise<SagaRunRow | null>
  findRunWithSteps(id: string): Promise<{ run: SagaRunRow; steps: SagaStepRow[] } | null>
  updateRun(id: string, patch: SagaRunPatch): Promise<SagaRunRow>
  listActionSteps(sagaId: string): Promise<SagaStepRow[]>
  listSteps(sagaId: string): Promise<SagaStepRow[]>
  findStep(sagaId: string, seq: number): Promise<SagaStepRow | null>
  createStep(step: NewSagaStep): Promise<SagaStepRow>
  updateStep(id: string, patch: SagaStepPatch): Promise<SagaStepRow>
  skipPendingActionsAfter(sagaId: string, seq: number): Promise<number>
  setTwinStatus(sagaId: string, seq: number, expectedStatus: string, patch: SagaStepPatch): Promise<number>
}

/** Persistence for watchdog observations and the run liveness view. */
export interface WatchdogRecordRepo {
  create(data: NewWatchdogRecord, now: number): Promise<WatchdogRecordRow>
  findOpen(target: string, targetId: string, kind: string): Promise<WatchdogRecordRow | null>
  /** Unresolved stall notifications eligible for recovery (terminal actions excluded). */
  listOpenStalls(limit: number): Promise<WatchdogRecordRow[]>
  listStaleCritical(cutoff: number, limit: number): Promise<WatchdogRecordRow[]>
  update(id: string, patch: Partial<Pick<WatchdogRecordRow, 'resolvedAt' | 'actionTaken'>>): Promise<WatchdogRecordRow>
  listRecent(limit: number, severity?: string): Promise<WatchdogRecordRow[]>
  escalate(ids: readonly string[], resolvedAt: number): Promise<number>
}

/** Run-state view used by the stall and abort sweeps. */
export interface RunRepo {
  listInFlight(statuses: readonly string[], limit: number): Promise<RunLivenessRow[]>
  find(id: string): Promise<RunLivenessRow | null>
  fail(id: string, completedAt: number): Promise<void>
  addSystemMessage(runId: string, content: string): Promise<void>
}

/** Trigger-event view used by backlog and re-drain checks. */
export interface TriggerEventRepo {
  countPending(): Promise<number>
  listStuck(cutoff: number, limit: number): Promise<StuckTriggerRow[]>
  failStuck(ids: readonly string[], now: number): Promise<number>
}

/** Recent tool-step view used by the deadlock heuristic. */
export interface RunStepRepo {
  listRecentToolSteps(cutoff: number, limit: number): Promise<RecentToolStep[]>
}

/** The complete persistence surface the reliability module depends on. */
export interface ReliabilityRepositories {
  circuitStates: CircuitStateRepo
  deadLetters: DeadLetterRepo
  idempotency: IdempotencyRepo
  sagas: SagaRepo
  watchdogRecords: WatchdogRecordRepo
  runs: RunRepo
  triggerEvents: TriggerEventRepo
  runSteps: RunStepRepo
}

/** Direct writers for read-only liveness views, used when seeding a store. */
export interface ReliabilitySeed {
  putRun(row: RunLivenessRow): void
  putTriggerEvent(row: StuckTriggerRow & { status: string; processAfter: number }): void
  addToolStep(step: RecentToolStep & { createdAt: number }): void
}

/** In-memory store plus its direct seeding surface. */
export interface InMemoryRepositories extends ReliabilityRepositories {
  seed: ReliabilitySeed
}

// ---------------------------------------------------------------------------
// Binding
// ---------------------------------------------------------------------------

/** Dependency bundle bound by the application shell. */
export interface ReliabilityBinding {
  repos: ReliabilityRepositories
  clock?: Clock
}

let active: ReliabilityBinding | undefined

/** Bind the repositories (and optional clock) used by the reliability module. */
export function bindReliability(binding: ReliabilityBinding): void {
  active = { ...binding, clock: binding.clock ?? systemClock }
}

/** Clear the active binding. */
export function unbindReliability(): void {
  active = undefined
}

/** Return the bound repositories or fail loudly when the module is not wired. */
export function reliabilityRepositories(): ReliabilityRepositories {
  if (active === undefined) throw new Error('Reliability repositories are not bound.')
  return active.repos
}

/** Current time from the bound clock; falls back to the host clock if unbound. */
export function currentTime(): number {
  return active?.clock?.now() ?? Date.now()
}

// ---------------------------------------------------------------------------
// In-memory binding
// ---------------------------------------------------------------------------

function idGenerator(prefix: string): () => string {
  let counter = 0
  return () => {
    counter += 1
    return `${prefix}_${counter.toString(36)}`
  }
}

function copy<T>(value: T): T {
  return { ...value }
}

/**
 * Build a self-contained in-memory implementation of every repository port.
 * Suitable for tests and local composition where no durable store is present.
 */
export function createInMemoryRepositories(): InMemoryRepositories {
  const circuitRows = new Map<string, CircuitStateRow>()
  const deadLetterRows = new Map<string, DeadLetterEntryRow>()
  const idempotencyRows = new Map<string, IdempotencyRecordRow>()
  const sagaRuns = new Map<string, SagaRunRow>()
  const sagaSteps = new Map<string, SagaStepRow>()
  const watchdogRows = new Map<string, WatchdogRecordRow>()
  const runRows = new Map<string, RunLivenessRow>()
  const runMessages: Array<{ runId: string; content: string }> = []
  const triggerRows = new Map<string, StuckTriggerRow & { status: string; processAfter: number }>()
  const toolSteps: Array<RecentToolStep & { createdAt: number }> = []

  const nextDeadLetterId = idGenerator('dlq')
  const nextIdempotencyId = idGenerator('idem')
  const nextSagaRunId = idGenerator('saga')
  const nextSagaStepId = idGenerator('step')
  const nextWatchdogId = idGenerator('wd')

  const circuitStates: CircuitStateRepo = {
    async find(dependency) {
      const row = circuitRows.get(dependency)
      return row === undefined ? null : copy(row)
    },
    async upsert(row) {
      const stored = copy(row)
      circuitRows.set(row.dependency, stored)
      return copy(stored)
    },
    async listOpenedBefore(cutoff, limit) {
      return [...circuitRows.values()]
        .filter((row) => row.state === 'open' && row.openedAt !== null && row.openedAt < cutoff)
        .sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0))
        .slice(0, limit)
        .map((row) => ({ dependency: row.dependency, openedAt: row.openedAt }))
    },
  }

  const deadLetters: DeadLetterRepo = {
    async create(data) {
      const row: DeadLetterEntryRow = { ...data, id: nextDeadLetterId(), createdAt: currentTime() }
      deadLetterRows.set(row.id, row)
      return copy(row)
    },
    async findById(id) {
      const row = deadLetterRows.get(id)
      return row === undefined ? null : copy(row)
    },
    async update(id, patch) {
      const row = deadLetterRows.get(id)
      if (row === undefined) throw new Error(`Dead-letter entry '${id}' not found.`)
      Object.assign(row, patch)
      return copy(row)
    },
    async list(filter) {
      return [...deadLetterRows.values()]
        .filter((row) => filter.status === undefined || row.status === filter.status)
        .filter((row) => filter.source === undefined || row.source === filter.source)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, filter.limit)
        .map(copy)
    },
    async countByStatus() {
      const counts: Record<string, number> = {}
      for (const row of deadLetterRows.values()) counts[row.status] = (counts[row.status] ?? 0) + 1
      return counts
    },
    async countPendingBySource() {
      const counts: Record<string, number> = {}
      for (const row of deadLetterRows.values()) {
        if (row.status === 'pending') counts[row.source] = (counts[row.source] ?? 0) + 1
      }
      return counts
    },
    async countPending() {
      let count = 0
      for (const row of deadLetterRows.values()) if (row.status === 'pending') count += 1
      return count
    },
    async oldestPending() {
      const oldest = [...deadLetterRows.values()]
        .filter((row) => row.status === 'pending')
        .sort((a, b) => a.createdAt - b.createdAt)[0]
      return oldest === undefined ? null : copy(oldest)
    },
    async findDue(now, limit) {
      return [...deadLetterRows.values()]
        .filter((row) => row.status === 'pending' && (row.nextRetryAt === null || row.nextRetryAt <= now))
        .sort((a, b) => (a.nextRetryAt ?? 0) - (b.nextRetryAt ?? 0) || a.createdAt - b.createdAt)
        .slice(0, limit)
        .map(copy)
    },
  }

  const idempotency: IdempotencyRepo = {
    async findByKey(key) {
      for (const row of idempotencyRows.values()) if (row.key === key) return copy(row)
      return null
    },
    async create(data) {
      for (const row of idempotencyRows.values()) {
        if (row.key === data.key) throw Object.assign(new Error('duplicate key'), { code: 'P2002' })
      }
      const row: IdempotencyRecordRow = { ...data, id: nextIdempotencyId() }
      idempotencyRows.set(row.id, row)
      return copy(row)
    },
    async deleteById(id) {
      return idempotencyRows.delete(id) ? 1 : 0
    },
    async deleteByIds(ids) {
      let count = 0
      for (const id of ids) if (idempotencyRows.delete(id)) count += 1
      return count
    },
    async updateStatus(id, expectedStatus, patch) {
      const row = idempotencyRows.get(id)
      if (row === undefined || row.status !== expectedStatus) return 0
      Object.assign(row, patch)
      return 1
    },
    async takeOver(id, expectedStatus, expectedLockedAt, patch) {
      const row = idempotencyRows.get(id)
      if (row === undefined || row.status !== expectedStatus || row.lockedAt !== expectedLockedAt) return 0
      Object.assign(row, patch)
      return 1
    },
    async deleteExpired(now) {
      let count = 0
      for (const [id, row] of idempotencyRows) {
        if (row.expiresAt <= now) {
          idempotencyRows.delete(id)
          count += 1
        }
      }
      return count
    },
    async listStaleInFlight(cutoff, limit) {
      return [...idempotencyRows.values()]
        .filter((row) => row.status === 'in_flight' && row.lockedAt < cutoff)
        .slice(0, limit)
        .map(copy)
    },
  }

  const sagas: SagaRepo = {
    async createRunWithSteps(run, steps) {
      const row: SagaRunRow = { ...run, id: nextSagaRunId() }
      sagaRuns.set(row.id, row)
      for (const step of steps) {
        const stored: SagaStepRow = { ...step, sagaId: row.id, id: nextSagaStepId() }
        sagaSteps.set(stored.id, stored)
      }
      return copy(row)
    },
    async findRun(id) {
      const row = sagaRuns.get(id)
      return row === undefined ? null : copy(row)
    },
    async findRunWithSteps(id) {
      const run = sagaRuns.get(id)
      if (run === undefined) return null
      const steps = [...sagaSteps.values()].filter((step) => step.sagaId === id).sort((a, b) => a.seq - b.seq)
      return { run: copy(run), steps: steps.map(copy) }
    },
    async updateRun(id, patch) {
      const row = sagaRuns.get(id)
      if (row === undefined) throw new Error(`Saga '${id}' not found.`)
      Object.assign(row, patch)
      return copy(row)
    },
    async listActionSteps(sagaId) {
      return [...sagaSteps.values()]
        .filter((step) => step.sagaId === sagaId && step.kind === 'action')
        .sort((a, b) => a.seq - b.seq)
        .map(copy)
    },
    async listSteps(sagaId) {
      return [...sagaSteps.values()].filter((step) => step.sagaId === sagaId).sort((a, b) => a.seq - b.seq).map(copy)
    },
    async findStep(sagaId, seq) {
      const row = [...sagaSteps.values()].find((step) => step.sagaId === sagaId && step.seq === seq)
      return row === undefined ? null : copy(row)
    },
    async createStep(step) {
      const row: SagaStepRow = { ...step, id: nextSagaStepId() }
      sagaSteps.set(row.id, row)
      return copy(row)
    },
    async updateStep(id, patch) {
      const row = sagaSteps.get(id)
      if (row === undefined) throw new Error(`Saga step '${id}' not found.`)
      Object.assign(row, patch)
      return copy(row)
    },
    async skipPendingActionsAfter(sagaId, seq) {
      let count = 0
      for (const row of sagaSteps.values()) {
        if (row.sagaId === sagaId && row.kind === 'action' && row.seq > seq && row.status === 'pending') {
          row.status = 'skipped'
          count += 1
        }
      }
      return count
    },
    async setTwinStatus(sagaId, seq, expectedStatus, patch) {
      const row = [...sagaSteps.values()].find((step) => step.sagaId === sagaId && step.seq === seq)
      if (row === undefined || row.status !== expectedStatus) return 0
      Object.assign(row, patch)
      return 1
    },
  }

  const watchdogRecords: WatchdogRecordRepo = {
    async create(data, now) {
      const row: WatchdogRecordRow = {
        ...data,
        id: nextWatchdogId(),
        observedAt: now,
        resolvedAt: null,
      }
      watchdogRows.set(row.id, row)
      return copy(row)
    },
    async findOpen(target, targetId, kind) {
      const row = [...watchdogRows.values()].find(
        (entry) => entry.target === target && entry.targetId === targetId && entry.kind === kind && entry.resolvedAt === null,
      )
      return row === undefined ? null : copy(row)
    },
    async listOpenStalls(limit) {
      return [...watchdogRows.values()]
        .filter(
          (row) =>
            row.target === 'run' &&
            row.kind === 'stall' &&
            row.resolvedAt === null &&
            (row.actionTaken === 'notified' || row.actionTaken === 'none'),
        )
        .sort((a, b) => b.observedAt - a.observedAt)
        .slice(0, limit)
        .map(copy)
    },
    async listStaleCritical(cutoff, limit) {
      return [...watchdogRows.values()]
        .filter(
          (row) =>
            row.severity === 'critical' &&
            row.resolvedAt === null &&
            row.actionTaken !== 'escalated' &&
            row.actionTaken !== 'aborted' &&
            row.actionTaken !== 'recovered' &&
            row.observedAt < cutoff,
        )
        .slice(0, limit)
        .map(copy)
    },
    async update(id, patch) {
      const row = watchdogRows.get(id)
      if (row === undefined) throw new Error(`Watchdog record '${id}' not found.`)
      Object.assign(row, patch)
      return copy(row)
    },
    async listRecent(limit, severity) {
      return [...watchdogRows.values()]
        .filter((row) => severity === undefined || row.severity === severity)
        .sort((a, b) => b.observedAt - a.observedAt)
        .slice(0, limit)
        .map(copy)
    },
    async escalate(ids, resolvedAt) {
      let count = 0
      for (const id of ids) {
        const row = watchdogRows.get(id)
        if (row === undefined) continue
        row.actionTaken = 'escalated'
        row.resolvedAt = resolvedAt
        count += 1
      }
      return count
    },
  }

  const runs: RunRepo = {
    async listInFlight(statuses, limit) {
      const wanted = new Set<string>(statuses)
      return [...runRows.values()]
        .filter((row) => wanted.has(row.status))
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, limit)
        .map(copy)
    },
    async find(id) {
      const row = runRows.get(id)
      return row === undefined ? null : copy(row)
    },
    async fail(id, completedAt) {
      const row = runRows.get(id)
      if (row !== undefined) {
        row.status = 'failed'
        row.updatedAt = completedAt
      }
    },
    async addSystemMessage(runId, content) {
      runMessages.push({ runId, content })
    },
  }

  const triggerEvents: TriggerEventRepo = {
    async countPending() {
      let count = 0
      for (const row of triggerRows.values()) if (row.status === 'pending') count += 1
      return count
    },
    async listStuck(cutoff, limit) {
      return [...triggerRows.values()]
        .filter((row) => row.status === 'processing' && row.processAfter < cutoff)
        .slice(0, limit)
        .map((row) => ({ id: row.id, triggerId: row.triggerId, attemptCount: row.attemptCount }))
    },
    async failStuck(ids, now) {
      let count = 0
      for (const id of ids) {
        const row = triggerRows.get(id)
        if (row === undefined || row.status !== 'processing') continue
        row.status = 'failed'
        row.processAfter = now
        count += 1
      }
      return count
    },
  }

  const runSteps: RunStepRepo = {
    async listRecentToolSteps(cutoff, limit) {
      return toolSteps
        .filter((step) => step.createdAt >= cutoff)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map(({ runId, toolName, argsJson }) => ({ runId, toolName, argsJson }))
    },
  }

  const seed: ReliabilitySeed = {
    putRun(row) {
      runRows.set(row.id, copy(row))
    },
    putTriggerEvent(row) {
      triggerRows.set(row.id, copy(row))
    },
    addToolStep(step) {
      toolSteps.push(copy(step))
    },
  }

  return { circuitStates, deadLetters, idempotency, sagas, watchdogRecords, runs, triggerEvents, runSteps, seed }
}

/**
 * Bind a fresh in-memory store and return it, optionally with a fake clock and
 * a seed callback for the liveness views.
 */
export function bindInMemoryReliability(options?: {
  clock?: Clock
  seed?: (repos: InMemoryRepositories) => void
}): InMemoryRepositories {
  const repos = createInMemoryRepositories()
  options?.seed?.(repos)
  bindReliability({ repos, clock: options?.clock })
  return repos
}
