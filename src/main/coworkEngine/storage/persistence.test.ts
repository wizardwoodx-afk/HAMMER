import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SqliteDatabase } from '@co-think/storage'
import {
  createInMemoryPersistence,
  type ApprovalCardRecord,
  type EvalRunRecord,
  type LlmModelFilter,
  type LlmModelRecord,
  type ReasoningTraceRecord,
  type TerminalSessionRecord
} from './persistencePorts'
import { createSqlitePersistence, ensurePersistenceTables } from './sqlitePersistence'

const CREATED_AT = '2026-01-01T00:00:00.000Z'

function model(id: string, overrides: Partial<LlmModelRecord> = {}): LlmModelRecord {
  return {
    id,
    provider: 'openai',
    name: `model-${id}`,
    enabled: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides
  }
}

describe('in-memory persistence', () => {
  it('round-trips records with changes-based write results', async () => {
    const store = createInMemoryPersistence().llmModels
    const record = model('m1')

    expect(await store.insert(record)).toBe(1)
    expect(await store.get('m1')).toEqual(record)
    expect(await store.count()).toBe(1)
    expect(await store.list()).toEqual([record])

    await store.upsert(model('m1', { name: 'renamed' }))
    expect((await store.get('m1'))?.name).toBe('renamed')

    expect(await store.delete('m1')).toBe(1)
    expect(await store.get('m1')).toBeNull()
    expect(await store.delete('m1')).toBe(0)
    expect(await store.count()).toBe(0)
  })

  it('insert does not overwrite an existing id', async () => {
    const store = createInMemoryPersistence().llmModels
    expect(await store.insert(model('m1', { name: 'first' }))).toBe(1)
    expect(await store.insert(model('m1', { name: 'second' }))).toBe(0)
    expect((await store.get('m1'))?.name).toBe('first')
  })

  it('filters by whitelisted columns and applies the limit', async () => {
    const store = createInMemoryPersistence().llmModels
    await store.insert(model('m1', { provider: 'openai' }))
    await store.insert(model('m2', { provider: 'openai', enabled: false }))
    await store.insert(model('m3', { provider: 'azure', createdAt: '2026-01-02T00:00:00.000Z' }))

    expect((await store.list({ provider: 'openai' })).map((entry) => entry.id)).toEqual(['m1', 'm2'])
    expect(await store.count({ provider: 'openai' })).toBe(2)
    expect(await store.count({ enabled: false })).toBe(1)
    expect(await store.list({ provider: 'openai' }, 1)).toHaveLength(1)
    expect(await store.list(undefined, 0)).toEqual([])
  })

  it('rejects filter keys outside the store whitelist', async () => {
    const store = createInMemoryPersistence().llmModels
    await expect(
      store.list({ notAColumn: 'x' } as unknown as LlmModelFilter)
    ).rejects.toThrow(/Unsupported filter column "notAColumn"/)
    await expect(
      store.count({ 'id OR 1=1': 'x' } as unknown as LlmModelFilter)
    ).rejects.toThrow(/Unsupported filter column/)
  })

  it('copies records on write and on read', async () => {
    const store = createInMemoryPersistence().llmModels
    const record = model('m1')
    await store.insert(record)
    record.name = 'mutated after insert'

    expect((await store.get('m1'))?.name).toBe('model-m1')
    const read = await store.get('m1')
    if (!read) throw new Error('expected a stored record')
    read.name = 'mutated after read'
    expect((await store.get('m1'))?.name).toBe('model-m1')
  })

  it('returns empty results for missing ids and absent filters', async () => {
    const store = createInMemoryPersistence().llmModels
    expect(await store.get('missing')).toBeNull()
    expect(await store.delete('missing')).toBe(0)
    expect(await store.list({ provider: 'missing' })).toEqual([])
    expect(await store.count({ provider: 'missing' })).toBe(0)
  })

  it('exposes all five module stores', async () => {
    const persistence = createInMemoryPersistence()
    const session: TerminalSessionRecord = {
      id: 's1',
      workspaceRoot: '/co-work/task_1',
      status: 'open',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    }
    const trace: ReasoningTraceRecord = {
      id: 't1',
      runId: 'run_1',
      status: 'complete',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    }
    const evalRun: EvalRunRecord = {
      id: 'e1',
      suite: 'regression',
      status: 'passed',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    }
    const card: ApprovalCardRecord = {
      id: 'a1',
      runId: 'run_1',
      status: 'pending',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    }

    expect(await persistence.llmModels.insert(model('m1'))).toBe(1)
    expect(await persistence.terminalSessions.insert(session)).toBe(1)
    expect(await persistence.reasoningTraces.insert(trace)).toBe(1)
    expect(await persistence.evalRuns.insert(evalRun)).toBe(1)
    expect(await persistence.approvalCards.insert(card)).toBe(1)
    expect(await persistence.reasoningTraces.count({ runId: 'run_1' })).toBe(1)
    expect(await persistence.approvalCards.count({ status: 'pending' })).toBe(1)
  })
})

let openMemoryDb: (() => SqliteDatabase) | null = null
try {
  const storage = await import('@co-think/storage')
  const probe = storage.openDatabase({ path: ':memory:' })
  probe.close()
  openMemoryDb = () => storage.openDatabase({ path: ':memory:' })
} catch (error) {
  console.warn(
    `[persistence.test] real SQLite unavailable, SQLite cases will be skipped: ${
      error instanceof Error ? error.message : String(error)
    }`
  )
}

const describeSqlite = openMemoryDb ? describe : describe.skip

describeSqlite('SQLite persistence', () => {
  let db: SqliteDatabase

  beforeEach(() => {
    if (!openMemoryDb) throw new Error('SQLite binding unavailable')
    db = openMemoryDb()
    ensurePersistenceTables(db)
  })

  afterEach(() => {
    db.close()
  })

  it('creates its tables once and round-trips records through JSON blobs', async () => {
    const store = createSqlitePersistence(db).llmModels
    const record = model("o'brien", { provider: "O'Reilly", name: "model's name" })

    expect(await store.insert(record)).toBe(1)
    expect(await store.get("o'brien")).toEqual(record)
    expect(await store.list({ provider: "O'Reilly" })).toEqual([record])
    expect(await store.count({ provider: "O'Reilly" })).toBe(1)

    await store.upsert(model("o'brien", { name: 'updated' }))
    expect((await store.get("o'brien"))?.name).toBe('updated')

    expect(await store.delete("o'brien")).toBe(1)
    expect(await store.get("o'brien")).toBeNull()
    expect(await store.delete("o'brien")).toBe(0)
  })

  it('keeps ensurePersistenceTables idempotent without losing data', async () => {
    const store = createSqlitePersistence(db).llmModels
    await store.insert(model('m1'))
    ensurePersistenceTables(db)
    ensurePersistenceTables(db)
    expect(await store.count()).toBe(1)
    expect((await store.get('m1'))?.name).toBe('model-m1')
  })

  it('binds filter values and rejects unknown columns without touching the schema', async () => {
    const store = createSqlitePersistence(db).llmModels
    await store.insert(model('m1'))
    await store.insert(model('m2'))

    expect(await store.list({ provider: "x' OR '1'='1" })).toEqual([])
    expect(await store.count({ provider: "x' OR '1'='1" })).toBe(0)

    await expect(
      store.list({ 'provider; DROP TABLE cowork_llm_models': 'x' } as unknown as LlmModelFilter)
    ).rejects.toThrow(/Unsupported filter column/)
    await expect(
      store.count({ '1=1 --': 'x' } as unknown as LlmModelFilter)
    ).rejects.toThrow(/Unsupported filter column/)

    expect(await store.count()).toBe(2)
    expect((await store.get('m1'))?.name).toBe('model-m1')
  })

  it('persists every module store in its own table', async () => {
    const persistence = createSqlitePersistence(db)
    await persistence.llmModels.insert(model('m1'))
    await persistence.terminalSessions.insert({
      id: 's1',
      workspaceRoot: '/co-work/task_1',
      status: 'open',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    })
    await persistence.reasoningTraces.insert({
      id: 't1',
      runId: 'run_1',
      status: 'complete',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    })
    await persistence.evalRuns.insert({
      id: 'e1',
      suite: 'regression',
      status: 'passed',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    })
    await persistence.approvalCards.insert({
      id: 'a1',
      runId: 'run_1',
      status: 'pending',
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT
    })

    expect(await persistence.llmModels.count()).toBe(1)
    expect(await persistence.terminalSessions.count({ workspaceRoot: '/co-work/task_1' })).toBe(1)
    expect(await persistence.reasoningTraces.count({ runId: 'run_1' })).toBe(1)
    expect(await persistence.evalRuns.count({ suite: 'regression' })).toBe(1)
    expect(await persistence.approvalCards.count({ status: 'pending' })).toBe(1)
  })
})
