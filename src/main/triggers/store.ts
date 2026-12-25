/**
 * Durable trigger storage under
 * `<profile>/triggers/<tenant>/<workspace>/`.
 *
 * The directory is injected, so this file is pure filesystem code and the
 * Electron profile wiring lives in `./index.ts`. One directory per tenant and
 * workspace is the isolation boundary: an operation for one workspace never
 * opens another's file, and a state file whose ids disagree with its directory
 * is refused rather than trusted.
 *
 * `state.json` is rewritten through the app's atomic JSON writer (temp file,
 * fsync, rename) under a per-file chain, so concurrent lease/ack/admit calls
 * cannot interleave a read-modify-write. `trigger-log.ndjson` is append-only:
 * each entry is written and fsynced as one line, and nothing ever rewrites the
 * file.
 */
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteJson } from '../util'
import { TriggerIdSchema } from './schemas'
import {
  TriggerLogEntrySchema,
  TriggerStateSchema,
  emptyTriggerState,
  type TriggerLogEntry,
  type TriggerState
} from './state'

export type TriggerStoreErrorCode =
  | 'store/invalid-id'
  | 'store/invalid-state'
  | 'store/corrupt'
  | 'store/workspace-mismatch'

export class TriggerStoreError extends Error {
  readonly code: TriggerStoreErrorCode

  constructor(code: TriggerStoreErrorCode, message: string) {
    super(message)
    this.name = 'TriggerStoreError'
    this.code = code
  }
}

export interface TriggerStoreOptions {
  /** The `triggers` directory itself. */
  rootDir: string
  tenantId: string
  workspaceId: string
  clock?: () => number
  idFactory?: (prefix: string) => string
}

export interface TriggerMutation<T> {
  result: T
  /** False leaves the file untouched (a refusal that changed nothing). */
  changed: boolean
}

/** One in-flight read-modify-write chain per file, shared across instances. */
const chains = new Map<string, Promise<void>>()

function enqueue<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = chains.get(key) ?? Promise.resolve()
  const current = previous.then(action, action)
  chains.set(
    key,
    current.then(
      () => undefined,
      () => undefined
    )
  )
  return current
}

function requireId(value: string, label: string): string {
  const parsed = TriggerIdSchema.safeParse(value)
  if (!parsed.success) {
    throw new TriggerStoreError(
      'store/invalid-id',
      `"${String(value)}" is not a valid ${label} id: ${parsed.error.issues[0]?.message ?? 'invalid'}`
    )
  }
  return parsed.data
}

function describeStateIssues(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  return error.issues
    .map((issue) => `${issue.path.map(String).join('.') || 'state'}: ${issue.message}`)
    .join('; ')
}

export class TriggerStore {
  readonly rootDir: string
  readonly tenantId: string
  readonly workspaceId: string
  readonly dir: string
  private readonly clock: () => number
  private readonly idFactory: (prefix: string) => string

  constructor(options: TriggerStoreOptions) {
    if (typeof options?.rootDir !== 'string' || options.rootDir.trim() === '') {
      throw new TriggerStoreError('store/invalid-state', 'TriggerStore needs a root directory.')
    }
    this.rootDir = options.rootDir
    this.tenantId = requireId(options.tenantId, 'tenant')
    this.workspaceId = requireId(options.workspaceId, 'workspace')
    this.dir = join(this.rootDir, this.tenantId, this.workspaceId)
    this.clock = options.clock ?? (() => Date.now())
    this.idFactory = options.idFactory ?? ((prefix) => `${prefix}_${randomUUID()}`)
  }

  stateFile(): string {
    return join(this.dir, 'state.json')
  }

  logFile(): string {
    return join(this.dir, 'trigger-log.ndjson')
  }

  /** Read this workspace's state, or an empty document before the first write. */
  async load(): Promise<TriggerState> {
    let raw: string
    try {
      raw = await fs.readFile(this.stateFile(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return emptyTriggerState(this.tenantId, this.workspaceId)
      }
      throw error
    }

    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      throw new TriggerStoreError(
        'store/corrupt',
        `${this.stateFile()} is not valid JSON. Repair or remove it before continuing.`
      )
    }
    const parsed = TriggerStateSchema.safeParse(json)
    if (!parsed.success) {
      throw new TriggerStoreError(
        'store/corrupt',
        `${this.stateFile()} holds invalid state: ${describeStateIssues(parsed.error)}`
      )
    }
    this.assertWorkspace(parsed.data)
    return parsed.data
  }

  private assertWorkspace(state: TriggerState): void {
    if (state.tenantId !== this.tenantId || state.workspaceId !== this.workspaceId) {
      throw new TriggerStoreError(
        'store/workspace-mismatch',
        `${this.stateFile()} belongs to tenant "${state.tenantId}" / workspace "${state.workspaceId}", not "${this.tenantId}" / "${this.workspaceId}".`
      )
    }
  }

  private validateForWrite(state: TriggerState): TriggerState {
    const parsed = TriggerStateSchema.safeParse(state)
    if (!parsed.success) {
      throw new TriggerStoreError(
        'store/invalid-state',
        `Refusing to write invalid trigger state: ${describeStateIssues(parsed.error)}`
      )
    }
    this.assertWorkspace(parsed.data)
    return parsed.data
  }

  /**
   * Read-modify-write this workspace's state document. The callback gets a
   * private draft; throwing or reporting `changed: false` writes nothing.
   */
  async mutate<T>(change: (draft: TriggerState) => TriggerMutation<T>): Promise<T> {
    return enqueue(this.stateFile(), async () => {
      const current = await this.load()
      const draft = structuredClone(current)
      const outcome = change(draft)
      if (!outcome.changed) return outcome.result
      const validated = this.validateForWrite(draft)
      await atomicWriteJson(this.stateFile(), validated)
      return outcome.result
    })
  }

  /** Append one audit entry. Serialized and fsynced; never rewrites the log. */
  async appendLog(entry: TriggerLogEntry): Promise<void> {
    const parsed = TriggerLogEntrySchema.safeParse(entry)
    if (!parsed.success) {
      throw new TriggerStoreError(
        'store/invalid-state',
        `Refusing to append an invalid trigger-log entry: ${describeStateIssues(parsed.error)}`
      )
    }
    await enqueue(this.logFile(), async () => {
      await fs.mkdir(this.dir, { recursive: true })
      const handle = await fs.open(this.logFile(), 'a')
      try {
        await handle.write(`${JSON.stringify(parsed.data)}\n`)
        await handle.sync()
      } finally {
        await handle.close()
      }
    })
  }

  /** Build and append one entry, stamping id and time from the store clock. */
  async log(input: Omit<TriggerLogEntry, 'id' | 'at'>): Promise<TriggerLogEntry> {
    const entry: TriggerLogEntry = {
      id: this.idFactory('log'),
      at: new Date(this.clock()).toISOString(),
      ...input
    }
    await this.appendLog(entry)
    return entry
  }

  /** Every log entry, in append order. A corrupt line is an error, not a skip. */
  async readLog(): Promise<TriggerLogEntry[]> {
    let raw: string
    try {
      raw = await fs.readFile(this.logFile(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const entries: TriggerLogEntry[] = []
    const lines = raw.split('\n')
    lines.forEach((line, index) => {
      if (line.trim() === '') return
      let json: unknown
      try {
        json = JSON.parse(line)
      } catch {
        throw new TriggerStoreError(
          'store/corrupt',
          `${this.logFile()} line ${index + 1} is not valid JSON.`
        )
      }
      const parsed = TriggerLogEntrySchema.safeParse(json)
      if (!parsed.success) {
        throw new TriggerStoreError(
          'store/corrupt',
          `${this.logFile()} line ${index + 1} is not a valid log entry: ${describeStateIssues(parsed.error)}`
        )
      }
      entries.push(parsed.data)
    })
    return entries
  }
}
