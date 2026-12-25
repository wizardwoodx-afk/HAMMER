/**
 * Validated-locator action cache keyed by workspace, URL pattern, and instruction.
 */

import { createHash } from 'node:crypto'
import { ACTION_CACHE_MISS_LIMIT, type LocatorKind } from '../shared/domainConstants'
import { domainError } from '../shared/wireErrors'
import { selectorProbe } from './page-model'
import type { SiteInteractive } from './sites'
import { err, ok, type Result } from './types'

// ---------------------------------------------------------------------------
// Key derivation
// ---------------------------------------------------------------------------

/**
 * Reduce a URL to scheme, host, and first path segment. Query strings are
 * dropped and numeric path segments collapse so one template shares one key.
 */
export function urlPatternFor(url: string): string {
  const trimmed = url.trim()
  if (trimmed === 'about:blank') return 'about:blank'
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return trimmed.slice(0, 120)
    const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0)
    const first = segments.length > 0 ? `/${segments[0]}` : ''
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${first}`
  } catch {
    return trimmed.slice(0, 120)
  }
}

/** Fold case and whitespace, then hash to a short, stable instruction key. */
export function hashInstruction(instruction: string): string {
  const normalized = instruction.trim().toLowerCase().replace(/\s+/g, ' ')
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)
}

// ---------------------------------------------------------------------------
// Entry shape and store boundary
// ---------------------------------------------------------------------------

/** A readable cache entry. */
export interface CacheEntry {
  readonly id: string
  readonly workspaceId: string
  readonly urlPattern: string
  readonly instructionHash: string
  readonly domFingerprint: string
  readonly locatorKind: LocatorKind
  readonly locator: string
  readonly hitCount: number
  readonly missCount: number
  readonly status: 'valid' | 'invalidated'
}

/** Stored row, including the loosely typed fields kept by the backing store. */
export interface CacheRow {
  readonly id: string
  readonly workspaceId: string
  readonly urlPattern: string
  readonly instructionHash: string
  readonly domFingerprint: string
  readonly locatorKind: string
  readonly locator: string
  readonly hitCount: number
  readonly missCount: number
  readonly status: string
}

/** Fields written when learning or repairing a locator. */
export interface CacheWriteInput {
  readonly workspaceId: string
  readonly urlPattern: string
  readonly instructionHash: string
  readonly domFingerprint: string
  readonly locatorKind: LocatorKind
  readonly locator: string
}

/** Mutable fields updated by validation. */
export type CachePatch = Partial<Pick<CacheRow, 'hitCount' | 'missCount' | 'status' | 'domFingerprint' | 'locatorKind' | 'locator'>>

/** Persistence seam for cache rows; callers can supply their own store. */
export interface ActionCacheStore {
  find(workspaceId: string, urlPattern: string, instructionHash: string): Promise<CacheRow | null>
  findById(id: string): Promise<CacheRow | null>
  upsert(input: CacheWriteInput): Promise<CacheRow>
  update(id: string, patch: CachePatch): Promise<CacheRow | null>
  list(workspaceId: string, limit: number): Promise<CacheRow[]>
}

/** Project a stored row onto the public entry shape. */
export function toEntry(row: CacheRow): CacheEntry {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    urlPattern: row.urlPattern,
    instructionHash: row.instructionHash,
    domFingerprint: row.domFingerprint,
    locatorKind:
      row.locatorKind === 'xpath' || row.locatorKind === 'ax_role_path' ? row.locatorKind : 'playwright_locator',
    locator: row.locator,
    hitCount: row.hitCount,
    missCount: row.missCount,
    status: row.status === 'invalidated' ? 'invalidated' : 'valid',
  }
}

function keyFor(workspaceId: string, urlPattern: string, instructionHash: string): string {
  return `${workspaceId}\u0000${urlPattern}\u0000${instructionHash}`
}

/**
 * Build a bounded, insertion-ordered in-memory store. The cache logic has no
 * dependency on a shared database; a different store can be injected instead.
 */
export function createMemoryActionCacheStore(cap = 2000): ActionCacheStore {
  const rows = new Map<string, CacheRow>()
  const keys = new Map<string, string>()

  return {
    async find(workspaceId, urlPattern, instructionHash): Promise<CacheRow | null> {
      const key = keyFor(workspaceId, urlPattern, instructionHash)
      const id = keys.get(key)
      return id === undefined ? null : (rows.get(id) ?? null)
    },
    async findById(id): Promise<CacheRow | null> {
      return rows.get(id) ?? null
    },
    async upsert(input): Promise<CacheRow> {
      const key = keyFor(input.workspaceId, input.urlPattern, input.instructionHash)
      const existingId = keys.get(key)
      const id =
        existingId ?? createHash('sha256').update(key).digest('hex').slice(0, 16)
      const existing = existingId === undefined ? undefined : rows.get(existingId)
      const row: CacheRow = {
        id,
        workspaceId: input.workspaceId,
        urlPattern: input.urlPattern,
        instructionHash: input.instructionHash,
        domFingerprint: input.domFingerprint,
        locatorKind: input.locatorKind,
        locator: input.locator,
        hitCount: existing?.hitCount ?? 0,
        missCount: 0,
        status: 'valid',
      }
      rows.set(id, row)
      keys.set(key, id)
      if (rows.size > cap) {
        const oldest = rows.keys().next().value
        if (oldest !== undefined) {
          rows.delete(oldest)
          for (const [storedKey, storedId] of keys) {
            if (storedId === oldest) {
              keys.delete(storedKey)
              break
            }
          }
        }
      }
      return row
    },
    async update(id, patch): Promise<CacheRow | null> {
      const row = rows.get(id)
      if (row === undefined) return null
      const updated: CacheRow = { ...row, ...patch }
      rows.delete(id)
      rows.set(id, updated)
      return updated
    },
    async list(workspaceId, limit): Promise<CacheRow[]> {
      return [...rows.values()]
        .filter((row) => row.workspaceId === workspaceId)
        .reverse()
        .slice(0, limit)
    },
  }
}

// ---------------------------------------------------------------------------
// Core operations
// ---------------------------------------------------------------------------

/** Look up a valid entry for an exact key triple. */
export async function lookup(
  cache: ActionCacheStore,
  workspaceId: string,
  urlPattern: string,
  instructionHash: string,
): Promise<CacheEntry | null> {
  const row = await cache.find(workspaceId, urlPattern, instructionHash)
  if (!row || row.status !== 'valid') return null
  return toEntry(row)
}

/** Outcome of recording a probe miss. */
export interface MissOutcome {
  readonly entry: CacheEntry
  readonly invalidated: boolean
}

/** Record a validated hit. */
export async function recordHit(cache: ActionCacheStore, id: string): Promise<void> {
  const current = await cache.findById(id)
  if (!current) return
  await cache.update(id, { hitCount: current.hitCount + 1 })
}

/** Record a probe miss; enough consecutive misses invalidate the entry. */
export async function recordMiss(cache: ActionCacheStore, id: string): Promise<MissOutcome> {
  const current = await cache.findById(id)
  if (!current) throw new Error(`No cache entry with id '${id}'.`)
  const missCount = current.missCount + 1
  const invalidated = missCount >= ACTION_CACHE_MISS_LIMIT
  const updated = await cache.update(id, {
    missCount,
    status: invalidated ? 'invalidated' : 'valid',
  })
  const row = updated ?? { ...current, missCount, status: invalidated ? 'invalidated' : 'valid' }
  return { entry: toEntry(row), invalidated }
}

/** Learn (or repair) a locator; storing resets misses and restores validity. */
export async function store(
  cache: ActionCacheStore,
  workspaceId: string,
  urlPattern: string,
  instructionHash: string,
  domFingerprint: string,
  locatorKind: LocatorKind,
  locator: string,
): Promise<CacheEntry> {
  const row = await cache.upsert({
    workspaceId,
    urlPattern,
    instructionHash,
    domFingerprint,
    locatorKind,
    locator,
  })
  return toEntry(row)
}

/** Result of validating a cache key against a page's interactive list. */
export type ValidateOutcome =
  | { readonly kind: 'no_entry' }
  | { readonly kind: 'hit'; readonly entry: CacheEntry; readonly element: SiteInteractive }
  | { readonly kind: 'miss'; readonly entry: CacheEntry; readonly invalidated: boolean }

/** Validate a key against the current page, recording the hit or miss. */
export async function validate(
  cache: ActionCacheStore,
  workspaceId: string,
  urlPattern: string,
  instructionHash: string,
  interactive: readonly SiteInteractive[],
): Promise<ValidateOutcome> {
  const entry = await lookup(cache, workspaceId, urlPattern, instructionHash)
  if (!entry) return { kind: 'no_entry' }
  const element = selectorProbe(interactive, entry.locator)
  if (element !== null) {
    await recordHit(cache, entry.id)
    return { kind: 'hit', entry: { ...entry, hitCount: entry.hitCount + 1 }, element }
  }
  const miss = await recordMiss(cache, entry.id)
  return { kind: 'miss', entry: miss.entry, invalidated: miss.invalidated }
}

// ---------------------------------------------------------------------------
// Listing and invalidation
// ---------------------------------------------------------------------------

/** A row in a cache listing. */
export interface CacheListRow {
  readonly urlPattern: string
  readonly instructionHash: string
  readonly locator: string
  readonly hitCount: number
  readonly missCount: number
  readonly status: string
}

/** List recent cache rows for a workspace. */
export async function listCache(cache: ActionCacheStore, workspaceId: string): Promise<Result<CacheListRow[]>> {
  try {
    const rows = await cache.list(workspaceId, 200)
    return ok(
      rows.map((row) => ({
        urlPattern: row.urlPattern,
        instructionHash: row.instructionHash,
        locator: row.locator,
        hitCount: row.hitCount,
        missCount: row.missCount,
        status: row.status,
      })),
    )
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    return err(domainError('INTERNAL', `Action cache listing failed: ${message}`, { retryable: true }))
  }
}

/** Mark an entry invalidated so the next lookup escalates. */
export async function invalidateCacheEntry(
  cache: ActionCacheStore,
  workspaceId: string,
  urlPattern: string,
  instructionHash: string,
): Promise<Result<{ invalidated: true }>> {
  try {
    const existing = await cache.find(workspaceId, urlPattern, instructionHash)
    if (!existing) {
      return err(
        domainError('NOT_FOUND', `No action cache entry for that pattern and instruction.`, {
          details: { urlPattern, instructionHash },
        }),
      )
    }
    await cache.update(existing.id, { status: 'invalidated' })
    return ok({ invalidated: true })
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown)
    return err(domainError('INTERNAL', `Action cache invalidation failed: ${message}`, { retryable: true }))
  }
}
