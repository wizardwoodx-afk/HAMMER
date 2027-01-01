/**
 * FileCoWorkStorage — durable StoragePorts for the Work engine.
 *
 * The engine can run on in-memory storage (tests) or on durable files.
 * SelfImpulse is a desktop product with no database server, so the desktop
 * binding is a small set of atomic JSON files plus one append-only NDJSON
 * ledger per run. Event ordering and hashes are preserved
 * exactly as the engine wrote them; reads after a restart therefore replay the
 * same trace the live UI saw.
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import type { BudgetEntryRecord } from './engine/shared/gateway'
import type { CheckpointRecord, RunStatus } from './engine/shared/run'
import type { PermissionChoice, PermissionQuestion } from './engine/shared/tool'
import type { EventSink, LedgerRecord } from './engine/events/ledger'
import type {
  ApprovalRecordData,
  ApprovalStore,
  ArtifactRecord,
  ArtifactStore,
  BudgetStore,
  CheckpointStore,
  EventStore,
  MemoryRecordData,
  MemoryStore,
  PolicyRecordData,
  PolicyStore,
  RedactionEntryData,
  RedactionVaultStore,
  RunRecord,
  RunStore,
  SessionRecordData,
  SessionStore,
  SkillRecordData,
  SkillStore,
  StoragePorts
} from './engine/storage/ports'
import { atomicWriteJson } from '../util'

/**
 * Raised when a durable Work file exists but cannot be trusted: it is
 * unreadable or corrupt. The file is left exactly as found - treating a
 * damaged store as empty and writing over it would erase run history and let
 * a resumed run re-execute steps the ledger already recorded.
 */
export class CoWorkStorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CoWorkStorageError'
  }
}

/** A corrupt/unreadable table file, named loudly with what to do about it. */
function unreadableTable(file: string, detail: unknown): CoWorkStorageError {
  const reason = detail instanceof Error ? detail.message : String(detail)
  return new CoWorkStorageError(
    `Work storage cannot be opened: ${file} is corrupt or unreadable (${reason}). ` +
      'It was left unchanged - nothing was deleted or overwritten.'
  )
}

class JsonTable<T> {
  private items: T[] | null = null
  private loading: Promise<T[]> | null = null
  private writing: Promise<void> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly keyOf: (item: T) => string
  ) {}

  private async load(): Promise<T[]> {
    if (this.items) return this.items
    if (this.loading) return this.loading
    const loading = (async () => {
      let raw: string
      try {
        raw = await fs.readFile(this.file, 'utf8')
      } catch (error) {
        /* A table that was never written is empty, not broken. */
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          this.items = []
          return this.items
        }
        throw unreadableTable(this.file, error)
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw) as unknown
      } catch (error) {
        throw unreadableTable(this.file, error)
      }
      if (!Array.isArray(parsed)) {
        throw unreadableTable(this.file, 'the stored value is not a list')
      }
      this.items = parsed as T[]
      return this.items
    })()
    this.loading = loading
    try {
      return await loading
    } finally {
      /* A failed load is retried (and re-reported) rather than cached as a
       * permanently rejected promise. */
      this.loading = null
    }
  }

  private save(): Promise<void> {
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        const items = this.items ?? []
        await atomicWriteJson(this.file, items)
      })
    return this.writing
  }

  async all(): Promise<T[]> {
    return [...(await this.load())]
  }

  async find(predicate: (item: T) => boolean): Promise<T | undefined> {
    return (await this.load()).find(predicate)
  }

  async filter(predicate: (item: T) => boolean): Promise<T[]> {
    return (await this.load()).filter(predicate)
  }

  async upsert(item: T): Promise<void> {
    const items = await this.load()
    const key = this.keyOf(item)
    const index = items.findIndex((entry) => this.keyOf(entry) === key)
    if (index >= 0) items[index] = item
    else items.push(item)
    await this.save()
  }

  async append(item: T): Promise<void> {
    const items = await this.load()
    items.push(item)
    await this.save()
  }

  async remove(predicate: (item: T) => boolean): Promise<boolean> {
    const items = await this.load()
    const next = items.filter((item) => !predicate(item))
    if (next.length === items.length) return false
    this.items = next
    await this.save()
    return true
  }
}

function sortNewest<T extends { createdAt: string }>(items: T[]): T[] {
  return [...items].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

class FileRunStore implements RunStore {
  constructor(private readonly table: JsonTable<RunRecord>) {}

  async upsert(record: RunRecord): Promise<void> {
    await this.table.upsert(record)
  }

  async get(runId: string): Promise<RunRecord | null> {
    return (await this.table.find((record) => record.runId === runId)) ?? null
  }

  async list(options?: {
    workspaceRoot?: string
    limit?: number
    statuses?: RunStatus[]
  }): Promise<RunRecord[]> {
    let records = await this.table.all()
    if (options?.workspaceRoot) {
      records = records.filter((record) => record.workspaceRoot === options.workspaceRoot)
    }
    if (options?.statuses?.length) {
      const allowed = new Set(options.statuses)
      records = records.filter((record) => allowed.has(record.status))
    }
    records.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    return options?.limit ? records.slice(0, options.limit) : records
  }

  async setStatus(
    runId: string,
    status: RunStatus,
    patch: Partial<Pick<RunRecord, 'endedAt' | 'answer' | 'failure' | 'costUsd'>>
  ): Promise<void> {
    const record = await this.table.find((entry) => entry.runId === runId)
    if (!record) return
    record.status = status
    record.updatedAt = new Date().toISOString()
    if (patch.endedAt !== undefined) record.endedAt = patch.endedAt
    if (patch.answer !== undefined) record.answer = patch.answer
    if (patch.failure !== undefined) record.failure = patch.failure
    if (patch.costUsd !== undefined) record.costUsd = patch.costUsd
    await this.table.upsert(record)
  }
}

class FileEventStore implements EventStore {
  private readonly cache = new Map<string, LedgerRecord[]>()
  private readonly loading = new Map<string, Promise<LedgerRecord[]>>()
  private readonly writing = new Map<string, Promise<void>>()
  private readonly directory: string

  constructor(private readonly root: string) {
    this.directory = join(root, 'events')
  }

  private fileFor(runId: string): string {
    return join(this.directory, `${safeSegment(runId)}.ndjson`)
  }

  private async load(runId: string): Promise<LedgerRecord[]> {
    const cached = this.cache.get(runId)
    if (cached) return cached
    const pending = this.loading.get(runId)
    if (pending) return pending
    const load = (async () => {
      const records: LedgerRecord[] = []
      const file = this.fileFor(runId)
      let text: string
      try {
        text = await fs.readFile(file, 'utf8')
      } catch (error) {
        /* A run without events yet is not an error; anything else is. */
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
          this.cache.set(runId, records)
          return records
        }
        throw unreadableTable(file, error)
      }
      const lines = text.split('\n')
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]!
        if (!line.trim()) continue
        let record: LedgerRecord
        try {
          record = JSON.parse(line) as LedgerRecord
        } catch (error) {
          throw unreadableTable(file, `line ${index + 1}: ${error instanceof Error ? error.message : error}`)
        }
        if (!record || typeof record !== 'object' || typeof record.seq !== 'number') {
          throw unreadableTable(file, `line ${index + 1}: not an event record`)
        }
        records.push(record)
      }
      records.sort((left, right) => left.seq - right.seq)
      this.cache.set(runId, records)
      return records
    })()
    this.loading.set(runId, load)
    try {
      return await load
    } finally {
      /* Success is cached; a failure is re-reported on the next read. */
      this.loading.delete(runId)
    }
  }

  sinkFor(runId: string): EventSink {
    return {
      write: async (record: LedgerRecord): Promise<void> => {
        const previous = this.writing.get(runId) ?? Promise.resolve()
        const next = previous
          .catch(() => undefined)
          .then(async () => {
            const records = await this.load(runId)
            if (records.some((entry) => entry.seq === record.seq && entry.id === record.id)) return
            await fs.mkdir(this.directory, { recursive: true })
            await fs.appendFile(this.fileFor(runId), `${JSON.stringify(record)}\n`, 'utf8')
            records.push(record)
            records.sort((left, right) => left.seq - right.seq)
          })
        this.writing.set(runId, next)
        return next
      },
      latestSeq: async (): Promise<number> => {
        const records = await this.load(runId)
        return records.reduce((max, record) => Math.max(max, record.seq), 0)
      },
      readRange: async (fromSeq: number, toSeq: number): Promise<LedgerRecord[]> => {
        const records = await this.load(runId)
        return records.filter((record) => record.seq >= fromSeq && record.seq <= toSeq)
      }
    }
  }

  async latestSeq(runId: string): Promise<number> {
    const records = await this.load(runId)
    return records.reduce((max, record) => Math.max(max, record.seq), 0)
  }

  async readRange(runId: string, fromSeq: number, toSeq: number): Promise<LedgerRecord[]> {
    const records = await this.load(runId)
    return records.filter((record) => record.seq >= fromSeq && record.seq <= toSeq)
  }

  async headHash(runId: string): Promise<string | null> {
    const records = await this.load(runId)
    return records.length ? records[records.length - 1]!.hash : null
  }
}

class FileMemoryStore implements MemoryStore {
  constructor(private readonly table: JsonTable<MemoryRecordData>) {}

  async record(data: MemoryRecordData): Promise<void> {
    await this.table.upsert(data)
  }

  async get(id: string): Promise<MemoryRecordData | null> {
    return (await this.table.find((record) => record.id === id)) ?? null
  }

  async listByScope(scope: MemoryRecordData['scope'], limit?: number): Promise<MemoryRecordData[]> {
    const records = (await this.table.filter((record) => record.scope === scope)).sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt)
    )
    return limit ? records.slice(0, limit) : records
  }

  async listWithEmbeddings(scope?: MemoryRecordData['scope']): Promise<MemoryRecordData[]> {
    return this.table.filter(
      (record) => record.embedding !== null && (scope === undefined || record.scope === scope)
    )
  }

  async remove(id: string): Promise<boolean> {
    return this.table.remove((record) => record.id === id)
  }
}

class FileSkillStore implements SkillStore {
  constructor(private readonly table: JsonTable<SkillRecordData>) {}

  async upsert(data: SkillRecordData): Promise<void> {
    await this.table.upsert(data)
  }

  async get(name: string): Promise<SkillRecordData | null> {
    return (await this.table.find((record) => record.name === name)) ?? null
  }

  async list(status?: SkillRecordData['status']): Promise<SkillRecordData[]> {
    const records = status
      ? await this.table.filter((record) => record.status === status)
      : await this.table.all()
    return sortNewest(records)
  }

  async setStatus(name: string, status: SkillRecordData['status']): Promise<void> {
    const record = await this.table.find((entry) => entry.name === name)
    if (!record) return
    record.status = status
    record.updatedAt = new Date().toISOString()
    await this.table.upsert(record)
  }
}

class FilePolicyStore implements PolicyStore {
  constructor(private readonly table: JsonTable<PolicyRecordData>) {}

  async upsert(data: PolicyRecordData): Promise<void> {
    await this.table.upsert(data)
  }

  async list(options?: {
    scope?: PolicyRecordData['scope']
    workspaceRoot?: string
    enabledOnly?: boolean
  }): Promise<PolicyRecordData[]> {
    let records = await this.table.all()
    if (options?.scope) records = records.filter((record) => record.scope === options.scope)
    if (options?.workspaceRoot) {
      records = records.filter(
        (record) => record.workspaceRoot === null || record.workspaceRoot === options.workspaceRoot
      )
    }
    if (options?.enabledOnly) records = records.filter((record) => record.enabled)
    return records
  }

  async remove(id: string): Promise<boolean> {
    return this.table.remove((record) => record.id === id)
  }
}

class FileCheckpointStore implements CheckpointStore {
  constructor(private readonly table: JsonTable<CheckpointRecord & { content: Record<string, string> }>) {}

  async create(data: CheckpointRecord & { content: Record<string, string> }): Promise<void> {
    await this.table.upsert(data)
  }

  async listByRun(runId: string): Promise<Array<CheckpointRecord & { content: Record<string, string> }>> {
    const records = await this.table.filter((record) => record.runId === runId)
    return records.sort((left, right) => left.at.localeCompare(right.at))
  }

  async get(id: string): Promise<(CheckpointRecord & { content: Record<string, string> }) | null> {
    return (await this.table.find((record) => record.id === id)) ?? null
  }
}

class FileApprovalStore implements ApprovalStore {
  constructor(private readonly table: JsonTable<ApprovalRecordData>) {}

  async create(question: PermissionQuestion & { argsJson: string }): Promise<void> {
    const existing = await this.table.find((record) => record.questionId === question.questionId)
    if (existing) return
    await this.table.upsert({
      questionId: question.questionId,
      runId: question.runId,
      tool: question.tool,
      argsJson: question.argsJson,
      riskLevel: question.riskLevel,
      consequence: question.consequence,
      options: [...question.options],
      status: 'pending',
      choice: null,
      createdAt: new Date().toISOString(),
      answeredAt: null
    })
  }

  async resolve(
    questionId: string,
    choice: PermissionChoice,
    at: string
  ): Promise<ApprovalRecordData | null> {
    const record = await this.table.find((entry) => entry.questionId === questionId)
    if (!record) return null
    record.status = 'answered'
    record.choice = choice
    record.answeredAt = at
    await this.table.upsert(record)
    return record
  }

  async get(questionId: string): Promise<ApprovalRecordData | null> {
    return (await this.table.find((record) => record.questionId === questionId)) ?? null
  }

  async listByRun(runId: string): Promise<ApprovalRecordData[]> {
    return this.table.filter((record) => record.runId === runId)
  }

  async pending(runId?: string): Promise<ApprovalRecordData[]> {
    return this.table.filter(
      (record) => record.status === 'pending' && (runId === undefined || record.runId === runId)
    )
  }
}

class FileBudgetStore implements BudgetStore {
  constructor(private readonly table: JsonTable<BudgetEntryRecord>) {}

  async append(entry: BudgetEntryRecord): Promise<void> {
    await this.table.append(entry)
  }

  async entriesByRun(runId: string): Promise<BudgetEntryRecord[]> {
    return this.table.filter((entry) => entry.runId === runId)
  }

  async totals(runId?: string): Promise<{
    costUsd: number
    inputTokens: number
    outputTokens: number
    cachedInputTokens: number
  }> {
    const entries =
      runId === undefined
        ? await this.table.all()
        : await this.table.filter((entry) => entry.runId === runId)
    return entries.reduce(
      (totals, entry) => ({
        costUsd: totals.costUsd + entry.costUsd,
        inputTokens: totals.inputTokens + entry.inputTokens,
        outputTokens: totals.outputTokens + entry.outputTokens,
        cachedInputTokens: totals.cachedInputTokens + entry.cachedInputTokens
      }),
      { costUsd: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
    )
  }
}

class FileRedactionVault implements RedactionVaultStore {
  constructor(private readonly table: JsonTable<RedactionEntryData>) {}

  async put(entry: RedactionEntryData): Promise<void> {
    await this.table.upsert(entry)
  }

  async reveal(placeholder: string): Promise<RedactionEntryData | null> {
    return (await this.table.find((record) => record.placeholder === placeholder)) ?? null
  }

  async listByRun(runId: string): Promise<RedactionEntryData[]> {
    return this.table.filter((record) => record.runId === runId)
  }
}

class FileSessionStore implements SessionStore {
  constructor(private readonly table: JsonTable<SessionRecordData>) {}

  async create(data: SessionRecordData): Promise<void> {
    await this.table.upsert(data)
  }

  async findByTokenHash(tokenHash: string): Promise<SessionRecordData | null> {
    return (await this.table.find((record) => record.tokenHash === tokenHash)) ?? null
  }

  async touch(id: string, at: string): Promise<void> {
    const record = await this.table.find((entry) => entry.id === id)
    if (!record) return
    record.lastSeenAt = at
    await this.table.upsert(record)
  }

  async expire(id: string): Promise<void> {
    await this.table.remove((record) => record.id === id)
  }
}

function safeSegment(value: string): string {
  const safe = value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
  return safe || createHash('sha256').update(value).digest('hex').slice(0, 24)
}

class FileArtifactStore implements ArtifactStore {
  private readonly table: JsonTable<ArtifactRecord>

  constructor(private readonly root: string) {
    this.table = new JsonTable<ArtifactRecord>(join(root, 'artifacts.json'), (record) => record.ref)
  }

  async write(runId: string, key: string, content: string): Promise<ArtifactRecord> {
    const digest = createHash('sha256').update(content, 'utf8').digest('hex')
    const rel = join('artifacts', safeSegment(runId), `${safeSegment(key)}-${digest.slice(0, 12)}.txt`)
    const absolute = join(this.root, rel)
    await fs.mkdir(dirname(absolute), { recursive: true })
    await fs.writeFile(absolute, content, 'utf8')
    const record: ArtifactRecord = {
      runId,
      key,
      ref: rel,
      bytes: Buffer.byteLength(content),
      digest,
      createdAt: new Date().toISOString()
    }
    await this.table.upsert(record)
    return record
  }

  async read(ref: string): Promise<{ content: string; record: ArtifactRecord } | null> {
    const absolute = resolve(this.root, ref)
    if (relative(this.root, absolute).startsWith('..')) return null
    const record = await this.table.find((entry) => entry.ref === ref)
    if (!record) return null
    try {
      return { content: await fs.readFile(absolute, 'utf8'), record }
    } catch {
      return null
    }
  }

  async listByRun(runId: string): Promise<ArtifactRecord[]> {
    return sortNewest(await this.table.filter((record) => record.runId === runId))
  }
}

export class FileCoWorkStorage implements StoragePorts {
  readonly root: string
  readonly runs: RunStore
  readonly events: EventStore
  readonly memory: MemoryStore
  readonly skills: SkillStore
  readonly policies: PolicyStore
  readonly checkpoints: CheckpointStore
  readonly approvals: ApprovalStore
  readonly budget: BudgetStore
  readonly redactionVault: RedactionVaultStore
  readonly sessions: SessionStore
  readonly artifacts: ArtifactStore

  constructor(root: string) {
    this.root = root
    this.runs = new FileRunStore(
      new JsonTable<RunRecord>(join(root, 'runs.json'), (record) => record.runId)
    )
    this.events = new FileEventStore(root)
    this.memory = new FileMemoryStore(
      new JsonTable<MemoryRecordData>(join(root, 'memory.json'), (record) => record.id)
    )
    this.skills = new FileSkillStore(
      new JsonTable<SkillRecordData>(join(root, 'skills.json'), (record) => record.name)
    )
    this.policies = new FilePolicyStore(
      new JsonTable<PolicyRecordData>(join(root, 'policies.json'), (record) => record.id)
    )
    this.checkpoints = new FileCheckpointStore(
      new JsonTable<CheckpointRecord & { content: Record<string, string> }>(
        join(root, 'checkpoints.json'),
        (record) => record.id
      )
    )
    this.approvals = new FileApprovalStore(
      new JsonTable<ApprovalRecordData>(join(root, 'approvals.json'), (record) => record.questionId)
    )
    this.budget = new FileBudgetStore(
      new JsonTable<BudgetEntryRecord>(
        join(root, 'budget.json'),
        (record) => `${record.runId}:${record.at}:${record.task}:${record.model}`
      )
    )
    this.redactionVault = new FileRedactionVault(
      new JsonTable<RedactionEntryData>(
        join(root, 'redactions.json'),
        (record) => record.placeholder
      )
    )
    this.sessions = new FileSessionStore(
      new JsonTable<SessionRecordData>(join(root, 'sessions.json'), (record) => record.id)
    )
    this.artifacts = new FileArtifactStore(root)
  }
}

export * as persistence from './storage/persistencePorts'
export * as sqlitePersistence from './storage/sqlitePersistence'

