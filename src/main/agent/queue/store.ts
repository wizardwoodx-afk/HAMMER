/**
 * Durable storage for the agent task queue: one JSON document per agent under
 * `<profile>/agent-queue/`.
 *
 * One file per agent is the isolation boundary. Every operation is addressed to
 * one agent id, `fileFor` validates that id before it becomes a path segment,
 * and `load` refuses a document whose `agentId` disagrees with the file name -
 * so a copied or misplaced file is an error, never another agent's work.
 *
 * The file name carries a short SHA-256 of the exact id. `Agent` and `agent`
 * are different agents but the same file on a case-insensitive filesystem
 * (Windows, the default macOS volume); the digest keeps them apart without
 * weakening the id charset.
 *
 * Writes go through `atomicWriteJson` (temp file + fsync + rename, with the
 * app's Windows retry policy) and every read-modify-write runs on a per-file
 * chain, so two concurrent claims or acks cannot interleave and lose an update.
 * A corrupt document is reported, never silently replaced by an empty queue:
 * that would look like "all tasks vanished" instead of "this file needs
 * repair".
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { atomicWriteJson } from '../../util'
import { AgentQueueError } from './errors'
import { QueueDocumentSchema, emptyQueueDocument, parseQueueId, type QueueDocument } from './schemas'

/** The queue's directory in the profile. Resolved lazily so tests need no Electron. */
export function agentQueueDirectory(): string {
  return join(getPaths().root, 'agent-queue')
}

/** Deterministic, collision-resistant file name for one agent's document. */
export function agentQueueFileName(agentId: string): string {
  const id = parseQueueId(agentId, 'agent', 'queue/invalid-agent')
  const digest = createHash('sha256').update(id).digest('hex').slice(0, 12)
  return `${id}-${digest}.json`
}

/** One in-flight read-modify-write chain per file, shared across store instances. */
const mutationChains = new Map<string, Promise<void>>()

function enqueueMutation<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = mutationChains.get(key) ?? Promise.resolve()
  const current = previous.then(action, action)
  mutationChains.set(
    key,
    current.then(
      () => undefined,
      () => undefined
    )
  )
  // The chain tail must never keep a rejection alive as an unhandled error.
  void current.catch(() => undefined)
  return current
}

export interface AgentQueueStoreOptions {
  /** The `agent-queue` directory itself. Defaults to the profile location. */
  rootDir?: string
}

/** A private draft plus whether it should be written back. */
export interface QueueMutation<T> {
  result: T
  changed: boolean
}

export class AgentQueueStore {
  private readonly rootDir: string | undefined

  constructor(options: AgentQueueStoreOptions = {}) {
    this.rootDir = options.rootDir
  }

  /** The queue root; the profile is consulted only when no directory was injected. */
  directory(): string {
    return this.rootDir ?? agentQueueDirectory()
  }

  /** Validate the id before it can influence a path, then build the path. */
  fileFor(agentId: string): string {
    return join(this.directory(), agentQueueFileName(agentId))
  }

  /**
   * Read one agent's document. A missing file is an empty queue (first use);
   * unreadable JSON or a schema violation is `queue/corrupt`, and a document
   * that belongs to another agent is `queue/agent-mismatch`.
   */
  async load(agentId: string): Promise<QueueDocument> {
    const id = parseQueueId(agentId, 'agent', 'queue/invalid-agent')
    const file = this.fileFor(id)
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyQueueDocument(id)
      throw error
    }

    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      throw new AgentQueueError(
        'queue/corrupt',
        `${file} is not valid JSON. Repair or remove it before continuing.`
      )
    }
    const parsed = QueueDocumentSchema.safeParse(json)
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.map(String).join('.') || 'document'}: ${issue.message}`)
        .join('; ')
      throw new AgentQueueError('queue/corrupt', `${file} holds an invalid queue document: ${issues}`)
    }
    if (parsed.data.agentId !== id) {
      throw new AgentQueueError(
        'queue/agent-mismatch',
        `${file} belongs to agent "${parsed.data.agentId}", not "${id}".`
      )
    }
    return parsed.data
  }

  /** Validate and atomically replace one agent's document. */
  async save(document: QueueDocument): Promise<void> {
    const parsed = QueueDocumentSchema.safeParse(document)
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.map(String).join('.') || 'document'}: ${issue.message}`)
        .join('; ')
      throw new AgentQueueError('queue/invalid-state', `Refusing to write an invalid queue document: ${issues}`)
    }
    await atomicWriteJson(this.fileFor(parsed.data.agentId), parsed.data)
  }

  /**
   * Read-modify-write one agent's document under its file chain. The callback
   * gets a private draft; throwing or reporting `changed: false` writes nothing.
   */
  async mutate<T>(
    agentId: string,
    change: (draft: QueueDocument) => QueueMutation<T> | Promise<QueueMutation<T>>
  ): Promise<T> {
    const file = this.fileFor(agentId)
    return enqueueMutation(file, async () => {
      const current = await this.load(agentId)
      const draft = structuredClone(current)
      const outcome = await change(draft)
      if (!outcome.changed) return outcome.result
      await this.save(draft)
      return outcome.result
    })
  }
}
