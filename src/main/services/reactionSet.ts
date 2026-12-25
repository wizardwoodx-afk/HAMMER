import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  sanitizeQuickReactions,
  sanitizeReactionSet
} from '@shared/reactionSet'
import type { ReactionSetView } from '@shared/types'
import { getPaths } from '../paths'
import { atomicWriteJson, quarantineFile } from '../util'

/**
 * The profile's reaction library and quick row, on disk.
 *
 * One versioned JSON document under the profile root (`reaction-set/state.json`,
 * the same place and discipline as the other profile-local stores): read
 * tolerantly, quarantined when it cannot be trusted, never downgraded, and
 * written atomically. Anything unreadable falls back to the defaults so the
 * picker and the agent's react tool always have a vocabulary to speak.
 *
 * `version` guards forward compatibility: a newer build's document is
 * quarantined rather than rewritten with this build's fields missing.
 */

const STATE_VERSION = 1

export class ReactionSetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReactionSetError'
  }
}

interface ReactionSetState {
  version: number
  reactions: string[]
  quick: string[]
}

/** One trusted shape from anything stored or sent: library, then quick row. */
export function sanitizeReactionSetView(raw: unknown): ReactionSetView {
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as { reactions?: unknown; quick?: unknown })
      : {}
  const reactions = sanitizeReactionSet(record.reactions)
  const quick = sanitizeQuickReactions(record.quick, reactions)
  return { reactions, quick }
}

export class ReactionSetStore {
  private readonly rootDirOverride?: string
  /** the last trusted view; null until the file has been read once */
  private cache: ReactionSetView | null = null
  /** one read in flight, shared by every caller */
  private loading: Promise<ReactionSetView> | null = null

  constructor(rootDir?: string) {
    const trimmed = typeof rootDir === 'string' ? rootDir.trim() : ''
    this.rootDirOverride = trimmed || undefined
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private statePath(): string {
    return join(this.rootDir(), 'reaction-set', 'state.json')
  }

  /** The configured view, in the profile's order. Defaults when nothing is stored. */
  async get(): Promise<ReactionSetView> {
    if (this.cache !== null) return cloneView(this.cache)
    if (!this.loading) {
      this.loading = this.load().finally(() => {
        this.loading = null
      })
    }
    return cloneView(await this.loading)
  }

  /** Replace the library and quick row. Invalid entries are dropped. */
  async save(view: unknown): Promise<ReactionSetView> {
    const next = sanitizeReactionSetView(view)
    await fs.mkdir(dirname(this.statePath()), { recursive: true })
    const state: ReactionSetState = {
      version: STATE_VERSION,
      reactions: next.reactions,
      quick: next.quick
    }
    await atomicWriteJson(this.statePath(), state)
    this.cache = next
    return cloneView(next)
  }

  private async load(): Promise<ReactionSetView> {
    const fallback = (): ReactionSetView => {
      this.cache = sanitizeReactionSetView(undefined)
      return cloneView(this.cache)
    }
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return fallback()
      throw new ReactionSetError('The reaction set cannot be read.')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await quarantineFile(this.statePath(), new Error('the reaction set is not valid JSON'))
      return fallback()
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      await quarantineFile(this.statePath(), new Error('the reaction set is not a JSON object'))
      return fallback()
    }
    const version = (parsed as { version?: unknown }).version
    if (version !== STATE_VERSION) {
      /* never downgrade or guess: keep the bytes aside and start from defaults */
      await quarantineFile(
        this.statePath(),
        new Error(`unsupported reaction-set version ${String(version)}`)
      )
      return fallback()
    }
    this.cache = sanitizeReactionSetView(parsed)
    return cloneView(this.cache)
  }
}

function cloneView(view: ReactionSetView): ReactionSetView {
  return { reactions: [...view.reactions], quick: [...view.quick] }
}

/** The one instance: IPC and the agent tool must read the same set. */
export const reactionSet = new ReactionSetStore()
