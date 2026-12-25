/**
 * SQLite binding for the generic record stores. Each record is written as JSON
 * in a `data` column; the whitelisted filter columns are mirrored into real
 * indexed columns so equality filters stay cheap. Every SQL identifier is taken
 * from a static store definition and every value is passed through a `?` bind,
 * so filter input cannot alter the query shape.
 */

import type { SqliteDatabase } from '@co-think/storage'
import {
  APPROVAL_CARDS_STORE,
  EVAL_RUNS_STORE,
  LLM_MODELS_STORE,
  REASONING_TRACES_STORE,
  TERMINAL_SESSIONS_STORE,
  assertAllowedFilterKeys,
  compareRecords,
  type ApprovalCardFilter,
  type ApprovalCardRecord,
  type EvalRunFilter,
  type EvalRunRecord,
  type JsonRecord,
  type JsonRecordStore,
  type LlmModelFilter,
  type LlmModelRecord,
  type PersistencePorts,
  type ReasoningTraceFilter,
  type ReasoningTraceRecord,
  type StoreDefinition,
  type TerminalSessionFilter,
  type TerminalSessionRecord
} from './persistencePorts'

interface TableLayout {
  readonly table: string
  readonly filterColumns: readonly {
    readonly name: string
    readonly affinity: 'TEXT' | 'INTEGER'
  }[]
}

const ALL_STORES: readonly TableLayout[] = [
  LLM_MODELS_STORE,
  TERMINAL_SESSIONS_STORE,
  REASONING_TRACES_STORE,
  EVAL_RUNS_STORE,
  APPROVAL_CARDS_STORE
]

function createTableSql(definition: TableLayout): string {
  const columns = definition.filterColumns
    .map((column) => `  ${column.name} ${column.affinity}`)
    .join(',\n')
  return `CREATE TABLE IF NOT EXISTS ${definition.table} (\n  id TEXT PRIMARY KEY,\n  data TEXT NOT NULL${columns ? `,\n${columns}` : ''}\n)`
}

function createIndexSql(definition: TableLayout, column: { readonly name: string }): string {
  return `CREATE INDEX IF NOT EXISTS idx_${definition.table}_${column.name} ON ${definition.table} (${column.name})`
}

/** Create the persistence tables and their filter indexes. Call from composition. */
export function ensurePersistenceTables(db: SqliteDatabase): void {
  db.transactionImmediate(() => {
    for (const definition of ALL_STORES) {
      db.exec(createTableSql(definition))
      for (const column of definition.filterColumns) {
        db.exec(createIndexSql(definition, column))
      }
    }
  })
}

function decodeRow<T>(row: unknown): T | null {
  if (row === null || row === undefined) return null
  const data = (row as { data?: unknown }).data
  return typeof data === 'string' ? (JSON.parse(data) as T) : null
}

function createSqliteStore<T extends JsonRecord, F extends Partial<T>>(
  db: SqliteDatabase,
  definition: StoreDefinition<T>
): JsonRecordStore<T, F> {
  const allowed = new Set<string>(definition.filterColumns.map((column) => column.name))
  const columnList = definition.filterColumns.map((column) => column.name).join(', ')
  const placeholders = definition.filterColumns.map(() => '?').join(', ')
  const assignments = definition.filterColumns
    .map((column) => `${column.name} = excluded.${column.name}`)
    .join(', ')
  const columnsSql = columnList ? `, ${columnList}` : ''
  const valuesSql = placeholders ? `, ${placeholders}` : ''
  const insertSql = `INSERT OR IGNORE INTO ${definition.table} (id, data${columnsSql}) VALUES (?, ?${valuesSql})`
  const upsertSql = `INSERT INTO ${definition.table} (id, data${columnsSql}) VALUES (?, ?${valuesSql}) ON CONFLICT(id) DO UPDATE SET data = excluded.data${assignments ? `, ${assignments}` : ''}`
  const deleteSql = `DELETE FROM ${definition.table} WHERE id = ?`
  const selectSql = `SELECT data FROM ${definition.table} WHERE id = ?`

  const encode = (record: T): unknown[] => [
    record.id,
    JSON.stringify(record),
    ...definition.filterColumns.map((column) => column.value(record))
  ]

  const where = (filter: F | undefined): { clause: string; params: unknown[] } => {
    assertAllowedFilterKeys(filter, allowed)
    if (filter === undefined) return { clause: '', params: [] }
    const conditions: string[] = []
    const params: unknown[] = []
    for (const column of definition.filterColumns) {
      if (column.name in (filter as object)) {
        conditions.push(`${column.name} = ?`)
        params.push(column.value(filter as unknown as T))
      }
    }
    return { clause: conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '', params }
  }

  return {
    async get(id) {
      return decodeRow<T>(db.prepare(selectSql).get(id))
    },
    async insert(record) {
      return db.transactionImmediate(() => Number(db.prepare(insertSql).run(...encode(record)).changes))
    },
    async upsert(record) {
      db.transactionImmediate(() => {
        db.prepare(upsertSql).run(...encode(record))
      })
    },
    async list(filter, limit) {
      const { clause, params } = where(filter)
      const rows = db.prepare(`SELECT data FROM ${definition.table}${clause}`).all(...params)
      const records = rows
        .map((row) => decodeRow<T>(row))
        .filter((record): record is T => record !== null)
        .sort(compareRecords)
      return limit === undefined ? records : records.slice(0, Math.max(0, Math.floor(limit)))
    },
    async delete(id) {
      return db.transactionImmediate(() => Number(db.prepare(deleteSql).run(id).changes))
    },
    async count(filter) {
      const { clause, params } = where(filter)
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${definition.table}${clause}`).get(...params)
      return row === null || row === undefined ? 0 : Number((row as { n: unknown }).n)
    }
  }
}

export function createSqlitePersistence(db: SqliteDatabase): PersistencePorts {
  return {
    llmModels: createSqliteStore<LlmModelRecord, LlmModelFilter>(db, LLM_MODELS_STORE),
    terminalSessions: createSqliteStore<TerminalSessionRecord, TerminalSessionFilter>(
      db,
      TERMINAL_SESSIONS_STORE
    ),
    reasoningTraces: createSqliteStore<ReasoningTraceRecord, ReasoningTraceFilter>(
      db,
      REASONING_TRACES_STORE
    ),
    evalRuns: createSqliteStore<EvalRunRecord, EvalRunFilter>(db, EVAL_RUNS_STORE),
    approvalCards: createSqliteStore<ApprovalCardRecord, ApprovalCardFilter>(
      db,
      APPROVAL_CARDS_STORE
    )
  }
}
