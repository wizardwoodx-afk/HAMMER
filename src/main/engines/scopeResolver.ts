/**
 * Engine scope resolver: the persisted per-group scope record.
 *
 * The record is one small JSON file under the profile:
 *
 *   { "scopes": { "brain": "shared", ... }, "shared": { "brain": {...} } }
 *
 * `scopes` says where each settings group lives (personal, work, or one value
 * for both) and `shared` holds the one value for shared groups. Reads are
 * tolerant - a missing, corrupt or tampered file falls back to the group
 * defaults, and a never-share group can never read back as shared - while
 * writes are atomic (temp file + rename) through `../atomic`.
 *
 * The data root resolves lazily through `getPaths()` on first use, so this
 * module imports cleanly in tests; a resolver built with an explicit file
 * path never touches the profile at all.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFileSync } from '../atomic'
import { getPaths } from '../paths'
import {
  NeverShareScopeError,
  SCOPE_GROUPS,
  canShare,
  defaultScopeChoice,
  effectiveScope,
  isScopeChoice,
  isScopeGroupId,
  resolveScoped,
  type ScopeChoice,
  type ScopeGroupId
} from '@shared/engines/scope'
import type { EngineId } from '@shared/engines/schema'

/** The record as the resolver holds it: every group has a choice. */
export interface EngineScopeRecord {
  scopes: Record<ScopeGroupId, ScopeChoice>
  shared: Partial<Record<ScopeGroupId, unknown>>
}

/** The record before anyone chose anything: the owner-approved defaults. */
export function defaultScopeRecord(): EngineScopeRecord {
  const scopes = {} as Record<ScopeGroupId, ScopeChoice>
  for (const group of SCOPE_GROUPS) scopes[group.id] = defaultScopeChoice(group.id)
  return { scopes, shared: {} }
}

/**
 * Coerce anything read from disk into a safe record: unknown groups and
 * invalid choices are dropped, a never-share group is forced back to its
 * per-engine default, and a shared value stored for one is discarded.
 */
export function normalizeScopeRecord(raw: unknown): EngineScopeRecord {
  const record = defaultScopeRecord()
  if (!raw || typeof raw !== 'object') return record
  const stored = raw as { scopes?: unknown; shared?: unknown }

  if (stored.scopes && typeof stored.scopes === 'object') {
    for (const [key, value] of Object.entries(stored.scopes)) {
      if (!isScopeGroupId(key) || !isScopeChoice(value)) continue
      record.scopes[key] = effectiveScope(key, value)
    }
  }

  if (stored.shared && typeof stored.shared === 'object') {
    for (const [key, value] of Object.entries(stored.shared)) {
      if (!isScopeGroupId(key) || !canShare(key) || value === undefined) continue
      /* A shared value only means something while the group is shared. A value
       * left beside a personal/work choice is stale (or tampered) and would
       * otherwise come back the moment the group is shared again. */
      if (effectiveScope(key, record.scopes[key]) !== 'shared') continue
      record.shared[key] = value
    }
  }

  return record
}

/** Path segments of the record under the profile root. */
export const ENGINE_SCOPE_FILE = ['engines', 'scope.json'] as const

export class EngineScopeResolver {
  private readonly explicitFile: string | undefined
  private record: EngineScopeRecord | null = null

  constructor(explicitFile?: string) {
    this.explicitFile = explicitFile
  }

  /** Where the record lives. Resolved on first use, never at import time. */
  file(): string {
    return this.explicitFile ?? join(getPaths().root, ...ENGINE_SCOPE_FILE)
  }

  /** Read the record, tolerating a missing or corrupt file. */
  load(): EngineScopeRecord {
    let raw: unknown = null
    try {
      raw = JSON.parse(readFileSync(this.file(), 'utf8')) as unknown
    } catch {
      /* Missing or unreadable: raw stays null and the defaults are the honest answer. */
    }
    this.record = normalizeScopeRecord(raw)
    return this.record
  }

  /** The record in memory, read once from disk on first use. */
  current(): EngineScopeRecord {
    return this.record ?? this.load()
  }

  /** For tests and callers that need a fresh read after an external write. */
  reload(): EngineScopeRecord {
    this.record = null
    return this.load()
  }

  /** Validate, write atomically, and keep the written record in memory. */
  save(record: EngineScopeRecord): EngineScopeRecord {
    const next = normalizeScopeRecord(record)
    atomicWriteFileSync(this.file(), `${JSON.stringify(next, null, 2)}\n`)
    this.record = next
    return next
  }

  /** One group’s stored choice, already sanitized. */
  scopeOf(group: ScopeGroupId): ScopeChoice {
    return effectiveScope(group, this.current().scopes[group])
  }

  /** The value an engine should use for a group, from the persisted record. */
  valueFor<T>(group: ScopeGroupId, engineId: EngineId, engineValues: Record<EngineId, T>): T {
    const record = this.current()
    return resolveScoped(group, engineId, {
      scope: record.scopes[group],
      shared: record.shared[group] as T | undefined,
      personal: engineValues.personal,
      work: engineValues.work
    })
  }

  /**
   * Change one group’s scope. A never-share group is refused with a typed
   * error and nothing is written. Leaving "shared" drops the shared value;
   * the engine’s own value is the fallback from then on.
   */
  setScope(group: ScopeGroupId, scope: ScopeChoice): EngineScopeRecord {
    if (!canShare(group)) throw new NeverShareScopeError(group)
    const record = this.current()
    const shared = { ...record.shared }
    if (scope !== 'shared') delete shared[group]
    return this.save({ scopes: { ...record.scopes, [group]: scope }, shared })
  }

  /**
   * Flip a group to shared, seeding the one value from an engine’s current
   * values. This is what the UI calls after the operator confirms
   * "Apply <group> to both engines?".
   */
  seedSharedFrom<T>(
    group: ScopeGroupId,
    engineId: EngineId,
    values: Record<EngineId, T>
  ): EngineScopeRecord {
    if (!canShare(group)) throw new NeverShareScopeError(group)
    const record = this.current()
    return this.save({
      scopes: { ...record.scopes, [group]: 'shared' },
      shared: {
        ...record.shared,
        [group]: engineId === 'work' ? values.work : values.personal
      }
    })
  }
}

/** The process-wide resolver. Its file resolves lazily under the profile. */
export const engineScopes = new EngineScopeResolver()
