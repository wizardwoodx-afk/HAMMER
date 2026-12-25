/**
 * Versioned JSON artifact registry with the same durability posture as the
 * other SelfImpulse stores: atomic writes, quarantine instead of silent reset,
 * and optimistic concurrency on the version field.
 */
import { readFile, rename } from 'node:fs/promises'
import { z } from 'zod'
import { atomicWriteFile } from '../atomic'
import type { Versioned } from './types'

export class RegistryConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegistryConflictError'
  }
}

export class ArtifactRegistry<T extends Versioned> {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly schema: z.ZodType<T>,
  ) {}

  private documentSchema() {
    return z.object({ version: z.literal(1), items: z.array(this.schema) })
  }

  async list(): Promise<T[]> {
    let raw: string
    try {
      raw = await readFile(this.file, 'utf8')
    } catch (error) {
      if (isNotFound(error)) return []
      throw error
    }
    try {
      return this.documentSchema().parse(JSON.parse(raw)).items
    } catch {
      // Corrupt or incompatible registry: keep the bytes, never overwrite them.
      await rename(this.file, `${this.file}.corrupt-${Date.now()}`).catch(() => undefined)
      return []
    }
  }

  async get(id: string): Promise<T | undefined> {
    return (await this.list()).find((item) => item.id === id)
  }

  /** Insert or replace an artifact. A new id starts at version 1; an existing id must bump by exactly one. */
  async upsert(next: T): Promise<T> {
    return this.serialize(async () => {
      const items = await this.list()
      const existing = items.find((item) => item.id === next.id)
      const expected = existing ? existing.version + 1 : 1
      if (next.version !== expected) {
        throw new RegistryConflictError(
          `${next.id}: expected version ${expected}, got ${next.version}${existing ? ' (stale write)' : ' (new artifact must start at 1)'}`,
        )
      }
      const replaced = existing ? items.map((item) => (item.id === next.id ? next : item)) : [...items, next]
      await this.save(replaced)
      return next
    })
  }

  private async save(items: T[]): Promise<void> {
    const document = this.documentSchema().parse({ version: 1, items })
    await atomicWriteFile(this.file, `${JSON.stringify(document, null, 2)}\n`)
  }

  private serialize<R>(task: () => Promise<R>): Promise<R> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => undefined)
    return run
  }
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOENT'
}
