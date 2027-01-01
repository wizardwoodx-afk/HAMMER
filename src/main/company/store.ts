/**
 * Durable company storage: one JSON document per organization under
 * `<profile>/company/<organizationId>.json`.
 *
 * One file per tenant is the isolation boundary: an operation for organization
 * A never opens organization B's file. Writes go through the app's atomic JSON
 * writer (temp file, fsync, rename) and are serialized per organization, so two
 * concurrent mutations cannot interleave a read-modify-write. Reads are
 * serialized with writes for the same reason: a cached document must never be
 * older than the last write that landed.
 *
 * The directory is injected rather than resolved here, so the store is pure
 * filesystem code and the Electron profile wiring lives in `./index.ts`.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteJson } from '../util'
import { CompanyStateSchema, IdSchema, type CompanyState, type Organization } from './schemas'
import { companyStateProblems } from './invariants'

export type CompanyStoreErrorCode =
  | 'store/invalid-id'
  | 'store/invalid-state'
  | 'store/corrupt'
  | 'organization/not-found'
  | 'organization/exists'

export class CompanyStoreError extends Error {
  readonly code: CompanyStoreErrorCode

  constructor(code: CompanyStoreErrorCode, message: string) {
    super(message)
    this.name = 'CompanyStoreError'
    this.code = code
  }
}

export interface CompanyStoreOptions {
  dir: string
}

export interface CompanyMutation<T> {
  result: T
  /** False leaves the file untouched, for a refusal that changed nothing. */
  changed: boolean
}

function describeProblems(problems: ReturnType<typeof companyStateProblems>): string {
  return problems.map((problem) => `${problem.code}: ${problem.message}`).join('; ')
}

export class CompanyStore {
  private readonly dir: string
  private readonly cache = new Map<string, CompanyState>()
  private readonly queues = new Map<string, Promise<void>>()

  constructor(options: CompanyStoreOptions) {
    if (typeof options?.dir !== 'string' || !options.dir.trim()) {
      throw new CompanyStoreError('store/invalid-state', 'CompanyStore needs a directory.')
    }
    this.dir = options.dir
  }

  directory(): string {
    return this.dir
  }

  /** The one file for one tenant. Refuses anything that could escape the folder. */
  file(organizationId: string): string {
    if (!IdSchema.safeParse(organizationId).success) {
      throw new CompanyStoreError('store/invalid-id', `"${organizationId}" is not a valid organization id.`)
    }
    return join(this.dir, `${organizationId}.json`)
  }

  private enqueue<T>(organizationId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(organizationId) ?? Promise.resolve()
    const current = previous.then(action, action)
    this.queues.set(
      organizationId,
      current.then(
        () => undefined,
        () => undefined
      )
    )
    return current
  }

  private validateForWrite(state: CompanyState): CompanyState {
    const parsed = CompanyStateSchema.safeParse(state)
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'state'}: ${issue.message}`).join('; ')
      throw new CompanyStoreError('store/invalid-state', `Refusing to write an invalid company document: ${issues}`)
    }
    const problems = companyStateProblems(parsed.data)
    if (problems.length > 0) {
      throw new CompanyStoreError('store/invalid-state', `Refusing to write an inconsistent company document: ${describeProblems(problems)}`)
    }
    return parsed.data
  }

  /** Read one tenant, or null when it has never been written. Validates on the way in. */
  private async load(organizationId: string): Promise<CompanyState | null> {
    const cached = this.cache.get(organizationId)
    if (cached) return structuredClone(cached)

    const file = this.file(organizationId)
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch {
      throw new CompanyStoreError('store/corrupt', `The company file ${file} is not valid JSON. Repair or remove it before continuing.`)
    }
    const parsed = CompanyStateSchema.safeParse(parsedJson)
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'state'}: ${issue.message}`).join('; ')
      throw new CompanyStoreError('store/corrupt', `The company file ${file} holds invalid records: ${issues}`)
    }
    if (parsed.data.organization.id !== organizationId) {
      throw new CompanyStoreError(
        'store/corrupt',
        `The company file ${file} belongs to "${parsed.data.organization.id}", not "${organizationId}".`
      )
    }
    const problems = companyStateProblems(parsed.data)
    if (problems.length > 0) {
      throw new CompanyStoreError('store/corrupt', `The company file ${file} is inconsistent: ${describeProblems(problems)}`)
    }
    this.cache.set(organizationId, parsed.data)
    return structuredClone(parsed.data)
  }

  /** Read one organization's whole document. */
  async get(organizationId: string): Promise<CompanyState | null> {
    return this.enqueue(organizationId, () => this.load(organizationId))
  }

  /** Every organization file in the folder, oldest first. */
  async list(): Promise<Organization[]> {
    let entries: string[]
    try {
      entries = await fs.readdir(this.dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const organizations: Organization[] = []
    for (const entry of entries.sort()) {
      if (!entry.endsWith('.json')) continue
      const organizationId = entry.slice(0, -'.json'.length)
      if (!IdSchema.safeParse(organizationId).success) continue
      const state = await this.get(organizationId)
      if (state) organizations.push(state.organization)
    }
    return organizations.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
    )
  }

  /** Write a brand-new tenant. Refuses to overwrite an existing one. */
  async create(state: CompanyState): Promise<void> {
    const organizationId = state.organization.id
    const validated = this.validateForWrite(state)
    await this.enqueue(organizationId, async () => {
      if (await this.load(organizationId)) {
        throw new CompanyStoreError('organization/exists', `Organization "${organizationId}" already exists.`)
      }
      await atomicWriteJson(this.file(organizationId), validated)
      this.cache.set(organizationId, validated)
    })
  }

  /**
   * Read-modify-write one tenant. The callback gets a private draft: if it
   * throws, or reports `changed: false`, nothing is written.
   */
  async update<T>(organizationId: string, change: (draft: CompanyState) => CompanyMutation<T>): Promise<T> {
    return this.enqueue(organizationId, async () => {
      const current = await this.load(organizationId)
      if (!current) {
        throw new CompanyStoreError('organization/not-found', `Organization "${organizationId}" does not exist.`)
      }
      const draft = structuredClone(current)
      const outcome = change(draft)
      if (!outcome.changed) return outcome.result
      const validated = this.validateForWrite(draft)
      await atomicWriteJson(this.file(organizationId), validated)
      this.cache.set(organizationId, validated)
      return outcome.result
    })
  }
}
