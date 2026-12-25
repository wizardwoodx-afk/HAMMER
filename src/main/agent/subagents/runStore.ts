import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SubagentPermissionSnapshot, SubagentRun, SubagentTurn } from '@shared/types'
import { getPaths } from '../../paths'
import { atomicWriteJson, readJsonTolerant } from '../../util'
import { isSubagentRole } from './roles'

/**
 * Durable run records.
 *
 * The registry keeps the live rail in memory, but a run's instruction, role,
 * status, result and its own transcript outlive the process: they are written
 * under the app's durable directory and read back by id, so a run can be
 * resumed after the rail forgot it or the app restarted. The store is the
 * only place that touches the filesystem; the registry stays synchronous and
 * testable with an in-memory implementation.
 */

/** Folder under the durable root that holds one JSON file per run. */
export const SUBAGENT_RUNS_DIR = 'subagents'

export interface SubagentRunStore {
  save(run: SubagentRun): Promise<void>
  load(id: string): Promise<SubagentRun | undefined>
  list(taskId?: string): Promise<SubagentRun[]>
  remove(id: string): Promise<void>
  removeForTask(taskId: string): Promise<void>
}

const STATUSES: readonly SubagentRun['status'][] = [
  'running',
  'completed',
  'failed',
  'cancelled'
]

/** A JSON-safe deep copy, so a queued write cannot observe later mutations. */
export function snapshotRun(run: SubagentRun): SubagentRun {
  return JSON.parse(JSON.stringify(run)) as SubagentRun
}

/** Ids become file names, so anything outside the safe set is replaced. */
export function runFileName(id: string): string {
  return `${id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`
}

function parseTurn(value: unknown): SubagentTurn | undefined {
  if (!value || typeof value !== 'object') return undefined
  const turn = value as Record<string, unknown>
  if (turn.role !== 'user' && turn.role !== 'assistant') return undefined
  if (typeof turn.content !== 'string' || typeof turn.at !== 'string') return undefined
  return { role: turn.role, content: turn.content, at: turn.at }
}

function parsePermissions(value: unknown): SubagentPermissionSnapshot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const mode = record.permissionMode
  if (mode !== 'plan' && mode !== 'manual' && mode !== 'auto' && mode !== 'skip') return undefined
  const strings = (input: unknown): string[] =>
    Array.isArray(input) ? input.filter((item): item is string => typeof item === 'string') : []
  const grants = Array.isArray(record.inheritedGrants)
    ? record.inheritedGrants.flatMap((item) => {
        if (!item || typeof item !== 'object') return []
        const grant = item as Record<string, unknown>
        if (typeof grant.tool !== 'string') return []
        return [typeof grant.folder === 'string' ? { tool: grant.tool, folder: grant.folder } : { tool: grant.tool }]
      })
    : []
  return {
    permissionMode: mode,
    categories: strings(record.categories),
    grantedTools: strings(record.grantedTools),
    inheritedGrants: grants,
    folders: strings(record.folders),
    withheldCategories: strings(record.withheldCategories)
  }
}

/**
 * Validate a value read back from disk. A corrupt or half-written record is
 * treated as absent rather than trusted: the required identity fields must be
 * present, and optional fields are normalized or dropped.
 */
export function parseStoredRun(value: unknown): SubagentRun | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !record.id) return undefined
  if (typeof record.taskId !== 'string' || !record.taskId) return undefined
  if (!isSubagentRole(record.role)) return undefined
  if (typeof record.instruction !== 'string') return undefined
  if (!STATUSES.includes(record.status as SubagentRun['status'])) return undefined
  if (typeof record.startedAt !== 'string') return undefined

  const run: SubagentRun = {
    id: record.id,
    taskId: record.taskId,
    role: record.role,
    instruction: record.instruction,
    status: record.status as SubagentRun['status'],
    startedAt: record.startedAt
  }
  if (typeof record.endedAt === 'string') run.endedAt = record.endedAt
  if (typeof record.error === 'string') run.error = record.error
  if (record.result && typeof record.result === 'object') {
    const result = record.result as Record<string, unknown>
    if (typeof result.summary === 'string' && Array.isArray(result.findings)) {
      run.result = {
        summary: result.summary,
        findings: result.findings.filter((item): item is string => typeof item === 'string'),
        ...(Array.isArray(result.artifacts)
          ? { artifacts: result.artifacts.filter((item): item is string => typeof item === 'string') }
          : {})
      }
    }
  }
  if (Array.isArray(record.turns)) {
    run.turns = record.turns.map(parseTurn).filter((turn): turn is SubagentTurn => turn !== undefined)
  }
  const permissions = parsePermissions(record.permissions)
  if (permissions) run.permissions = permissions
  return run
}

function byOldestFirst(a: SubagentRun, b: SubagentRun): number {
  const at = a.startedAt.localeCompare(b.startedAt)
  return at !== 0 ? at : a.id.localeCompare(b.id)
}

/** One JSON file per run under the durable directory; reads are by run id. */
export class FileSubagentRunStore implements SubagentRunStore {
  private directory: string | undefined

  constructor(directory?: string) {
    this.directory = directory
  }

  private dir(): string {
    // Resolved lazily: constructing the service must not create folders, and a
    // test can point the store at its own temporary directory.
    this.directory ??= join(getPaths().durable, SUBAGENT_RUNS_DIR)
    return this.directory
  }

  private fileFor(id: string): string {
    return join(this.dir(), runFileName(id))
  }

  async save(run: SubagentRun): Promise<void> {
    await mkdir(this.dir(), { recursive: true })
    // atomicWriteJson serializes writes per file, so an update queued after an
    // add can never land before it.
    await atomicWriteJson(this.fileFor(run.id), snapshotRun(run))
  }

  async load(id: string): Promise<SubagentRun | undefined> {
    const stored = await readJsonTolerant<unknown>(this.fileFor(id), undefined)
    return parseStoredRun(stored)
  }

  async list(taskId?: string): Promise<SubagentRun[]> {
    let entries: string[]
    try {
      entries = (await readdir(this.dir())).filter((entry) => entry.endsWith('.json'))
    } catch {
      return []
    }
    const runs: SubagentRun[] = []
    for (const entry of entries) {
      const stored = await readJsonTolerant<unknown>(join(this.dir(), entry), undefined)
      const run = parseStoredRun(stored)
      if (run && (taskId === undefined || taskId === '' || run.taskId === taskId)) runs.push(run)
    }
    return runs.sort(byOldestFirst)
  }

  async remove(id: string): Promise<void> {
    await rm(this.fileFor(id), { force: true })
  }

  async removeForTask(taskId: string): Promise<void> {
    for (const run of await this.list(taskId)) {
      await this.remove(run.id)
    }
  }
}

/** The same contract held in a Map: used by tests and by callers without a disk. */
export class MemorySubagentRunStore implements SubagentRunStore {
  private readonly runs = new Map<string, SubagentRun>()

  async save(run: SubagentRun): Promise<void> {
    this.runs.set(run.id, snapshotRun(run))
  }

  async load(id: string): Promise<SubagentRun | undefined> {
    const run = this.runs.get(id)
    return run ? snapshotRun(run) : undefined
  }

  async list(taskId?: string): Promise<SubagentRun[]> {
    return [...this.runs.values()]
      .filter((run) => taskId === undefined || taskId === '' || run.taskId === taskId)
      .map(snapshotRun)
      .sort(byOldestFirst)
  }

  async remove(id: string): Promise<void> {
    this.runs.delete(id)
  }

  async removeForTask(taskId: string): Promise<void> {
    for (const [id, run] of [...this.runs]) {
      if (run.taskId === taskId) this.runs.delete(id)
    }
  }
}
