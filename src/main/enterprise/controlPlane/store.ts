/**
 * Durable control-plane storage: the singleton installation and one JSON
 * document per namespace under `<profile>/enterprise/control-plane/`.
 *
 *   installation.json
 *   namespaces/<namespaceId>.json
 *
 * One file per namespace is the isolation boundary: an operation for
 * namespace A never opens namespace B's file. Writes go through the app's
 * atomic JSON writer (temp file, fsync, rename) and are serialized per
 * namespace, so two concurrent mutations cannot interleave a read-modify-write.
 * Reads are serialized with writes for the same reason: a cached document must
 * never be older than the last write that landed.
 *
 * The directory is injected rather than resolved here, so the store is pure
 * filesystem code and the Electron profile wiring lives in `./index.ts`.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteJson } from '../../util'
import { controlPlaneStateProblems } from './invariants'
import {
  ControlPlaneStateSchema,
  IdSchema,
  InstallationSchema,
  type ControlPlaneState,
  type Installation
} from './schemas'

export type ControlPlaneStoreErrorCode =
  | 'store/invalid-id'
  | 'store/invalid-state'
  | 'store/corrupt'
  | 'installation/exists'
  | 'namespace/exists'
  | 'namespace/not-found'

export class ControlPlaneStoreError extends Error {
  readonly code: ControlPlaneStoreErrorCode

  constructor(code: ControlPlaneStoreErrorCode, message: string) {
    super(message)
    this.name = 'ControlPlaneStoreError'
    this.code = code
  }
}

export interface ControlPlaneStoreOptions {
  dir: string
}

export interface ControlPlaneMutation<T> {
  result: T
  /** False leaves the file untouched, for a refusal that changed nothing. */
  changed: boolean
}

function describeProblems(problems: ReturnType<typeof controlPlaneStateProblems>): string {
  return problems.map((problem) => `${problem.code}: ${problem.message}`).join('; ')
}

function describeIssues(error: {
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>
}): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || 'state'}: ${issue.message}`)
    .join('; ')
}

export class ControlPlaneStore {
  private readonly dir: string
  private readonly namespaceCache = new Map<string, ControlPlaneState>()
  private readonly queues = new Map<string, Promise<void>>()
  private installationCache: Installation | null = null
  private installationLoaded = false

  constructor(options: ControlPlaneStoreOptions) {
    if (typeof options?.dir !== 'string' || !options.dir.trim()) {
      throw new ControlPlaneStoreError(
        'store/invalid-state',
        'ControlPlaneStore needs a directory.'
      )
    }
    this.dir = options.dir
  }

  directory(): string {
    return this.dir
  }

  installationFile(): string {
    return join(this.dir, 'installation.json')
  }

  /** The one file for one tenant. Refuses anything that could escape the folder. */
  namespaceFile(namespaceId: string): string {
    if (!IdSchema.safeParse(namespaceId).success) {
      throw new ControlPlaneStoreError(
        'store/invalid-id',
        `"${namespaceId}" is not a valid namespace id.`
      )
    }
    return join(this.dir, 'namespaces', `${namespaceId}.json`)
  }

  private enqueue<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve()
    const current = previous.then(action, action)
    this.queues.set(
      key,
      current.then(
        () => undefined,
        () => undefined
      )
    )
    return current
  }

  /* ── installation ───────────────────────────────────────────────────────── */

  /** Read the profile's installation, or null before it has been opened. */
  async readInstallation(): Promise<Installation | null> {
    if (this.installationLoaded) return this.installationCache ? { ...this.installationCache } : null

    const file = this.installationFile()
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.installationLoaded = true
        return null
      }
      throw error
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch {
      throw new ControlPlaneStoreError(
        'store/corrupt',
        `The installation file ${file} is not valid JSON. Repair or remove it before continuing.`
      )
    }
    const parsed = InstallationSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new ControlPlaneStoreError(
        'store/corrupt',
        `The installation file ${file} holds an invalid record: ${describeIssues(parsed.error)}`
      )
    }
    this.installationCache = parsed.data
    this.installationLoaded = true
    return { ...parsed.data }
  }

  /** Open the profile's installation once. A second, different one is refused. */
  async createInstallation(installation: Installation): Promise<void> {
    const parsed = InstallationSchema.safeParse(installation)
    if (!parsed.success) {
      throw new ControlPlaneStoreError(
        'store/invalid-state',
        `Refusing to write an invalid installation: ${describeIssues(parsed.error)}`
      )
    }
    await this.enqueue('installation', async () => {
      const existing = await this.readInstallation()
      if (existing) {
        throw new ControlPlaneStoreError(
          'installation/exists',
          `Installation "${existing.id}" already exists in this profile; refusing to replace it with "${parsed.data.id}".`
        )
      }
      await atomicWriteJson(this.installationFile(), parsed.data)
      this.installationCache = parsed.data
      this.installationLoaded = true
    })
  }

  /* ── namespaces ─────────────────────────────────────────────────────────── */

  /** Every tenant file in the folder, sorted by id. */
  async listNamespaceIds(): Promise<string[]> {
    let entries: string[]
    try {
      entries = await fs.readdir(join(this.dir, 'namespaces'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    return entries
      .filter((entry) => entry.endsWith('.json'))
      .map((entry) => entry.slice(0, -'.json'.length))
      .filter((namespaceId) => IdSchema.safeParse(namespaceId).success)
      .sort()
  }

  private validateForWrite(state: ControlPlaneState): ControlPlaneState {
    const parsed = ControlPlaneStateSchema.safeParse(state)
    if (!parsed.success) {
      throw new ControlPlaneStoreError(
        'store/invalid-state',
        `Refusing to write an invalid control-plane document: ${describeIssues(parsed.error)}`
      )
    }
    const problems = controlPlaneStateProblems(parsed.data)
    if (problems.length > 0) {
      throw new ControlPlaneStoreError(
        'store/invalid-state',
        `Refusing to write an inconsistent control-plane document: ${describeProblems(problems)}`
      )
    }
    return parsed.data
  }

  /** Read one tenant, or null when it has never been written. Validates on the way in. */
  private async load(namespaceId: string): Promise<ControlPlaneState | null> {
    const cached = this.namespaceCache.get(namespaceId)
    if (cached) return structuredClone(cached)

    const file = this.namespaceFile(namespaceId)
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
      throw new ControlPlaneStoreError(
        'store/corrupt',
        `The control-plane file ${file} is not valid JSON. Repair or remove it before continuing.`
      )
    }
    const parsed = ControlPlaneStateSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new ControlPlaneStoreError(
        'store/corrupt',
        `The control-plane file ${file} holds invalid records: ${describeIssues(parsed.error)}`
      )
    }
    if (parsed.data.namespace.id !== namespaceId) {
      throw new ControlPlaneStoreError(
        'store/corrupt',
        `The control-plane file ${file} belongs to namespace "${parsed.data.namespace.id}", not "${namespaceId}".`
      )
    }
    const installation = await this.readInstallation()
    if (installation && parsed.data.installationId !== installation.id) {
      throw new ControlPlaneStoreError(
        'store/corrupt',
        `The control-plane file ${file} belongs to installation "${parsed.data.installationId}", not "${installation.id}".`
      )
    }
    const problems = controlPlaneStateProblems(parsed.data)
    if (problems.length > 0) {
      throw new ControlPlaneStoreError(
        'store/corrupt',
        `The control-plane file ${file} is inconsistent: ${describeProblems(problems)}`
      )
    }
    this.namespaceCache.set(namespaceId, parsed.data)
    return structuredClone(parsed.data)
  }

  /** Read one namespace's whole document. */
  async getNamespace(namespaceId: string): Promise<ControlPlaneState | null> {
    return this.enqueue(`namespace:${namespaceId}`, () => this.load(namespaceId))
  }

  /** Write a brand-new tenant. Refuses to overwrite an existing one. */
  async createNamespace(state: ControlPlaneState): Promise<void> {
    const namespaceId = state.namespace.id
    const validated = this.validateForWrite(state)
    await this.enqueue(`namespace:${namespaceId}`, async () => {
      if (await this.load(namespaceId)) {
        throw new ControlPlaneStoreError(
          'namespace/exists',
          `Namespace "${namespaceId}" already exists.`
        )
      }
      await atomicWriteJson(this.namespaceFile(namespaceId), validated)
      this.namespaceCache.set(namespaceId, validated)
    })
  }

  /**
   * Read-modify-write one tenant. The callback gets a private draft: if it
   * throws, or reports `changed: false`, nothing is written.
   */
  async updateNamespace<T>(
    namespaceId: string,
    change: (draft: ControlPlaneState) => ControlPlaneMutation<T>
  ): Promise<T> {
    return this.enqueue(`namespace:${namespaceId}`, async () => {
      const current = await this.load(namespaceId)
      if (!current) {
        throw new ControlPlaneStoreError(
          'namespace/not-found',
          `Namespace "${namespaceId}" does not exist.`
        )
      }
      const draft = structuredClone(current)
      const outcome = change(draft)
      if (!outcome.changed) return outcome.result
      const validated = this.validateForWrite(draft)
      await atomicWriteJson(this.namespaceFile(namespaceId), validated)
      this.namespaceCache.set(namespaceId, validated)
      return outcome.result
    })
  }
}
