/**
 * Generic record stores for persisted Work module state.
 *
 * Each store holds plain records identified by a string id with ISO timestamp
 * strings. Filters are equality matches on a fixed set of column names declared
 * by the store, so callers cannot introduce column names of their own. Two
 * bindings implement these ports: an in-memory map for tests and a SQLite
 * adapter that keeps each record as a JSON blob beside indexed filter columns.
 */

export interface JsonRecord {
  readonly id: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** A filterable column: its name, its SQL affinity, and how to read it from a record. */
export interface FilterColumn<T extends JsonRecord> {
  readonly name: keyof T & string
  readonly affinity: 'TEXT' | 'INTEGER'
  readonly value: (record: T) => string | number | null
}

/** Static description of one store, shared by both bindings. */
export interface StoreDefinition<T extends JsonRecord> {
  readonly name: string
  readonly table: string
  readonly filterColumns: readonly FilterColumn<T>[]
}

/**
 * Uniform store contract. Write results are changes-based: `insert` and
 * `delete` return the number of affected rows (1 or 0) and never throw for a
 * conflict or a missing id. `get` returns null when the id is absent.
 */
export interface JsonRecordStore<T extends JsonRecord, F = Partial<T>> {
  get(id: string): Promise<T | null>
  insert(record: T): Promise<number>
  upsert(record: T): Promise<void>
  list(filter?: F, limit?: number): Promise<T[]>
  delete(id: string): Promise<number>
  count(filter?: F): Promise<number>
}

export type FilterFor<T, K extends keyof T> = Partial<Pick<T, K>>

// ---------------------------------------------------------------------------
// Wave-1 records and their filter whitelists
// ---------------------------------------------------------------------------

export interface LlmModelRecord extends JsonRecord {
  provider: string
  name: string
  enabled: boolean
}
export type LlmModelFilter = FilterFor<LlmModelRecord, 'provider' | 'name' | 'enabled'>

export interface TerminalSessionRecord extends JsonRecord {
  workspaceRoot: string
  status: string
}
export type TerminalSessionFilter = FilterFor<TerminalSessionRecord, 'workspaceRoot' | 'status'>

export interface ReasoningTraceRecord extends JsonRecord {
  runId: string
  status: string
}
export type ReasoningTraceFilter = FilterFor<ReasoningTraceRecord, 'runId' | 'status'>

export interface EvalRunRecord extends JsonRecord {
  suite: string
  status: string
}
export type EvalRunFilter = FilterFor<EvalRunRecord, 'suite' | 'status'>

export interface ApprovalCardRecord extends JsonRecord {
  runId: string
  status: string
}
export type ApprovalCardFilter = FilterFor<ApprovalCardRecord, 'runId' | 'status'>

export const LLM_MODELS_STORE: StoreDefinition<LlmModelRecord> = {
  name: 'llmModels',
  table: 'cowork_llm_models',
  filterColumns: [
    { name: 'provider', affinity: 'TEXT', value: (record) => record.provider },
    { name: 'name', affinity: 'TEXT', value: (record) => record.name },
    { name: 'enabled', affinity: 'INTEGER', value: (record) => (record.enabled ? 1 : 0) }
  ]
}

export const TERMINAL_SESSIONS_STORE: StoreDefinition<TerminalSessionRecord> = {
  name: 'terminalSessions',
  table: 'cowork_terminal_sessions',
  filterColumns: [
    { name: 'workspaceRoot', affinity: 'TEXT', value: (record) => record.workspaceRoot },
    { name: 'status', affinity: 'TEXT', value: (record) => record.status }
  ]
}

export const REASONING_TRACES_STORE: StoreDefinition<ReasoningTraceRecord> = {
  name: 'reasoningTraces',
  table: 'cowork_reasoning_traces',
  filterColumns: [
    { name: 'runId', affinity: 'TEXT', value: (record) => record.runId },
    { name: 'status', affinity: 'TEXT', value: (record) => record.status }
  ]
}

export const EVAL_RUNS_STORE: StoreDefinition<EvalRunRecord> = {
  name: 'evalRuns',
  table: 'cowork_eval_runs',
  filterColumns: [
    { name: 'suite', affinity: 'TEXT', value: (record) => record.suite },
    { name: 'status', affinity: 'TEXT', value: (record) => record.status }
  ]
}

export const APPROVAL_CARDS_STORE: StoreDefinition<ApprovalCardRecord> = {
  name: 'approvalCards',
  table: 'cowork_approval_cards',
  filterColumns: [
    { name: 'runId', affinity: 'TEXT', value: (record) => record.runId },
    { name: 'status', affinity: 'TEXT', value: (record) => record.status }
  ]
}

/** Aggregate of the module stores that need durable persistence first. */
export interface PersistencePorts {
  readonly llmModels: JsonRecordStore<LlmModelRecord, LlmModelFilter>
  readonly terminalSessions: JsonRecordStore<TerminalSessionRecord, TerminalSessionFilter>
  readonly reasoningTraces: JsonRecordStore<ReasoningTraceRecord, ReasoningTraceFilter>
  readonly evalRuns: JsonRecordStore<EvalRunRecord, EvalRunFilter>
  readonly approvalCards: JsonRecordStore<ApprovalCardRecord, ApprovalCardFilter>
}

/** Enforce the per-store column whitelist before any binding reads a filter. */
export function assertAllowedFilterKeys(
  filter: object | undefined | null,
  allowed: ReadonlySet<string>
): void {
  if (filter === undefined || filter === null) return
  for (const key of Object.keys(filter)) {
    if (!allowed.has(key)) {
      throw new TypeError(
        `Unsupported filter column "${key}". Allowed columns: ${[...allowed].join(', ')}`
      )
    }
  }
}

/** Deterministic order shared by both bindings: newest first, then by id. */
export function compareRecords<T extends JsonRecord>(left: T, right: T): number {
  const byTime = right.createdAt.localeCompare(left.createdAt)
  return byTime !== 0 ? byTime : left.id.localeCompare(right.id)
}

// ---------------------------------------------------------------------------
// In-memory binding
// ---------------------------------------------------------------------------

function cloneRecord<T>(record: T): T {
  return JSON.parse(JSON.stringify(record)) as T
}

function createInMemoryStore<T extends JsonRecord, F extends Partial<T>>(
  definition: StoreDefinition<T>
): JsonRecordStore<T, F> {
  const rows = new Map<string, T>()
  const allowed = new Set<string>(definition.filterColumns.map((column) => column.name))

  const selected = (filter: F | undefined): T[] => {
    assertAllowedFilterKeys(filter, allowed)
    const matches = (record: T): boolean => {
      if (filter === undefined) return true
      for (const column of definition.filterColumns) {
        if (column.name in (filter as object)) {
          const expected = (filter as Record<string, unknown>)[column.name]
          const actual = (record as Record<string, unknown>)[column.name]
          if (!Object.is(actual, expected)) return false
        }
      }
      return true
    }
    return [...rows.values()].filter(matches).sort(compareRecords)
  }

  return {
    async get(id) {
      const record = rows.get(id)
      return record === undefined ? null : cloneRecord(record)
    },
    async insert(record) {
      if (rows.has(record.id)) return 0
      rows.set(record.id, cloneRecord(record))
      return 1
    },
    async upsert(record) {
      rows.set(record.id, cloneRecord(record))
    },
    async list(filter, limit) {
      const records = selected(filter)
      return limit === undefined ? records : records.slice(0, Math.max(0, Math.floor(limit)))
    },
    async delete(id) {
      return rows.delete(id) ? 1 : 0
    },
    async count(filter) {
      return selected(filter).length
    }
  }
}

export function createInMemoryPersistence(): PersistencePorts {
  return {
    llmModels: createInMemoryStore<LlmModelRecord, LlmModelFilter>(LLM_MODELS_STORE),
    terminalSessions: createInMemoryStore<TerminalSessionRecord, TerminalSessionFilter>(
      TERMINAL_SESSIONS_STORE
    ),
    reasoningTraces: createInMemoryStore<ReasoningTraceRecord, ReasoningTraceFilter>(
      REASONING_TRACES_STORE
    ),
    evalRuns: createInMemoryStore<EvalRunRecord, EvalRunFilter>(EVAL_RUNS_STORE),
    approvalCards: createInMemoryStore<ApprovalCardRecord, ApprovalCardFilter>(APPROVAL_CARDS_STORE)
  }
}
