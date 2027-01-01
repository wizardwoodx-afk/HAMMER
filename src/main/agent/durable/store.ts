/**
 * SQLite-backed Durable Control Store (WAL mode, PRAGMA user_version = 1).
 *
 * Provides:
 * - Atomic transactions spanning workflow state, append-only journal,
 *   versioned checkpoints (`ckpt_*`), timers, and outbox events.
 * - Monotonically increasing worker lease fencing tokens (`fence_tok`) with
 *   Wall 1 rejection of stale writes (`STALE_FENCE`).
 * - Durable LLM invocation ledger (`PENDING -> IN_FLIGHT -> SUCCEEDED |
 *   FAILED_FINAL | UNKNOWN`) so committed calls replay free and `UNKNOWN`
 *   calls must reconcile before retry.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import {
  assertLegalTransition,
  assertPinnedWorkflowVersion,
  isParkedState
} from './stateMachine'
import {
  DURABLE_SCHEMA_VERSION,
  DurableExecutionError,
  type BudgetAxis,
  type DurableRunState,
  type LeaseGrant,
  type LlmInvocationRecord,
  type LlmInvocationStatus,
  type OutboxEventRecord,
  type WorkflowCheckpointRecord,
  type WorkflowJournalRecord,
  type WorkflowRunRecord
} from './types'

export type DurableMetricKey =
  | 'stale_fence_rejects'
  | 'budget_hits'
  | 'drift_aborts'
  | 'timer_total_lag_ms'
  | 'timer_fire_count'
  | 'timer_max_lag_ms'

const INITIAL_METRICS: readonly DurableMetricKey[] = [
  'stale_fence_rejects',
  'budget_hits',
  'drift_aborts',
  'timer_total_lag_ms',
  'timer_fire_count',
  'timer_max_lag_ms'
]

/** Deterministic JSON serialization with sorted object keys for hashing. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']'
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return (
    '{' +
    keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',') +
    '}'
  )
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

export function computePayloadHash(payload: unknown): string {
  return sha256Hex(canonicalJson(payload))
}

export function computeIdempotencyKey(
  runId: string,
  op: string,
  target: string,
  payloadHash: string
): string {
  return `idem:${sha256Hex(canonicalJson({ runId, op, target, payloadHash }))}`
}

export interface DurableControlStoreOptions {
  dbPath: string
  clock?: () => number
  idFactory?: (prefix: string) => string
  busyTimeoutMs?: number
}

export interface CreateRunInput {
  runId?: string
  tenantId: string
  workflowName: string
  workflowVersion: string
  initialState?: 'SCHEDULED' | 'RUNNING'
  configRevision?: string
  deadlineAt?: number | null
  metadata?: Record<string, unknown>
  budget?: {
    deadlineAt?: number | null
    maxSteps?: number | null
    maxRepeatedActions?: number | null
    maxTokens?: number | null
    maxCostUsd?: number | null
    maxRetries?: number | null
  }
}

export interface TransitionRunInput {
  runId: string
  toState: DurableRunState
  eventType: string
  summary: string
  fenceTok?: number
  systemOverride?: boolean
  workflowVersion?: string
  stepId?: string | null
  lastError?: string | null
  payload?: Record<string, unknown>
  checkpoint?: {
    data: Record<string, unknown>
    checkpointId?: string
  }
  timers?: Array<{
    timerId?: string
    kind: string
    wakeAt: number
    payloadRef?: string | null
    scheduleId?: string | null
  }>
  outbox?: Array<{
    eventId?: string
    topic: string
    payload: Record<string, unknown>
  }>
}

export interface SaveCheckpointInput {
  runId: string
  data: Record<string, unknown>
  fenceTok?: number
  systemOverride?: boolean
  workflowVersion?: string
  checkpointId?: string
  summary?: string
}

export interface RunLlmInvocationInput<T> {
  runId: string
  tenantId: string
  stepId: string
  model: string
  requestPayload: unknown
  fenceTok: number
  idempotencyKey?: string
  invoke: (ctx: { invocationId: string; idempotencyKey: string }) => Promise<{
    response: T
    promptTokens?: number
    completionTokens?: number
    costUsd?: number
  }>
  reconcile?: (existing: LlmInvocationRecord) => Promise<
    | {
        status: 'SUCCEEDED'
        response: T
        promptTokens?: number
        completionTokens?: number
        costUsd?: number
      }
    | { status: 'FAILED_FINAL'; error: string }
    | { status: 'UNKNOWN'; error?: string }
  >
  isFinalError?: (err: unknown) => boolean
}

export interface RunLlmInvocationResult<T> {
  replayed: boolean
  reconciled: boolean
  status: 'SUCCEEDED' | 'FAILED_FINAL'
  response?: T
  error?: string | null
  invocation: LlmInvocationRecord
}

interface RawRunRow {
  run_id: string
  tenant_id: string
  workflow_name: string
  workflow_version: string
  state: DurableRunState
  checkpoint_id: string | null
  checkpoint_seq: number
  fence_tok: number
  lease_owner: string | null
  lease_expires_at: number | null
  config_revision: string
  deadline_at: number | null
  step_count: number
  last_error: string | null
  metadata_json: string
  created_at: number
  updated_at: number
  parked_at: number | null
}

interface RawJournalRow {
  journal_seq: number
  run_id: string
  tenant_id: string
  event_type: string
  from_state: DurableRunState | null
  to_state: DurableRunState | null
  step_id: string | null
  workflow_version: string
  fence_tok: number | null
  summary: string
  payload_json: string
  created_at: number
}

interface RawCheckpointRow {
  checkpoint_id: string
  run_id: string
  tenant_id: string
  seq: number
  workflow_version: string
  state: DurableRunState
  state_json: string
  state_hash: string
  created_at: number
}

interface RawOutboxRow {
  event_id: string
  run_id: string
  tenant_id: string
  topic: string
  payload_json: string
  status: 'pending' | 'dispatched'
  attempts: number
  created_at: number
  dispatched_at: number | null
}

interface RawLlmRow {
  invocation_id: string
  run_id: string
  tenant_id: string
  step_id: string
  idempotency_key: string
  request_hash: string
  model: string
  status: LlmInvocationStatus
  response_json: string | null
  error: string | null
  prompt_tokens: number
  completion_tokens: number
  cost_usd: number
  attempt_count: number
  fence_tok: number | null
  created_at: number
  updated_at: number
}

function mapRun(row: RawRunRow): WorkflowRunRecord {
  return {
    runId: row.run_id,
    tenantId: row.tenant_id,
    workflowName: row.workflow_name,
    workflowVersion: row.workflow_version,
    state: row.state,
    checkpointId: row.checkpoint_id,
    checkpointSeq: row.checkpoint_seq,
    fenceTok: row.fence_tok,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    configRevision: row.config_revision,
    deadlineAt: row.deadline_at,
    stepCount: row.step_count,
    lastError: row.last_error,
    metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    parkedAt: row.parked_at
  }
}

function mapJournal(row: RawJournalRow): WorkflowJournalRecord {
  return {
    journalSeq: row.journal_seq,
    runId: row.run_id,
    tenantId: row.tenant_id,
    eventType: row.event_type,
    fromState: row.from_state,
    toState: row.to_state,
    stepId: row.step_id,
    workflowVersion: row.workflow_version,
    fenceTok: row.fence_tok,
    summary: row.summary,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    createdAt: row.created_at
  }
}

function mapCheckpoint(row: RawCheckpointRow): WorkflowCheckpointRecord {
  return {
    checkpointId: row.checkpoint_id,
    runId: row.run_id,
    tenantId: row.tenant_id,
    seq: row.seq,
    workflowVersion: row.workflow_version,
    state: row.state,
    data: JSON.parse(row.state_json) as Record<string, unknown>,
    stateHash: row.state_hash,
    createdAt: row.created_at
  }
}

function mapOutbox(row: RawOutboxRow): OutboxEventRecord {
  return {
    eventId: row.event_id,
    runId: row.run_id,
    tenantId: row.tenant_id,
    topic: row.topic,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    status: row.status,
    attempts: row.attempts,
    createdAt: row.created_at,
    dispatchedAt: row.dispatched_at
  }
}

function mapLlm(row: RawLlmRow): LlmInvocationRecord {
  return {
    invocationId: row.invocation_id,
    runId: row.run_id,
    tenantId: row.tenant_id,
    stepId: row.step_id,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    model: row.model,
    status: row.status,
    response: row.response_json !== null ? JSON.parse(row.response_json) : undefined,
    error: row.error,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    costUsd: row.cost_usd,
    attemptCount: row.attempt_count,
    fenceTok: row.fence_tok,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS workflow_runs (
  run_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  workflow_version TEXT NOT NULL,
  state TEXT NOT NULL,
  checkpoint_id TEXT,
  checkpoint_seq INTEGER NOT NULL DEFAULT 0,
  fence_tok INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  config_revision TEXT NOT NULL DEFAULT 'rev-0',
  deadline_at INTEGER,
  step_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  parked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_tenant_state ON workflow_runs(tenant_id, state);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_state ON workflow_runs(state);

CREATE TABLE IF NOT EXISTS workflow_journal (
  journal_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  step_id TEXT,
  workflow_version TEXT NOT NULL,
  fence_tok INTEGER,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);
CREATE INDEX IF NOT EXISTS idx_workflow_journal_run ON workflow_journal(run_id, journal_seq);

CREATE TRIGGER IF NOT EXISTS trg_workflow_journal_no_update
BEFORE UPDATE ON workflow_journal
BEGIN
  SELECT RAISE(ABORT, 'workflow_journal is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_workflow_journal_no_delete
BEFORE DELETE ON workflow_journal
BEGIN
  SELECT RAISE(ABORT, 'workflow_journal is append-only');
END;

CREATE TABLE IF NOT EXISTS workflow_checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  workflow_version TEXT NOT NULL,
  state TEXT NOT NULL,
  state_json TEXT NOT NULL,
  state_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(run_id, seq),
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);
CREATE INDEX IF NOT EXISTS idx_workflow_checkpoints_run ON workflow_checkpoints(run_id, seq);

CREATE TABLE IF NOT EXISTS outbox_events (
  event_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);
CREATE INDEX IF NOT EXISTS idx_outbox_events_status ON outbox_events(status, created_at);

CREATE TABLE IF NOT EXISTS llm_invocations (
  invocation_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  response_json TEXT,
  error TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  fence_tok INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);
CREATE INDEX IF NOT EXISTS idx_llm_invocations_run_status ON llm_invocations(run_id, status);

CREATE TABLE IF NOT EXISTS tool_mutations (
  mutation_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  op TEXT NOT NULL,
  target TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  irreversible INTEGER NOT NULL DEFAULT 0,
  external_ref TEXT,
  result_json TEXT,
  error TEXT,
  fence_tok INTEGER NOT NULL,
  approval_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);
CREATE INDEX IF NOT EXISTS idx_tool_mutations_target_status ON tool_mutations(tenant_id, target, status);
CREATE INDEX IF NOT EXISTS idx_tool_mutations_run_status ON tool_mutations(run_id, status);

CREATE TABLE IF NOT EXISTS durable_timers (
  timer_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  wake_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  payload_ref TEXT,
  schedule_id TEXT,
  fired_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);
CREATE INDEX IF NOT EXISTS idx_durable_timers_status_wake ON durable_timers(status, wake_at);
CREATE INDEX IF NOT EXISTS idx_durable_timers_run ON durable_timers(run_id, status);

CREATE TABLE IF NOT EXISTS cron_schedules (
  schedule_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  workflow_version TEXT NOT NULL,
  cron_expr TEXT NOT NULL,
  time_basis TEXT NOT NULL,
  timezone TEXT NOT NULL,
  overlap_policy TEXT NOT NULL,
  misfire_policy TEXT NOT NULL,
  jitter_ms INTEGER NOT NULL DEFAULT 0,
  rate_limit_per_window INTEGER NOT NULL,
  rate_limit_window_ms INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at INTEGER NOT NULL,
  last_run_at INTEGER,
  active_run_id TEXT,
  queued_slots INTEGER NOT NULL DEFAULT 0,
  payload_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cron_schedules_due ON cron_schedules(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS schedule_rate_hits (
  hit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  hit_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_schedule_rate_hits_lookup ON schedule_rate_hits(tenant_id, schedule_id, hit_at);

CREATE TABLE IF NOT EXISTS approvals (
  approval_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  op TEXT NOT NULL,
  target TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  config_revision TEXT NOT NULL,
  approver TEXT,
  status TEXT NOT NULL,
  decision_note TEXT,
  edited_args_json TEXT,
  escalation_timer_id TEXT,
  original_deadline_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  escalation_level INTEGER NOT NULL DEFAULT 0,
  max_escalations INTEGER NOT NULL DEFAULT 0,
  timeout_action TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  consumed_at INTEGER,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);
CREATE INDEX IF NOT EXISTS idx_approvals_run_status ON approvals(run_id, status);
CREATE INDEX IF NOT EXISTS idx_approvals_status_created ON approvals(status, created_at);

CREATE TABLE IF NOT EXISTS run_budgets (
  run_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  deadline_at INTEGER,
  max_steps INTEGER,
  steps_used INTEGER NOT NULL DEFAULT 0,
  max_repeated_actions INTEGER,
  max_tokens INTEGER,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  max_cost_usd REAL,
  cost_used_usd REAL NOT NULL DEFAULT 0,
  max_retries INTEGER,
  retries_used INTEGER NOT NULL DEFAULT 0,
  loop_window_json TEXT NOT NULL DEFAULT '[]',
  breached_axis TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id)
);

CREATE TABLE IF NOT EXISTS kill_switches (
  switch_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  activated_by TEXT NOT NULL,
  activated_at INTEGER NOT NULL,
  cleared_at INTEGER,
  UNIQUE(scope, target_id)
);
CREATE INDEX IF NOT EXISTS idx_kill_switches_active ON kill_switches(active, scope);

CREATE TABLE IF NOT EXISTS compensation_actions (
  comp_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  mutation_id TEXT NOT NULL,
  compensate_op TEXT,
  target TEXT NOT NULL,
  irreversible INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  verify_result_json TEXT,
  compensation_mutation_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(run_id) REFERENCES workflow_runs(run_id),
  FOREIGN KEY(mutation_id) REFERENCES tool_mutations(mutation_id)
);
CREATE INDEX IF NOT EXISTS idx_compensation_actions_run ON compensation_actions(run_id);

CREATE TABLE IF NOT EXISTS durable_metrics (
  metric_key TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
`

export class DurableControlStore {
  readonly db: Database.Database
  readonly dbPath: string
  readonly clock: () => number
  readonly idFactory: (prefix: string) => string

  constructor(options: DurableControlStoreOptions) {
    this.dbPath = options.dbPath
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)

    if (options.dbPath !== ':memory:') {
      mkdirSync(dirname(options.dbPath), { recursive: true })
    }

    this.db = new Database(options.dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('synchronous = FULL')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma(`busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))}`)
    this.migrate()
  }

  private migrate(): void {
    const currentVersion = this.db.pragma('user_version', { simple: true }) as number
    if (currentVersion === DURABLE_SCHEMA_VERSION) {
      this.ensureMetricRows()
      return
    }
    if (currentVersion > DURABLE_SCHEMA_VERSION) {
      throw new DurableExecutionError(
        'SCHEMA_VERSION_MISMATCH',
        `Durable store schema user_version=${currentVersion} is newer than supported v${DURABLE_SCHEMA_VERSION}`,
        { currentVersion, supportedVersion: DURABLE_SCHEMA_VERSION }
      )
    }

    const applyV1 = this.db.transaction(() => {
      this.db.exec(SCHEMA_V1_SQL)
      this.ensureMetricRows()
      this.db.pragma(`user_version = ${DURABLE_SCHEMA_VERSION}`)
    })
    applyV1()
  }

  private ensureMetricRows(): void {
    const now = this.clock()
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO durable_metrics (metric_key, value, updated_at) VALUES (?, 0, ?)`
    )
    for (const key of INITIAL_METRICS) {
      stmt.run(key, now)
    }
  }

  now(): number {
    return this.clock()
  }

  newId(prefix: string): string {
    return this.idFactory(prefix)
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)()
  }

  close(): void {
    this.db.close()
  }

  incrementMetric(key: DurableMetricKey, delta = 1): number {
    const now = this.clock()
    this.db
      .prepare(
        `INSERT INTO durable_metrics (metric_key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(metric_key) DO UPDATE SET value = value + excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, delta, now)
    return this.getMetric(key)
  }

  setMetricMax(key: DurableMetricKey, candidate: number): number {
    const now = this.clock()
    this.db
      .prepare(
        `INSERT INTO durable_metrics (metric_key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(metric_key) DO UPDATE SET value = CASE WHEN excluded.value > value THEN excluded.value ELSE value END, updated_at = excluded.updated_at`
      )
      .run(key, candidate, now)
    return this.getMetric(key)
  }

  getMetric(key: DurableMetricKey): number {
    const row = this.db
      .prepare(`SELECT value FROM durable_metrics WHERE metric_key = ?`)
      .get(key) as { value: number } | undefined
    return row?.value ?? 0
  }

  // -------------------------------------------------------------------------
  // Workflow Runs, Journal, Checkpoints, Outbox
  // -------------------------------------------------------------------------

  createRun(input: CreateRunInput): WorkflowRunRecord {
    return this.transaction(() => {
      const now = this.clock()
      const runId = input.runId ?? this.newId('run')
      const state: DurableRunState = input.initialState ?? 'SCHEDULED'
      const deadlineAt = input.deadlineAt ?? input.budget?.deadlineAt ?? null
      const configRevision = input.configRevision ?? 'rev-0'
      const metadata = input.metadata ?? {}

      this.db
        .prepare(
          `INSERT INTO workflow_runs (
            run_id, tenant_id, workflow_name, workflow_version, state,
            checkpoint_id, checkpoint_seq, fence_tok, lease_owner, lease_expires_at,
            config_revision, deadline_at, step_count, last_error, metadata_json,
            created_at, updated_at, parked_at
          ) VALUES (?, ?, ?, ?, ?, NULL, 0, 0, NULL, NULL, ?, ?, 0, NULL, ?, ?, ?, NULL)`
        )
        .run(
          runId,
          input.tenantId,
          input.workflowName,
          input.workflowVersion,
          state,
          configRevision,
          deadlineAt,
          JSON.stringify(metadata),
          now,
          now
        )

      if (input.budget) {
        this.db
          .prepare(
            `INSERT INTO run_budgets (
              run_id, tenant_id, deadline_at, max_steps, steps_used,
              max_repeated_actions, max_tokens, tokens_used, max_cost_usd,
              cost_used_usd, max_retries, retries_used, loop_window_json,
              breached_axis, updated_at
            ) VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, 0, ?, 0, '[]', NULL, ?)`
          )
          .run(
            runId,
            input.tenantId,
            deadlineAt,
            input.budget.maxSteps ?? null,
            input.budget.maxRepeatedActions ?? null,
            input.budget.maxTokens ?? null,
            input.budget.maxCostUsd ?? null,
            input.budget.maxRetries ?? null,
            now
          )
      }

      this.appendJournalInternal({
        runId,
        tenantId: input.tenantId,
        eventType: 'run_created',
        fromState: null,
        toState: state,
        stepId: null,
        workflowVersion: input.workflowVersion,
        fenceTok: null,
        summary: `Created run ${runId} (${input.workflowName}@${input.workflowVersion}) in ${state}`,
        payload: { configRevision, deadlineAt },
        createdAt: now
      })

      return this.requireRun(runId)
    })
  }

  getRun(runId: string): WorkflowRunRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM workflow_runs WHERE run_id = ?`)
      .get(runId) as RawRunRow | undefined
    return row ? mapRun(row) : null
  }

  requireRun(runId: string): WorkflowRunRecord {
    const run = this.getRun(runId)
    if (!run) {
      throw new DurableExecutionError('RUN_NOT_FOUND', `Workflow run "${runId}" not found`, {
        runId
      })
    }
    return run
  }

  listRuns(filter?: { tenantId?: string; state?: DurableRunState }): WorkflowRunRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter?.tenantId) {
      clauses.push('tenant_id = ?')
      params.push(filter.tenantId)
    }
    if (filter?.state) {
      clauses.push('state = ?')
      params.push(filter.state)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM workflow_runs ${where} ORDER BY created_at ASC`)
      .all(...params) as RawRunRow[]
    return rows.map(mapRun)
  }

  updateConfigRevision(runId: string, configRevision: string): WorkflowRunRecord {
    return this.transaction(() => {
      const run = this.requireRun(runId)
      const now = this.clock()
      this.db
        .prepare(`UPDATE workflow_runs SET config_revision = ?, updated_at = ? WHERE run_id = ?`)
        .run(configRevision, now, runId)
      this.appendJournalInternal({
        runId,
        tenantId: run.tenantId,
        eventType: 'config_revision_updated',
        fromState: run.state,
        toState: run.state,
        stepId: null,
        workflowVersion: run.workflowVersion,
        fenceTok: run.fenceTok > 0 ? run.fenceTok : null,
        summary: `Config revision changed ${run.configRevision} -> ${configRevision}`,
        payload: { previousRevision: run.configRevision, configRevision },
        createdAt: now
      })
      return this.requireRun(runId)
    })
  }

  // -------------------------------------------------------------------------
  // Worker Leases & Wall 1 Fencing Tokens
  // -------------------------------------------------------------------------

  acquireLease(runId: string, workerId: string, leaseDurationMs: number): LeaseGrant {
    return this.transaction(() => {
      const run = this.requireRun(runId)
      const now = this.clock()
      const activeByOther =
        run.leaseOwner !== null &&
        run.leaseOwner !== workerId &&
        run.leaseExpiresAt !== null &&
        run.leaseExpiresAt > now

      if (activeByOther) {
        throw new DurableExecutionError(
          'LEASE_HELD',
          `Run "${runId}" lease is held by "${run.leaseOwner}" until ${run.leaseExpiresAt}`,
          { runId, leaseOwner: run.leaseOwner, leaseExpiresAt: run.leaseExpiresAt }
        )
      }

      const nextFenceTok = run.fenceTok + 1
      const leaseExpiresAt = now + Math.max(1, Math.floor(leaseDurationMs))

      this.db
        .prepare(
          `UPDATE workflow_runs
           SET fence_tok = ?, lease_owner = ?, lease_expires_at = ?, updated_at = ?
           WHERE run_id = ?`
        )
        .run(nextFenceTok, workerId, leaseExpiresAt, now, runId)

      this.appendJournalInternal({
        runId,
        tenantId: run.tenantId,
        eventType: 'lease_acquired',
        fromState: run.state,
        toState: run.state,
        stepId: null,
        workflowVersion: run.workflowVersion,
        fenceTok: nextFenceTok,
        summary: `Worker ${workerId} acquired lease fence_tok=${nextFenceTok}`,
        payload: { workerId, fenceTok: nextFenceTok, leaseExpiresAt },
        createdAt: now
      })

      return { runId, workerId, fenceTok: nextFenceTok, leaseExpiresAt }
    })
  }

  releaseLease(runId: string, fenceTok: number): void {
    this.withFenceMetric(() => {
      const run = this.verifyFence(runId, fenceTok)
      const now = this.clock()
      this.db
        .prepare(
          `UPDATE workflow_runs
           SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
           WHERE run_id = ? AND fence_tok = ?`
        )
        .run(now, runId, fenceTok)
      this.appendJournalInternal({
        runId,
        tenantId: run.tenantId,
        eventType: 'lease_released',
        fromState: run.state,
        toState: run.state,
        stepId: null,
        workflowVersion: run.workflowVersion,
        fenceTok,
        summary: `Lease released for fence_tok=${fenceTok}`,
        payload: { fenceTok },
        createdAt: now
      })
    })
  }

  private verifyFence(runId: string, fenceTok: number | undefined): WorkflowRunRecord {
    const run = this.requireRun(runId)
    const now = this.clock()
    const expired = run.leaseExpiresAt !== null && run.leaseExpiresAt <= now
    if (fenceTok === undefined || fenceTok <= 0 || run.fenceTok !== fenceTok || expired) {
      throw new DurableExecutionError(
        'STALE_FENCE',
        `Wall 1 rejected stale write for run "${runId}": got fence_tok=${String(fenceTok)}, current=${run.fenceTok}${expired ? ' (lease expired)' : ''}`,
        { runId, providedFenceTok: fenceTok, currentFenceTok: run.fenceTok, expired }
      )
    }
    return run
  }

  /**
   * Executes a SQLite transaction and records `stale_fence_rejects` OUTSIDE
   * the transaction rollback so Wall 1 telemetry is never lost when a stale
   * write aborts.
   */
  private withFenceMetric<T>(fn: () => T): T {
    try {
      return this.transaction(fn)
    } catch (err: unknown) {
      if (err instanceof DurableExecutionError && err.code === 'STALE_FENCE') {
        this.incrementMetric('stale_fence_rejects', 1)
      }
      throw err
    }
  }

  /**
   * Wall 1: Rejects any write whose `fence_tok` does not match the run's
   * latest monotonic lease token (or whose lease has already expired).
   * Increments `stale_fence_rejects` before throwing `STALE_FENCE`.
   */
  assertFence(runId: string, fenceTok: number | undefined): WorkflowRunRecord {
    try {
      return this.verifyFence(runId, fenceTok)
    } catch (err: unknown) {
      if (err instanceof DurableExecutionError && err.code === 'STALE_FENCE') {
        this.incrementMetric('stale_fence_rejects', 1)
      }
      throw err
    }
  }

  /**
   * Variant of `assertFence` for use inside an already-open SQLite transaction
   * whose caller is responsible for recording `stale_fence_rejects` on abort.
   */
  assertFenceInTransaction(runId: string, fenceTok: number | undefined): WorkflowRunRecord {
    return this.verifyFence(runId, fenceTok)
  }

  // -------------------------------------------------------------------------
  // Atomic State Transition + Journal + Checkpoint + Timers + Outbox
  // -------------------------------------------------------------------------

  transitionRun(input: TransitionRunInput): {
    run: WorkflowRunRecord
    checkpoint: WorkflowCheckpointRecord | null
    timerIds: string[]
    outboxEventIds: string[]
  } {
    return this.withFenceMetric(() => {
      const current = this.requireRun(input.runId)

      if (!input.systemOverride) {
        if (input.fenceTok !== undefined || current.fenceTok > 0) {
          this.verifyFence(input.runId, input.fenceTok)
        }
      }

      if (input.workflowVersion !== undefined) {
        assertPinnedWorkflowVersion(current.workflowVersion, input.workflowVersion, current.runId)
      }

      assertLegalTransition(current.state, input.toState)

      const now = this.clock()
      let checkpoint: WorkflowCheckpointRecord | null = null
      let checkpointId = current.checkpointId
      let checkpointSeq = current.checkpointSeq

      if (input.checkpoint) {
        checkpointSeq += 1
        checkpointId = input.checkpoint.checkpointId ?? this.newId('ckpt')
        const stateJson = canonicalJson(input.checkpoint.data)
        const stateHash = sha256Hex(stateJson)
        this.db
          .prepare(
            `INSERT INTO workflow_checkpoints (
              checkpoint_id, run_id, tenant_id, seq, workflow_version,
              state, state_json, state_hash, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            checkpointId,
            current.runId,
            current.tenantId,
            checkpointSeq,
            current.workflowVersion,
            input.toState,
            stateJson,
            stateHash,
            now
          )
        checkpoint = {
          checkpointId,
          runId: current.runId,
          tenantId: current.tenantId,
          seq: checkpointSeq,
          workflowVersion: current.workflowVersion,
          state: input.toState,
          data: JSON.parse(stateJson) as Record<string, unknown>,
          stateHash,
          createdAt: now
        }
      }

      const parkedAt = isParkedState(input.toState) ? now : null
      const lastError = input.lastError !== undefined ? input.lastError : current.lastError

      this.db
        .prepare(
          `UPDATE workflow_runs
           SET state = ?, checkpoint_id = ?, checkpoint_seq = ?,
               last_error = ?, updated_at = ?, parked_at = ?
           WHERE run_id = ?`
        )
        .run(input.toState, checkpointId, checkpointSeq, lastError, now, parkedAt, current.runId)

      this.appendJournalInternal({
        runId: current.runId,
        tenantId: current.tenantId,
        eventType: input.eventType,
        fromState: current.state,
        toState: input.toState,
        stepId: input.stepId ?? null,
        workflowVersion: current.workflowVersion,
        fenceTok: input.fenceTok ?? (current.fenceTok > 0 ? current.fenceTok : null),
        summary: input.summary,
        payload: input.payload ?? {},
        createdAt: now
      })

      const timerIds: string[] = []
      if (input.timers) {
        const insertTimer = this.db.prepare(
          `INSERT INTO durable_timers (
            timer_id, run_id, tenant_id, kind, wake_at, status,
            payload_ref, schedule_id, fired_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, ?, ?)`
        )
        for (const t of input.timers) {
          const timerId = t.timerId ?? this.newId('tmr')
          insertTimer.run(
            timerId,
            current.runId,
            current.tenantId,
            t.kind,
            t.wakeAt,
            t.payloadRef ?? null,
            t.scheduleId ?? null,
            now,
            now
          )
          timerIds.push(timerId)
        }
      }

      const outboxEventIds: string[] = []
      if (input.outbox) {
        const insertOutbox = this.db.prepare(
          `INSERT INTO outbox_events (
            event_id, run_id, tenant_id, topic, payload_json,
            status, attempts, created_at, dispatched_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, NULL)`
        )
        for (const evt of input.outbox) {
          const eventId = evt.eventId ?? this.newId('obx')
          insertOutbox.run(
            eventId,
            current.runId,
            current.tenantId,
            evt.topic,
            JSON.stringify(evt.payload),
            now
          )
          outboxEventIds.push(eventId)
        }
      }

      return {
        run: this.requireRun(current.runId),
        checkpoint,
        timerIds,
        outboxEventIds
      }
    })
  }

  saveCheckpoint(input: SaveCheckpointInput): WorkflowCheckpointRecord {
    return this.withFenceMetric(() => {
      const current = this.requireRun(input.runId)
      if (!input.systemOverride && (input.fenceTok !== undefined || current.fenceTok > 0)) {
        this.verifyFence(input.runId, input.fenceTok)
      }
      if (input.workflowVersion !== undefined) {
        assertPinnedWorkflowVersion(current.workflowVersion, input.workflowVersion, current.runId)
      }

      const now = this.clock()
      const nextSeq = current.checkpointSeq + 1
      const checkpointId = input.checkpointId ?? this.newId('ckpt')
      const stateJson = canonicalJson(input.data)
      const stateHash = sha256Hex(stateJson)

      this.db
        .prepare(
          `INSERT INTO workflow_checkpoints (
            checkpoint_id, run_id, tenant_id, seq, workflow_version,
            state, state_json, state_hash, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          checkpointId,
          current.runId,
          current.tenantId,
          nextSeq,
          current.workflowVersion,
          current.state,
          stateJson,
          stateHash,
          now
        )

      this.db
        .prepare(
          `UPDATE workflow_runs
           SET checkpoint_id = ?, checkpoint_seq = ?, updated_at = ?
           WHERE run_id = ?`
        )
        .run(checkpointId, nextSeq, now, current.runId)

      this.appendJournalInternal({
        runId: current.runId,
        tenantId: current.tenantId,
        eventType: 'checkpoint_saved',
        fromState: current.state,
        toState: current.state,
        stepId: null,
        workflowVersion: current.workflowVersion,
        fenceTok: input.fenceTok ?? (current.fenceTok > 0 ? current.fenceTok : null),
        summary: input.summary ?? `Saved checkpoint ${checkpointId} (seq=${nextSeq})`,
        payload: { checkpointId, seq: nextSeq, stateHash },
        createdAt: now
      })

      return {
        checkpointId,
        runId: current.runId,
        tenantId: current.tenantId,
        seq: nextSeq,
        workflowVersion: current.workflowVersion,
        state: current.state,
        data: JSON.parse(stateJson) as Record<string, unknown>,
        stateHash,
        createdAt: now
      }
    })
  }

  getCheckpoint(checkpointId: string): WorkflowCheckpointRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM workflow_checkpoints WHERE checkpoint_id = ?`)
      .get(checkpointId) as RawCheckpointRow | undefined
    return row ? mapCheckpoint(row) : null
  }

  getLatestCheckpoint(runId: string): WorkflowCheckpointRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM workflow_checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1`
      )
      .get(runId) as RawCheckpointRow | undefined
    return row ? mapCheckpoint(row) : null
  }

  appendJournal(entry: {
    runId: string
    eventType: string
    summary: string
    stepId?: string | null
    fenceTok?: number | null
    payload?: Record<string, unknown>
    fromState?: DurableRunState | null
    toState?: DurableRunState | null
  }): WorkflowJournalRecord {
    const run = this.requireRun(entry.runId)
    return this.appendJournalInternal({
      runId: run.runId,
      tenantId: run.tenantId,
      eventType: entry.eventType,
      fromState: entry.fromState ?? run.state,
      toState: entry.toState ?? run.state,
      stepId: entry.stepId ?? null,
      workflowVersion: run.workflowVersion,
      fenceTok: entry.fenceTok ?? (run.fenceTok > 0 ? run.fenceTok : null),
      summary: entry.summary,
      payload: entry.payload ?? {},
      createdAt: this.clock()
    })
  }

  private appendJournalInternal(entry: {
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
  }): WorkflowJournalRecord {
    const info = this.db
      .prepare(
        `INSERT INTO workflow_journal (
          run_id, tenant_id, event_type, from_state, to_state, step_id,
          workflow_version, fence_tok, summary, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.runId,
        entry.tenantId,
        entry.eventType,
        entry.fromState,
        entry.toState,
        entry.stepId,
        entry.workflowVersion,
        entry.fenceTok,
        entry.summary,
        JSON.stringify(entry.payload),
        entry.createdAt
      )
    return {
      journalSeq: Number(info.lastInsertRowid),
      runId: entry.runId,
      tenantId: entry.tenantId,
      eventType: entry.eventType,
      fromState: entry.fromState,
      toState: entry.toState,
      stepId: entry.stepId,
      workflowVersion: entry.workflowVersion,
      fenceTok: entry.fenceTok,
      summary: entry.summary,
      payload: entry.payload,
      createdAt: entry.createdAt
    }
  }

  getJournal(runId: string, limit?: number): WorkflowJournalRecord[] {
    if (limit !== undefined) {
      const rows = this.db
        .prepare(
          `SELECT * FROM workflow_journal WHERE run_id = ? ORDER BY journal_seq DESC LIMIT ?`
        )
        .all(runId, Math.max(0, Math.floor(limit))) as RawJournalRow[]
      return rows.reverse().map(mapJournal)
    }
    const rows = this.db
      .prepare(`SELECT * FROM workflow_journal WHERE run_id = ? ORDER BY journal_seq ASC`)
      .all(runId) as RawJournalRow[]
    return rows.map(mapJournal)
  }

  getJournalCount(runId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM workflow_journal WHERE run_id = ?`)
      .get(runId) as { count: number }
    return row.count
  }

  listOutboxEvents(runId?: string): OutboxEventRecord[] {
    const rows = runId
      ? (this.db
          .prepare(`SELECT * FROM outbox_events WHERE run_id = ? ORDER BY created_at ASC`)
          .all(runId) as RawOutboxRow[])
      : (this.db
          .prepare(`SELECT * FROM outbox_events ORDER BY created_at ASC`)
          .all() as RawOutboxRow[])
    return rows.map(mapOutbox)
  }

  markOutboxDispatched(eventId: string): boolean {
    const info = this.db
      .prepare(
        `UPDATE outbox_events
         SET status = 'dispatched', attempts = attempts + 1, dispatched_at = ?
         WHERE event_id = ? AND status = 'pending'`
      )
      .run(this.clock(), eventId)
    return info.changes === 1
  }

  // -------------------------------------------------------------------------
  // Durable LLM Invocation Ledger
  // PENDING -> IN_FLIGHT -> SUCCEEDED | FAILED_FINAL | UNKNOWN
  // -------------------------------------------------------------------------

  getLlmInvocation(invocationId: string): LlmInvocationRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM llm_invocations WHERE invocation_id = ?`)
      .get(invocationId) as RawLlmRow | undefined
    return row ? mapLlm(row) : null
  }

  getLlmInvocationByKey(idempotencyKey: string): LlmInvocationRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM llm_invocations WHERE idempotency_key = ?`)
      .get(idempotencyKey) as RawLlmRow | undefined
    return row ? mapLlm(row) : null
  }

  listLlmInvocations(filter?: {
    runId?: string
    status?: LlmInvocationStatus
  }): LlmInvocationRecord[] {
    const clauses: string[] = []
    const params: unknown[] = []
    if (filter?.runId) {
      clauses.push('run_id = ?')
      params.push(filter.runId)
    }
    if (filter?.status) {
      clauses.push('status = ?')
      params.push(filter.status)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM llm_invocations ${where} ORDER BY created_at ASC`)
      .all(...params) as RawLlmRow[]
    return rows.map(mapLlm)
  }

  beginLlmInvocation(input: {
    runId: string
    tenantId: string
    stepId: string
    model: string
    requestHash: string
    idempotencyKey: string
    fenceTok: number
  }): LlmInvocationRecord {
    return this.withFenceMetric(() => {
      const run = this.verifyFence(input.runId, input.fenceTok)
      const now = this.clock()
      const invocationId = this.newId('llm')
      this.db
        .prepare(
          `INSERT INTO llm_invocations (
            invocation_id, run_id, tenant_id, step_id, idempotency_key,
            request_hash, model, status, response_json, error,
            prompt_tokens, completion_tokens, cost_usd, attempt_count,
            fence_tok, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, NULL, 0, 0, 0, 1, ?, ?, ?)`
        )
        .run(
          invocationId,
          run.runId,
          input.tenantId,
          input.stepId,
          input.idempotencyKey,
          input.requestHash,
          input.model,
          input.fenceTok,
          now,
          now
        )
      return this.getLlmInvocation(invocationId)!
    })
  }

  markLlmInFlight(invocationId: string, fenceTok: number): LlmInvocationRecord {
    return this.withFenceMetric(() => {
      const existing = this.getLlmInvocation(invocationId)
      if (!existing) {
        throw new DurableExecutionError(
          'LLM_RECONCILE_REQUIRED',
          `LLM invocation "${invocationId}" not found`
        )
      }
      this.verifyFence(existing.runId, fenceTok)
      const now = this.clock()
      const info = this.db
        .prepare(
          `UPDATE llm_invocations
           SET status = 'IN_FLIGHT', fence_tok = ?, updated_at = ?
           WHERE invocation_id = ? AND status = 'PENDING'`
        )
        .run(fenceTok, now, invocationId)
      if (info.changes !== 1) {
        throw new DurableExecutionError(
          'LLM_IN_FLIGHT',
          `Cannot mark LLM invocation "${invocationId}" IN_FLIGHT from status ${existing.status}`
        )
      }
      return this.getLlmInvocation(invocationId)!
    })
  }

  markLlmUnknown(invocationId: string, error: string): LlmInvocationRecord {
    return this.transaction(() => {
      const existing = this.getLlmInvocation(invocationId)
      if (!existing) {
        throw new DurableExecutionError(
          'LLM_RECONCILE_REQUIRED',
          `LLM invocation "${invocationId}" not found`
        )
      }
      const now = this.clock()
      this.db
        .prepare(
          `UPDATE llm_invocations
           SET status = 'UNKNOWN', error = ?, updated_at = ?
           WHERE invocation_id = ? AND status IN ('PENDING', 'IN_FLIGHT')`
        )
        .run(error, now, invocationId)
      this.appendJournal({
        runId: existing.runId,
        eventType: 'llm_invocation_unknown',
        stepId: existing.stepId,
        fenceTok: existing.fenceTok,
        summary: `LLM invocation ${invocationId} outcome UNKNOWN; reconciliation required before retry`,
        payload: { invocationId, error }
      })
      return this.getLlmInvocation(invocationId)!
    })
  }

  private commitLlmBudgetUsage(runId: string, tokens: number, costUsd: number): BudgetAxis | null {
    const budget = this.db
      .prepare(`SELECT * FROM run_budgets WHERE run_id = ?`)
      .get(runId) as
      | {
          max_tokens: number | null
          tokens_used: number
          max_cost_usd: number | null
          cost_used_usd: number
          breached_axis: BudgetAxis | null
        }
      | undefined
    if (!budget) return null

    const nextTokens = budget.tokens_used + tokens
    const nextCost = budget.cost_used_usd + costUsd
    let breached: BudgetAxis | null = budget.breached_axis
    if (!breached && budget.max_tokens !== null && nextTokens > budget.max_tokens) {
      breached = 'tokens'
    } else if (!breached && budget.max_cost_usd !== null && nextCost > budget.max_cost_usd) {
      breached = 'cost'
    }
    this.db
      .prepare(
        `UPDATE run_budgets
         SET tokens_used = ?, cost_used_usd = ?, breached_axis = ?, updated_at = ?
         WHERE run_id = ?`
      )
      .run(nextTokens, nextCost, breached, this.clock(), runId)

    if (breached && breached !== budget.breached_axis) {
      this.incrementMetric('budget_hits', 1)
    }
    return breached
  }

  completeLlmInvocation(input: {
    invocationId: string
    response: unknown
    promptTokens?: number
    completionTokens?: number
    costUsd?: number
    fenceTok?: number
    reconciled?: boolean
  }): LlmInvocationRecord {
    return this.withFenceMetric(() => {
      const existing = this.getLlmInvocation(input.invocationId)
      if (!existing) {
        throw new DurableExecutionError(
          'LLM_RECONCILE_REQUIRED',
          `LLM invocation "${input.invocationId}" not found`
        )
      }
      if (input.fenceTok !== undefined) {
        this.verifyFence(existing.runId, input.fenceTok)
      }
      const promptTokens = Math.max(0, Math.floor(input.promptTokens ?? 0))
      const completionTokens = Math.max(0, Math.floor(input.completionTokens ?? 0))
      const costUsd = Math.max(0, input.costUsd ?? 0)
      const now = this.clock()
      const allowedFrom = input.reconciled ? ['UNKNOWN', 'IN_FLIGHT'] : ['IN_FLIGHT']
      const placeholders = allowedFrom.map(() => '?').join(',')

      const info = this.db
        .prepare(
          `UPDATE llm_invocations
           SET status = 'SUCCEEDED', response_json = ?, error = NULL,
               prompt_tokens = ?, completion_tokens = ?, cost_usd = ?,
               fence_tok = COALESCE(?, fence_tok), updated_at = ?
           WHERE invocation_id = ? AND status IN (${placeholders})`
        )
        .run(
          JSON.stringify(input.response ?? null),
          promptTokens,
          completionTokens,
          costUsd,
          input.fenceTok ?? null,
          now,
          input.invocationId,
          ...allowedFrom
        )
      if (info.changes !== 1) {
        throw new DurableExecutionError(
          'IDEMPOTENCY_CONFLICT',
          `Cannot complete LLM invocation "${input.invocationId}" from status ${existing.status}`
        )
      }

      this.commitLlmBudgetUsage(existing.runId, promptTokens + completionTokens, costUsd)

      this.appendJournal({
        runId: existing.runId,
        eventType: input.reconciled ? 'llm_invocation_reconciled' : 'llm_invocation_succeeded',
        stepId: existing.stepId,
        fenceTok: input.fenceTok ?? existing.fenceTok,
        summary: `LLM invocation ${input.invocationId} SUCCEEDED (${promptTokens + completionTokens} tokens)`,
        payload: {
          invocationId: input.invocationId,
          promptTokens,
          completionTokens,
          costUsd
        }
      })

      return this.getLlmInvocation(input.invocationId)!
    })
  }

  failLlmInvocation(
    invocationId: string,
    error: string,
    fenceTok?: number,
    reconciled?: boolean
  ): LlmInvocationRecord {
    return this.withFenceMetric(() => {
      const existing = this.getLlmInvocation(invocationId)
      if (!existing) {
        throw new DurableExecutionError(
          'LLM_RECONCILE_REQUIRED',
          `LLM invocation "${invocationId}" not found`
        )
      }
      if (fenceTok !== undefined) {
        this.verifyFence(existing.runId, fenceTok)
      }
      const allowedFrom = reconciled ? ['UNKNOWN', 'IN_FLIGHT'] : ['PENDING', 'IN_FLIGHT']
      const placeholders = allowedFrom.map(() => '?').join(',')
      const now = this.clock()

      const info = this.db
        .prepare(
          `UPDATE llm_invocations
           SET status = 'FAILED_FINAL', error = ?, updated_at = ?
           WHERE invocation_id = ? AND status IN (${placeholders})`
        )
        .run(error, now, invocationId, ...allowedFrom)
      if (info.changes !== 1) {
        throw new DurableExecutionError(
          'IDEMPOTENCY_CONFLICT',
          `Cannot fail LLM invocation "${invocationId}" from status ${existing.status}`
        )
      }

      this.appendJournal({
        runId: existing.runId,
        eventType: 'llm_invocation_failed_final',
        stepId: existing.stepId,
        fenceTok: fenceTok ?? existing.fenceTok,
        summary: `LLM invocation ${invocationId} FAILED_FINAL`,
        payload: { invocationId, error }
      })
      return this.getLlmInvocation(invocationId)!
    })
  }

  /**
   * Executes or replays an LLM call via the durable invocation ledger.
   * - `SUCCEEDED` replays free without touching the provider.
   * - `FAILED_FINAL` returns the committed failure without retrying.
   * - `UNKNOWN` refuses blind retry and requires `reconcile` first.
   * - `IN_FLIGHT` rejects concurrent duplicate dispatch.
   */
  async runLlmInvocation<T>(input: RunLlmInvocationInput<T>): Promise<RunLlmInvocationResult<T>> {
    this.assertFence(input.runId, input.fenceTok)

    const requestHash = sha256Hex(canonicalJson({ model: input.model, payload: input.requestPayload }))
    const idempotencyKey =
      input.idempotencyKey ?? computeIdempotencyKey(input.runId, 'llm', input.stepId, requestHash)

    const existing = this.getLlmInvocationByKey(idempotencyKey)
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new DurableExecutionError(
          'IDEMPOTENCY_CONFLICT',
          `LLM idempotency key "${idempotencyKey}" already bound to a different request hash`,
          { idempotencyKey, existingHash: existing.requestHash, requestHash }
        )
      }
      if (existing.status === 'SUCCEEDED') {
        return {
          replayed: true,
          reconciled: false,
          status: 'SUCCEEDED',
          response: existing.response as T,
          invocation: existing
        }
      }
      if (existing.status === 'FAILED_FINAL') {
        return {
          replayed: true,
          reconciled: false,
          status: 'FAILED_FINAL',
          error: existing.error,
          invocation: existing
        }
      }
      if (existing.status === 'IN_FLIGHT') {
        throw new DurableExecutionError(
          'LLM_IN_FLIGHT',
          `LLM invocation "${existing.invocationId}" is already IN_FLIGHT`,
          { invocationId: existing.invocationId, idempotencyKey }
        )
      }
      if (existing.status === 'UNKNOWN') {
        if (!input.reconcile) {
          throw new DurableExecutionError(
            'LLM_RECONCILE_REQUIRED',
            `LLM invocation "${existing.invocationId}" is UNKNOWN; reconcile before retry`,
            { invocationId: existing.invocationId, idempotencyKey }
          )
        }
        const reconciled = await input.reconcile(existing)
        if (reconciled.status === 'SUCCEEDED') {
          const updated = this.completeLlmInvocation({
            invocationId: existing.invocationId,
            response: reconciled.response,
            promptTokens: reconciled.promptTokens,
            completionTokens: reconciled.completionTokens,
            costUsd: reconciled.costUsd,
            fenceTok: input.fenceTok,
            reconciled: true
          })
          return {
            replayed: false,
            reconciled: true,
            status: 'SUCCEEDED',
            response: updated.response as T,
            invocation: updated
          }
        }
        if (reconciled.status === 'FAILED_FINAL') {
          const updated = this.failLlmInvocation(
            existing.invocationId,
            reconciled.error,
            input.fenceTok,
            true
          )
          return {
            replayed: false,
            reconciled: true,
            status: 'FAILED_FINAL',
            error: updated.error,
            invocation: updated
          }
        }
        throw new DurableExecutionError(
          'LLM_RECONCILE_REQUIRED',
          `LLM invocation "${existing.invocationId}" remains UNKNOWN after reconcile attempt: ${reconciled.error ?? 'inconclusive'}`,
          { invocationId: existing.invocationId, idempotencyKey }
        )
      }
    }

    const pending =
      existing && existing.status === 'PENDING'
        ? existing
        : this.beginLlmInvocation({
            runId: input.runId,
            tenantId: input.tenantId,
            stepId: input.stepId,
            model: input.model,
            requestHash,
            idempotencyKey,
            fenceTok: input.fenceTok
          })

    const inFlight = this.markLlmInFlight(pending.invocationId, input.fenceTok)

    try {
      const outcome = await input.invoke({
        invocationId: inFlight.invocationId,
        idempotencyKey
      })
      const committed = this.completeLlmInvocation({
        invocationId: inFlight.invocationId,
        response: outcome.response,
        promptTokens: outcome.promptTokens,
        completionTokens: outcome.completionTokens,
        costUsd: outcome.costUsd,
        fenceTok: input.fenceTok
      })
      return {
        replayed: false,
        reconciled: false,
        status: 'SUCCEEDED',
        response: committed.response as T,
        invocation: committed
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      if (input.isFinalError?.(err)) {
        const failed = this.failLlmInvocation(inFlight.invocationId, message, input.fenceTok)
        return {
          replayed: false,
          reconciled: false,
          status: 'FAILED_FINAL',
          error: failed.error,
          invocation: failed
        }
      }
      this.markLlmUnknown(inFlight.invocationId, message)
      throw err
    }
  }
}
