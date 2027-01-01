import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  MEMORY_SCHEMA_VERSION,
  MemoryIsolationError,
  PERSONAL_MEMORY_CATEGORIES,
  PERSONAL_MEMORY_DB_FILE,
  PERSONAL_SOURCE_PERMISSION,
  assertEngineMatch,
  buildFtsMatchExpression,
  clampLimit,
  clampOffset,
  computeSearchScore,
  deriveTitle,
  matchesAllTags,
  normalizeStringList,
  openIsolatedSqliteDb,
  parseMetadataJson,
  parseStringListJson,
  resolveExpiresAt,
  sanitizeMetadata,
  tokenizeQuery,
  type MemoryLayerInterface,
  type MemoryLayerStats,
  type MemoryQuery,
  type MemoryScope,
  type PersonalMemoryCategory,
  type PersonalMemoryEntry,
  type PersonalMemoryLayerOptions,
  type PersonalMemoryUpdateInput,
  type PersonalMemoryWriteInput,
  type PersonalSearchHit
} from './types'

interface PersonalRow {
  rowid: number
  id: string
  engine: 'personal'
  category: PersonalMemoryCategory
  title: string
  content: string
  tags_json: string
  tags_text: string
  emotional_tone: string | null
  context_tags_json: string
  context_tags_text: string
  user_editable: number
  source_permission: 'private-local'
  agent_id: string | null
  metadata_json: string
  created_at: string
  updated_at: string
  expires_at: string | null
}

function isPersonalCategory(value: unknown): value is PersonalMemoryCategory {
  return (
    typeof value === 'string' &&
    (PERSONAL_MEMORY_CATEGORIES as readonly string[]).includes(value)
  )
}

function rowToEntry(row: PersonalRow): PersonalMemoryEntry {
  return {
    id: row.id,
    engine: 'personal',
    category: row.category,
    title: row.title,
    content: row.content,
    tags: parseStringListJson(row.tags_json),
    emotionalTone: row.emotional_tone,
    contextTags: parseStringListJson(row.context_tags_json),
    userEditable: row.user_editable === 1,
    sourcePermission: PERSONAL_SOURCE_PERMISSION,
    agentId: row.agent_id,
    metadata: parseMetadataJson(row.metadata_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at
  }
}

/**
 * Isolated, local-first PersonalSpace memory layer backed by its own SQLite file
 * (`personal-memory.sqlite`). Stores only `private-local` entries with emotional
 * tone, context tags, user-editable facts, retention expiry, and FTS5 search.
 */
export class PersonalMemoryLayer
  implements MemoryLayerInterface<PersonalMemoryEntry, PersonalMemoryWriteInput, PersonalSearchHit>
{
  readonly engine = 'personal' as const
  readonly dbPath: string
  readonly inMemory: boolean

  private readonly db: Database.Database
  private readonly now: () => number
  private closed = false

  constructor(options: PersonalMemoryLayerOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    const useMemory = options.inMemory === true || options.dbPath === ':memory:'
    const targetPath = useMemory ? ':memory:' : (options.dbPath ?? PERSONAL_MEMORY_DB_FILE)
    const opened = openIsolatedSqliteDb({ dbPath: targetPath, inMemory: useMemory })
    this.db = opened.db
    this.dbPath = opened.resolvedPath
    this.inMemory = opened.inMemory
    this.migrate()
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new MemoryIsolationError('LAYER_CLOSED', 'PersonalMemoryLayer is closed.')
    }
  }

  private migrate(): void {
    const version = Number(this.db.pragma('user_version', { simple: true }) ?? 0)
    if (version >= MEMORY_SCHEMA_VERSION) return

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS personal_entries (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        engine TEXT NOT NULL CHECK (engine = 'personal'),
        category TEXT NOT NULL CHECK (category IN ('working', 'episodic', 'semantic', 'preference', 'document')),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        tags_text TEXT NOT NULL,
        emotional_tone TEXT,
        context_tags_json TEXT NOT NULL,
        context_tags_text TEXT NOT NULL,
        user_editable INTEGER NOT NULL DEFAULT 1 CHECK (user_editable IN (0, 1)),
        source_permission TEXT NOT NULL DEFAULT 'private-local' CHECK (source_permission = 'private-local'),
        agent_id TEXT,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_personal_category ON personal_entries(category);
      CREATE INDEX IF NOT EXISTS idx_personal_agent ON personal_entries(agent_id);
      CREATE INDEX IF NOT EXISTS idx_personal_expires ON personal_entries(expires_at);
      CREATE INDEX IF NOT EXISTS idx_personal_updated ON personal_entries(updated_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS personal_entries_fts USING fts5(
        title,
        content,
        tags_text,
        context_tags_text,
        emotional_tone,
        content='personal_entries',
        content_rowid='rowid',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS trg_personal_entries_ai
      AFTER INSERT ON personal_entries
      BEGIN
        INSERT INTO personal_entries_fts(rowid, title, content, tags_text, context_tags_text, emotional_tone)
        VALUES (new.rowid, new.title, new.content, new.tags_text, new.context_tags_text, COALESCE(new.emotional_tone, ''));
      END;

      CREATE TRIGGER IF NOT EXISTS trg_personal_entries_ad
      AFTER DELETE ON personal_entries
      BEGIN
        INSERT INTO personal_entries_fts(personal_entries_fts, rowid, title, content, tags_text, context_tags_text, emotional_tone)
        VALUES ('delete', old.rowid, old.title, old.content, old.tags_text, old.context_tags_text, COALESCE(old.emotional_tone, ''));
      END;

      CREATE TRIGGER IF NOT EXISTS trg_personal_entries_au
      AFTER UPDATE ON personal_entries
      BEGIN
        INSERT INTO personal_entries_fts(personal_entries_fts, rowid, title, content, tags_text, context_tags_text, emotional_tone)
        VALUES ('delete', old.rowid, old.title, old.content, old.tags_text, old.context_tags_text, COALESCE(old.emotional_tone, ''));
        INSERT INTO personal_entries_fts(rowid, title, content, tags_text, context_tags_text, emotional_tone)
        VALUES (new.rowid, new.title, new.content, new.tags_text, new.context_tags_text, COALESCE(new.emotional_tone, ''));
      END;

      PRAGMA user_version = ${MEMORY_SCHEMA_VERSION};
    `)
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }

  write(input: PersonalMemoryWriteInput): PersonalMemoryEntry {
    this.assertOpen()
    assertEngineMatch('personal', input.engine, 'PersonalMemoryLayer.write')

    if (
      input.sourcePermission !== undefined &&
      input.sourcePermission !== PERSONAL_SOURCE_PERMISSION
    ) {
      throw new MemoryIsolationError(
        'INVALID_PERMISSION',
        `PersonalSpace entries only allow sourcePermission "${PERSONAL_SOURCE_PERMISSION}", received "${String(input.sourcePermission)}".`
      )
    }
    if (!isPersonalCategory(input.category)) {
      throw new Error(`Invalid PersonalSpace memory category "${String(input.category)}".`)
    }
    const content = String(input.content ?? '').trim()
    if (!content) {
      throw new Error('PersonalSpace memory content must not be empty.')
    }

    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const id = input.id?.trim() || `pm_${randomUUID()}`
    const title = deriveTitle(input.title, content)
    const tags = normalizeStringList(input.tags)
    const contextTags = normalizeStringList(input.contextTags)
    const emotionalTone =
      typeof input.emotionalTone === 'string' && input.emotionalTone.trim()
        ? input.emotionalTone.trim().slice(0, 80)
        : null
    const userEditable = input.userEditable !== false ? 1 : 0
    const agentId =
      typeof input.agentId === 'string' && input.agentId.trim() ? input.agentId.trim() : null
    const metadata = sanitizeMetadata(input.metadata)
    const expiresAt = resolveExpiresAt(nowMs, input.ttlMs, input.expiresAt)

    const existing = this.db
      .prepare('SELECT rowid, user_editable, created_at FROM personal_entries WHERE id = ?')
      .get(id) as { rowid: number; user_editable: number; created_at: string } | undefined

    if (existing) {
      if (existing.user_editable === 0) {
        throw new MemoryIsolationError(
          'READ_ONLY_FACT',
          `PersonalSpace entry "${id}" is marked non-editable and cannot be modified.`
        )
      }
      this.db
        .prepare(
          `UPDATE personal_entries
           SET category = ?, title = ?, content = ?, tags_json = ?, tags_text = ?,
               emotional_tone = ?, context_tags_json = ?, context_tags_text = ?,
               user_editable = ?, source_permission = 'private-local', agent_id = ?,
               metadata_json = ?, updated_at = ?, expires_at = ?
           WHERE id = ?`
        )
        .run(
          input.category,
          title,
          content,
          JSON.stringify(tags),
          tags.join(' '),
          emotionalTone,
          JSON.stringify(contextTags),
          contextTags.join(' '),
          userEditable,
          agentId,
          JSON.stringify(metadata),
          nowIso,
          expiresAt,
          id
        )
    } else {
      this.db
        .prepare(
          `INSERT INTO personal_entries (
             id, engine, category, title, content, tags_json, tags_text,
             emotional_tone, context_tags_json, context_tags_text,
             user_editable, source_permission, agent_id, metadata_json,
             created_at, updated_at, expires_at
           ) VALUES (?, 'personal', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'private-local', ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.category,
          title,
          content,
          JSON.stringify(tags),
          tags.join(' '),
          emotionalTone,
          JSON.stringify(contextTags),
          contextTags.join(' '),
          userEditable,
          agentId,
          JSON.stringify(metadata),
          nowIso,
          nowIso,
          expiresAt
        )
    }

    const row = this.db
      .prepare('SELECT * FROM personal_entries WHERE id = ?')
      .get(id) as PersonalRow
    return rowToEntry(row)
  }

  update(input: PersonalMemoryUpdateInput): PersonalMemoryEntry {
    this.assertOpen()
    assertEngineMatch('personal', input.engine, 'PersonalMemoryLayer.update')

    const existing = this.db
      .prepare('SELECT * FROM personal_entries WHERE id = ?')
      .get(input.id) as PersonalRow | undefined
    if (!existing) {
      throw new Error(`PersonalSpace entry "${input.id}" not found.`)
    }
    if (existing.user_editable === 0) {
      throw new MemoryIsolationError(
        'READ_ONLY_FACT',
        `PersonalSpace entry "${input.id}" is marked non-editable and cannot be updated.`
      )
    }

    const nextCategory = input.category ?? existing.category
    if (!isPersonalCategory(nextCategory)) {
      throw new Error(`Invalid PersonalSpace memory category "${String(nextCategory)}".`)
    }
    const nextContent =
      input.content !== undefined ? String(input.content).trim() : existing.content
    if (!nextContent) {
      throw new Error('PersonalSpace memory content must not be empty.')
    }
    const nextTitle =
      input.title !== undefined ? deriveTitle(input.title, nextContent) : existing.title
    const nextTags =
      input.tags !== undefined ? normalizeStringList(input.tags) : parseStringListJson(existing.tags_json)
    const nextContextTags =
      input.contextTags !== undefined
        ? normalizeStringList(input.contextTags)
        : parseStringListJson(existing.context_tags_json)
    const nextEmotionalTone =
      input.emotionalTone === undefined
        ? existing.emotional_tone
        : typeof input.emotionalTone === 'string' && input.emotionalTone.trim()
          ? input.emotionalTone.trim().slice(0, 80)
          : null
    const nextMetadata =
      input.metadata !== undefined
        ? sanitizeMetadata(input.metadata)
        : parseMetadataJson(existing.metadata_json)
    const nowMs = this.now()
    const nextExpiresAt =
      input.ttlMs !== undefined || input.expiresAt !== undefined
        ? resolveExpiresAt(nowMs, input.ttlMs, input.expiresAt)
        : existing.expires_at

    this.db
      .prepare(
        `UPDATE personal_entries
         SET category = ?, title = ?, content = ?, tags_json = ?, tags_text = ?,
             emotional_tone = ?, context_tags_json = ?, context_tags_text = ?,
             metadata_json = ?, updated_at = ?, expires_at = ?
         WHERE id = ?`
      )
      .run(
        nextCategory,
        nextTitle,
        nextContent,
        JSON.stringify(nextTags),
        nextTags.join(' '),
        nextEmotionalTone,
        JSON.stringify(nextContextTags),
        nextContextTags.join(' '),
        JSON.stringify(nextMetadata),
        new Date(nowMs).toISOString(),
        nextExpiresAt,
        existing.id
      )

    const updated = this.db
      .prepare('SELECT * FROM personal_entries WHERE id = ?')
      .get(existing.id) as PersonalRow
    return rowToEntry(updated)
  }

  getById(id: string, scope: MemoryScope): PersonalMemoryEntry | null {
    this.assertOpen()
    assertEngineMatch('personal', scope.engine, 'PersonalMemoryLayer.getById')

    const clauses = ['id = ?']
    const params: unknown[] = [id]
    if (scope.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(scope.agentId.trim())
    }
    const row = this.db
      .prepare(`SELECT * FROM personal_entries WHERE ${clauses.join(' AND ')}`)
      .get(...params) as PersonalRow | undefined
    if (!row) return null
    if (row.expires_at !== null && row.expires_at <= this.nowIso()) return null
    return rowToEntry(row)
  }

  list(query: MemoryQuery): PersonalMemoryEntry[] {
    this.assertOpen()
    assertEngineMatch('personal', query.engine, 'PersonalMemoryLayer.list')

    const clauses: string[] = []
    const params: unknown[] = []
    if (!query.includeExpired) {
      clauses.push('(expires_at IS NULL OR expires_at > ?)')
      params.push(this.nowIso())
    }
    if (query.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(query.agentId.trim())
    }
    if (query.categories?.length) {
      const valid = query.categories.filter(isPersonalCategory)
      if (!valid.length) return []
      clauses.push(`category IN (${valid.map(() => '?').join(', ')})`)
      params.push(...valid)
    }
    if (query.emotionalTone?.trim()) {
      clauses.push('LOWER(emotional_tone) = LOWER(?)')
      params.push(query.emotionalTone.trim())
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM personal_entries ${where} ORDER BY updated_at DESC, id ASC`)
      .all(...params) as PersonalRow[]

    const filtered = rows
      .map(rowToEntry)
      .filter(
        (entry) =>
          matchesAllTags(entry.tags, query.tags) &&
          matchesAllTags(entry.contextTags, query.contextTags)
      )

    const offset = clampOffset(query.offset)
    const limit = clampLimit(query.limit)
    return filtered.slice(offset, offset + limit)
  }

  search(queryText: string, query: MemoryQuery): PersonalSearchHit[] {
    this.assertOpen()
    assertEngineMatch('personal', query.engine, 'PersonalMemoryLayer.search')

    const trimmed = String(queryText ?? '').trim()
    if (!trimmed) return []
    const tokens = tokenizeQuery(trimmed)
    if (!tokens.length) return []

    const clauses: string[] = ['personal_entries_fts MATCH ?']
    const params: unknown[] = [buildFtsMatchExpression(tokens)]
    if (!query.includeExpired) {
      clauses.push('(e.expires_at IS NULL OR e.expires_at > ?)')
      params.push(this.nowIso())
    }
    if (query.agentId?.trim()) {
      clauses.push('e.agent_id = ?')
      params.push(query.agentId.trim())
    }
    if (query.categories?.length) {
      const valid = query.categories.filter(isPersonalCategory)
      if (!valid.length) return []
      clauses.push(`e.category IN (${valid.map(() => '?').join(', ')})`)
      params.push(...valid)
    }
    if (query.emotionalTone?.trim()) {
      clauses.push('LOWER(e.emotional_tone) = LOWER(?)')
      params.push(query.emotionalTone.trim())
    }

    const rows = this.db
      .prepare(
        `SELECT e.*, bm25(personal_entries_fts, 4.0, 2.0, 3.0, 2.0, 1.5) AS rank
         FROM personal_entries_fts
         JOIN personal_entries e ON e.rowid = personal_entries_fts.rowid
         WHERE ${clauses.join(' AND ')}`
      )
      .all(...params) as Array<PersonalRow & { rank: number }>

    const hits: PersonalSearchHit[] = []
    for (const row of rows) {
      const entry = rowToEntry(row)
      if (!matchesAllTags(entry.tags, query.tags)) continue
      if (!matchesAllTags(entry.contextTags, query.contextTags)) continue
      const haystack = [
        entry.title,
        entry.content,
        entry.tags.join(' '),
        entry.contextTags.join(' '),
        entry.emotionalTone ?? ''
      ].join(' ')
      const { score, matchedTokens } = computeSearchScore(trimmed, tokens, haystack, row.rank)
      if (matchedTokens.length === 0) continue
      hits.push({ entry, score, matchedTokens })
    }

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      const updatedDiff = b.entry.updatedAt.localeCompare(a.entry.updatedAt)
      if (updatedDiff !== 0) return updatedDiff
      return a.entry.id.localeCompare(b.entry.id)
    })

    const offset = clampOffset(query.offset)
    const limit = clampLimit(query.limit, 25)
    return hits.slice(offset, offset + limit)
  }

  deleteById(id: string, scope: MemoryScope): boolean {
    this.assertOpen()
    assertEngineMatch('personal', scope.engine, 'PersonalMemoryLayer.deleteById')

    const clauses = ['id = ?']
    const params: unknown[] = [id]
    if (scope.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(scope.agentId.trim())
    }
    const res = this.db
      .prepare(`DELETE FROM personal_entries WHERE ${clauses.join(' AND ')}`)
      .run(...params)
    return Number(res.changes) > 0
  }

  deleteByCategory(category: PersonalMemoryCategory, scope: MemoryScope): number {
    this.assertOpen()
    assertEngineMatch('personal', scope.engine, 'PersonalMemoryLayer.deleteByCategory')
    if (!isPersonalCategory(category)) {
      throw new Error(`Invalid PersonalSpace memory category "${String(category)}".`)
    }

    const clauses = ['category = ?']
    const params: unknown[] = [category]
    if (scope.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(scope.agentId.trim())
    }
    const res = this.db
      .prepare(`DELETE FROM personal_entries WHERE ${clauses.join(' AND ')}`)
      .run(...params)
    return Number(res.changes)
  }

  pruneExpired(scope?: Partial<MemoryScope>): number {
    this.assertOpen()
    if (scope?.engine !== undefined) {
      assertEngineMatch('personal', scope.engine, 'PersonalMemoryLayer.pruneExpired')
    }

    const clauses = ['expires_at IS NOT NULL', 'expires_at <= ?']
    const params: unknown[] = [this.nowIso()]
    if (scope?.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(scope.agentId.trim())
    }
    const res = this.db
      .prepare(`DELETE FROM personal_entries WHERE ${clauses.join(' AND ')}`)
      .run(...params)
    return Number(res.changes)
  }

  stats(scope?: Partial<MemoryScope>): MemoryLayerStats {
    this.assertOpen()
    if (scope?.engine !== undefined) {
      assertEngineMatch('personal', scope.engine, 'PersonalMemoryLayer.stats')
    }

    const clauses: string[] = []
    const params: unknown[] = []
    if (scope?.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(scope.agentId.trim())
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const nowIso = this.nowIso()

    const totals = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN expires_at IS NOT NULL AND expires_at <= ? THEN 1 ELSE 0 END) AS expired,
           MIN(created_at) AS oldest,
           MAX(created_at) AS newest
         FROM personal_entries ${where}`
      )
      .get(nowIso, ...params) as {
      total: number
      expired: number | null
      oldest: string | null
      newest: string | null
    }

    const catRows = this.db
      .prepare(`SELECT category, COUNT(*) AS cnt FROM personal_entries ${where} GROUP BY category`)
      .all(...params) as Array<{ category: string; cnt: number }>

    const byCategory: Record<string, number> = {}
    for (const row of catRows) byCategory[row.category] = row.cnt

    const totalEntries = Number(totals.total ?? 0)
    const expiredEntries = Number(totals.expired ?? 0)
    const schemaVersion = Number(this.db.pragma('user_version', { simple: true }) ?? 0)

    return {
      engine: 'personal',
      dbPath: this.dbPath,
      inMemory: this.inMemory,
      schemaVersion,
      totalEntries,
      activeEntries: totalEntries - expiredEntries,
      expiredEntries,
      byCategory,
      oldestEntryAt: totals.oldest ?? null,
      newestEntryAt: totals.newest ?? null
    }
  }

  /**
   * Read the underlying SQLite journal mode (used by verification/diagnostics).
   */
  journalMode(): string {
    this.assertOpen()
    return String(this.db.pragma('journal_mode', { simple: true }))
  }

  close(): void {
    if (this.closed) return
    if (!this.inMemory) {
      try {
        this.db.pragma('wal_checkpoint(TRUNCATE)')
      } catch {
        // Ignore checkpoint error on close
      }
    }
    this.db.close()
    this.closed = true
  }
}
