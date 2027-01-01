import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  MEMORY_SCHEMA_VERSION,
  MemoryIsolationError,
  WORK_INHERITED_PERMISSIONS,
  WORK_MEMORY_CATEGORIES,
  WORK_MEMORY_DB_FILE,
  WORK_SOURCE_TYPES,
  assertEngineMatch,
  assertNoPersonalLeakToWork,
  buildFtsMatchExpression,
  buildSnippet,
  clampLimit,
  clampOffset,
  computeSearchScore,
  deriveTitle,
  matchesAllTags,
  normalizeStringList,
  openIsolatedSqliteDb,
  parseMetadataJson,
  parseStringListJson,
  requireNonEmptyString,
  resolveExpiresAt,
  sanitizeMetadata,
  tokenizeQuery,
  type MemoryLayerInterface,
  type MemoryLayerStats,
  type MemoryQuery,
  type MemoryScope,
  type WorkAuditLogEntry,
  type WorkAuditQuery,
  type WorkInheritedPermission,
  type WorkMemoryCategory,
  type WorkMemoryEntry,
  type WorkMemoryLayerOptions,
  type WorkMemoryWriteInput,
  type WorkSearchHit,
  type WorkSourceType
} from './types'

interface WorkRow {
  rowid: number
  id: string
  engine: 'work'
  category: WorkMemoryCategory
  tenant_id: string
  workspace_id: string
  agent_id: string
  project_id: string | null
  title: string
  content: string
  tags_json: string
  tags_text: string
  source_type: WorkSourceType
  source_ref: string
  inherited_permission: WorkInheritedPermission
  verified_at: string | null
  metadata_json: string
  created_at: string
  updated_at: string
  expires_at: string | null
}

interface AuditRow {
  seq: number
  id: string
  action: WorkAuditLogEntry['action']
  entry_id: string | null
  tenant_id: string
  workspace_id: string
  agent_id: string | null
  actor_id: string
  source_type: WorkSourceType | null
  source_ref: string | null
  detail: string
  created_at: string
}

function isWorkCategory(value: unknown): value is WorkMemoryCategory {
  return (
    typeof value === 'string' &&
    (WORK_MEMORY_CATEGORIES as readonly string[]).includes(value)
  )
}

function isWorkSourceType(value: unknown): value is WorkSourceType {
  return typeof value === 'string' && (WORK_SOURCE_TYPES as readonly string[]).includes(value)
}

function isWorkPermission(value: unknown): value is WorkInheritedPermission {
  return (
    typeof value === 'string' &&
    (WORK_INHERITED_PERMISSIONS as readonly string[]).includes(value)
  )
}

function rowToEntry(row: WorkRow): WorkMemoryEntry {
  return {
    id: row.id,
    engine: 'work',
    category: row.category,
    tenantId: row.tenant_id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    projectId: row.project_id,
    title: row.title,
    content: row.content,
    tags: parseStringListJson(row.tags_json),
    provenance: {
      sourceType: row.source_type,
      sourceRef: row.source_ref,
      inheritedPermission: row.inherited_permission,
      verifiedAt: row.verified_at
    },
    metadata: parseMetadataJson(row.metadata_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at
  }
}

function rowToAudit(row: AuditRow): WorkAuditLogEntry {
  return {
    seq: row.seq,
    id: row.id,
    action: row.action,
    entryId: row.entry_id,
    tenantId: row.tenant_id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    actorId: row.actor_id,
    sourceType: row.source_type,
    sourceRef: row.source_ref,
    detail: row.detail,
    createdAt: row.created_at
  }
}

function requireTenantWorkspace(scope: Partial<MemoryScope>, context: string): {
  tenantId: string
  workspaceId: string
} {
  const tenantId = requireNonEmptyString(scope.tenantId, `${context}.tenantId`)
  const workspaceId = requireNonEmptyString(scope.workspaceId, `${context}.workspaceId`)
  return { tenantId, workspaceId }
}

/**
 * Isolated operational/project WorkSpace memory layer backed by its own SQLite file
 * (`work-memory.sqlite`). Enforces strict tenant/workspace/engine isolation,
 * provenance tracking, citation-ready FTS5 search, TTL expiry, and an immutable
 * SQLite-trigger-protected audit log.
 */
export class WorkMemoryLayer
  implements MemoryLayerInterface<WorkMemoryEntry, WorkMemoryWriteInput, WorkSearchHit>
{
  readonly engine = 'work' as const
  readonly dbPath: string
  readonly inMemory: boolean

  private readonly db: Database.Database
  private readonly now: () => number
  private closed = false

  constructor(options: WorkMemoryLayerOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    const useMemory = options.inMemory === true || options.dbPath === ':memory:'
    const targetPath = useMemory ? ':memory:' : (options.dbPath ?? WORK_MEMORY_DB_FILE)
    const opened = openIsolatedSqliteDb({ dbPath: targetPath, inMemory: useMemory })
    this.db = opened.db
    this.dbPath = opened.resolvedPath
    this.inMemory = opened.inMemory
    this.migrate()
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new MemoryIsolationError('LAYER_CLOSED', 'WorkMemoryLayer is closed.')
    }
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString()
  }

  private migrate(): void {
    const version = Number(this.db.pragma('user_version', { simple: true }) ?? 0)
    if (version >= MEMORY_SCHEMA_VERSION) return

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS work_entries (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        engine TEXT NOT NULL CHECK (engine = 'work'),
        category TEXT NOT NULL CHECK (category IN ('working', 'episodic', 'semantic', 'decision', 'runbook', 'document', 'artifact')),
        tenant_id TEXT NOT NULL CHECK (length(trim(tenant_id)) > 0),
        workspace_id TEXT NOT NULL CHECK (length(trim(workspace_id)) > 0),
        agent_id TEXT NOT NULL CHECK (length(trim(agent_id)) > 0),
        project_id TEXT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        tags_text TEXT NOT NULL,
        source_type TEXT NOT NULL CHECK (length(trim(source_type)) > 0),
        source_ref TEXT NOT NULL CHECK (length(trim(source_ref)) > 0),
        inherited_permission TEXT NOT NULL CHECK (inherited_permission IN ('public', 'internal', 'confidential', 'restricted', 'workspace-member', 'owner-only')),
        verified_at TEXT,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_work_scope ON work_entries(tenant_id, workspace_id, agent_id);
      CREATE INDEX IF NOT EXISTS idx_work_project ON work_entries(tenant_id, workspace_id, project_id);
      CREATE INDEX IF NOT EXISTS idx_work_category ON work_entries(tenant_id, workspace_id, category);
      CREATE INDEX IF NOT EXISTS idx_work_provenance ON work_entries(tenant_id, workspace_id, source_type, inherited_permission);
      CREATE INDEX IF NOT EXISTS idx_work_expires ON work_entries(expires_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS work_entries_fts USING fts5(
        title,
        content,
        tags_text,
        source_ref,
        content='work_entries',
        content_rowid='rowid',
        tokenize='unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS trg_work_entries_ai
      AFTER INSERT ON work_entries
      BEGIN
        INSERT INTO work_entries_fts(rowid, title, content, tags_text, source_ref)
        VALUES (new.rowid, new.title, new.content, new.tags_text, new.source_ref);
      END;

      CREATE TRIGGER IF NOT EXISTS trg_work_entries_ad
      AFTER DELETE ON work_entries
      BEGIN
        INSERT INTO work_entries_fts(work_entries_fts, rowid, title, content, tags_text, source_ref)
        VALUES ('delete', old.rowid, old.title, old.content, old.tags_text, old.source_ref);
      END;

      CREATE TRIGGER IF NOT EXISTS trg_work_entries_au
      AFTER UPDATE ON work_entries
      BEGIN
        INSERT INTO work_entries_fts(work_entries_fts, rowid, title, content, tags_text, source_ref)
        VALUES ('delete', old.rowid, old.title, old.content, old.tags_text, old.source_ref);
        INSERT INTO work_entries_fts(rowid, title, content, tags_text, source_ref)
        VALUES (new.rowid, new.title, new.content, new.tags_text, new.source_ref);
      END;

      CREATE TABLE IF NOT EXISTS work_memory_audit_log (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        action TEXT NOT NULL CHECK (action IN ('write', 'update', 'delete', 'prune')),
        entry_id TEXT,
        tenant_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        agent_id TEXT,
        actor_id TEXT NOT NULL,
        source_type TEXT,
        source_ref TEXT,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_work_audit_scope ON work_memory_audit_log(tenant_id, workspace_id, seq);
      CREATE INDEX IF NOT EXISTS idx_work_audit_entry ON work_memory_audit_log(entry_id);

      CREATE TRIGGER IF NOT EXISTS trg_work_audit_no_update
      BEFORE UPDATE ON work_memory_audit_log
      BEGIN
        SELECT RAISE(ABORT, 'work_memory_audit_log is immutable: UPDATE forbidden');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_work_audit_no_delete
      BEFORE DELETE ON work_memory_audit_log
      BEGIN
        SELECT RAISE(ABORT, 'work_memory_audit_log is immutable: DELETE forbidden');
      END;

      PRAGMA user_version = ${MEMORY_SCHEMA_VERSION};
    `)
  }

  private appendAudit(entry: {
    action: WorkAuditLogEntry['action']
    entryId: string | null
    tenantId: string
    workspaceId: string
    agentId: string | null
    actorId: string
    sourceType: WorkSourceType | null
    sourceRef: string | null
    detail: string
    createdAt: string
  }): void {
    this.db
      .prepare(
        `INSERT INTO work_memory_audit_log (
           id, action, entry_id, tenant_id, workspace_id, agent_id,
           actor_id, source_type, source_ref, detail, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `waud_${randomUUID()}`,
        entry.action,
        entry.entryId,
        entry.tenantId,
        entry.workspaceId,
        entry.agentId,
        entry.actorId,
        entry.sourceType,
        entry.sourceRef,
        entry.detail.slice(0, 500),
        entry.createdAt
      )
  }

  write(input: WorkMemoryWriteInput): WorkMemoryEntry {
    this.assertOpen()
    assertEngineMatch('work', input.engine, 'WorkMemoryLayer.write')
    assertNoPersonalLeakToWork(input as unknown as Record<string, unknown>)

    const tenantId = requireNonEmptyString(input.tenantId, 'tenantId')
    const workspaceId = requireNonEmptyString(input.workspaceId, 'workspaceId')
    const agentId = requireNonEmptyString(input.agentId, 'agentId')
    const projectId =
      typeof input.projectId === 'string' && input.projectId.trim()
        ? input.projectId.trim()
        : null

    if (!isWorkCategory(input.category)) {
      throw new Error(`Invalid WorkSpace memory category "${String(input.category)}".`)
    }
    const content = String(input.content ?? '').trim()
    if (!content) {
      throw new Error('WorkSpace memory content must not be empty.')
    }
    if (!input.provenance || typeof input.provenance !== 'object') {
      throw new Error('WorkSpace memory provenance is required.')
    }
    if (!isWorkSourceType(input.provenance.sourceType)) {
      throw new Error(`Invalid WorkSpace provenance sourceType "${String(input.provenance.sourceType)}".`)
    }
    const sourceRef = requireNonEmptyString(input.provenance.sourceRef, 'provenance.sourceRef')
    if (!isWorkPermission(input.provenance.inheritedPermission)) {
      throw new MemoryIsolationError(
        'INVALID_PERMISSION',
        `Invalid WorkSpace inheritedPermission "${String(input.provenance.inheritedPermission)}".`
      )
    }

    let verifiedAt: string | null = null
    if (input.provenance.verifiedAt !== undefined && input.provenance.verifiedAt !== null) {
      const parsed = Date.parse(input.provenance.verifiedAt)
      if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid provenance.verifiedAt timestamp "${input.provenance.verifiedAt}".`)
      }
      verifiedAt = new Date(parsed).toISOString()
    }

    const nowMs = this.now()
    const nowIso = new Date(nowMs).toISOString()
    const id = input.id?.trim() || `wm_${randomUUID()}`
    const title = deriveTitle(input.title, content)
    const tags = normalizeStringList(input.tags)
    const metadata = sanitizeMetadata(input.metadata)
    const expiresAt = resolveExpiresAt(nowMs, input.ttlMs, input.expiresAt)
    const actorId = input.actorId?.trim() || agentId

    const txn = this.db.transaction((): WorkRow => {
      const existing = this.db
        .prepare('SELECT id, tenant_id, workspace_id FROM work_entries WHERE id = ?')
        .get(id) as { id: string; tenant_id: string; workspace_id: string } | undefined

      if (existing) {
        if (existing.tenant_id !== tenantId) {
          throw new MemoryIsolationError(
            'CROSS_TENANT_ACCESS',
            `Cannot overwrite WorkSpace entry "${id}" owned by a different tenant.`
          )
        }
        if (existing.workspace_id !== workspaceId) {
          throw new MemoryIsolationError(
            'CROSS_WORKSPACE_ACCESS',
            `Cannot overwrite WorkSpace entry "${id}" owned by a different workspace.`
          )
        }
        this.db
          .prepare(
            `UPDATE work_entries
             SET category = ?, agent_id = ?, project_id = ?, title = ?, content = ?,
                 tags_json = ?, tags_text = ?, source_type = ?, source_ref = ?,
                 inherited_permission = ?, verified_at = ?, metadata_json = ?,
                 updated_at = ?, expires_at = ?
             WHERE id = ? AND tenant_id = ? AND workspace_id = ?`
          )
          .run(
            input.category,
            agentId,
            projectId,
            title,
            content,
            JSON.stringify(tags),
            tags.join(' '),
            input.provenance.sourceType,
            sourceRef,
            input.provenance.inheritedPermission,
            verifiedAt,
            JSON.stringify(metadata),
            nowIso,
            expiresAt,
            id,
            tenantId,
            workspaceId
          )

        this.appendAudit({
          action: 'update',
          entryId: id,
          tenantId,
          workspaceId,
          agentId,
          actorId,
          sourceType: input.provenance.sourceType,
          sourceRef,
          detail: `Updated ${input.category} entry "${title}"`,
          createdAt: nowIso
        })
      } else {
        this.db
          .prepare(
            `INSERT INTO work_entries (
               id, engine, category, tenant_id, workspace_id, agent_id, project_id,
               title, content, tags_json, tags_text, source_type, source_ref,
               inherited_permission, verified_at, metadata_json,
               created_at, updated_at, expires_at
             ) VALUES (?, 'work', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            id,
            input.category,
            tenantId,
            workspaceId,
            agentId,
            projectId,
            title,
            content,
            JSON.stringify(tags),
            tags.join(' '),
            input.provenance.sourceType,
            sourceRef,
            input.provenance.inheritedPermission,
            verifiedAt,
            JSON.stringify(metadata),
            nowIso,
            nowIso,
            expiresAt
          )

        this.appendAudit({
          action: 'write',
          entryId: id,
          tenantId,
          workspaceId,
          agentId,
          actorId,
          sourceType: input.provenance.sourceType,
          sourceRef,
          detail: `Created ${input.category} entry "${title}"`,
          createdAt: nowIso
        })
      }

      return this.db
        .prepare('SELECT * FROM work_entries WHERE id = ? AND tenant_id = ? AND workspace_id = ?')
        .get(id, tenantId, workspaceId) as WorkRow
    })

    return rowToEntry(txn())
  }

  getById(id: string, scope: MemoryScope): WorkMemoryEntry | null {
    this.assertOpen()
    assertEngineMatch('work', scope.engine, 'WorkMemoryLayer.getById')
    const { tenantId, workspaceId } = requireTenantWorkspace(scope, 'WorkMemoryLayer.getById')

    const clauses = ['id = ?', 'tenant_id = ?', 'workspace_id = ?']
    const params: unknown[] = [id, tenantId, workspaceId]
    if (scope.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(scope.agentId.trim())
    }
    if (scope.projectId?.trim()) {
      clauses.push('project_id = ?')
      params.push(scope.projectId.trim())
    }

    const row = this.db
      .prepare(`SELECT * FROM work_entries WHERE ${clauses.join(' AND ')}`)
      .get(...params) as WorkRow | undefined
    if (!row) return null
    if (row.expires_at !== null && row.expires_at <= this.nowIso()) return null
    return rowToEntry(row)
  }

  list(query: MemoryQuery): WorkMemoryEntry[] {
    this.assertOpen()
    assertEngineMatch('work', query.engine, 'WorkMemoryLayer.list')
    const { tenantId, workspaceId } = requireTenantWorkspace(query, 'WorkMemoryLayer.list')

    const clauses = ['tenant_id = ?', 'workspace_id = ?']
    const params: unknown[] = [tenantId, workspaceId]

    if (!query.includeExpired) {
      clauses.push('(expires_at IS NULL OR expires_at > ?)')
      params.push(this.nowIso())
    }
    if (query.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(query.agentId.trim())
    }
    if (query.projectId?.trim()) {
      clauses.push('project_id = ?')
      params.push(query.projectId.trim())
    }
    if (query.categories?.length) {
      const valid = query.categories.filter(isWorkCategory)
      if (!valid.length) return []
      clauses.push(`category IN (${valid.map(() => '?').join(', ')})`)
      params.push(...valid)
    }
    if (query.sourceType !== undefined) {
      if (!isWorkSourceType(query.sourceType)) return []
      clauses.push('source_type = ?')
      params.push(query.sourceType)
    }
    if (query.inheritedPermission !== undefined) {
      if (!isWorkPermission(query.inheritedPermission)) {
        throw new MemoryIsolationError(
          'INVALID_PERMISSION',
          `Invalid WorkSpace inheritedPermission filter "${String(query.inheritedPermission)}".`
        )
      }
      clauses.push('inherited_permission = ?')
      params.push(query.inheritedPermission)
    }
    if (query.verifiedOnly) {
      clauses.push('verified_at IS NOT NULL')
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM work_entries WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC, id ASC`
      )
      .all(...params) as WorkRow[]

    const filtered = rows
      .map(rowToEntry)
      .filter((entry) => matchesAllTags(entry.tags, query.tags))

    const offset = clampOffset(query.offset)
    const limit = clampLimit(query.limit)
    return filtered.slice(offset, offset + limit)
  }

  search(queryText: string, query: MemoryQuery): WorkSearchHit[] {
    this.assertOpen()
    assertEngineMatch('work', query.engine, 'WorkMemoryLayer.search')
    const { tenantId, workspaceId } = requireTenantWorkspace(query, 'WorkMemoryLayer.search')

    const trimmed = String(queryText ?? '').trim()
    if (!trimmed) return []
    const tokens = tokenizeQuery(trimmed)
    if (!tokens.length) return []

    const clauses = [
      'work_entries_fts MATCH ?',
      'e.tenant_id = ?',
      'e.workspace_id = ?'
    ]
    const params: unknown[] = [buildFtsMatchExpression(tokens), tenantId, workspaceId]

    if (!query.includeExpired) {
      clauses.push('(e.expires_at IS NULL OR e.expires_at > ?)')
      params.push(this.nowIso())
    }
    if (query.agentId?.trim()) {
      clauses.push('e.agent_id = ?')
      params.push(query.agentId.trim())
    }
    if (query.projectId?.trim()) {
      clauses.push('e.project_id = ?')
      params.push(query.projectId.trim())
    }
    if (query.categories?.length) {
      const valid = query.categories.filter(isWorkCategory)
      if (!valid.length) return []
      clauses.push(`e.category IN (${valid.map(() => '?').join(', ')})`)
      params.push(...valid)
    }
    if (query.sourceType !== undefined) {
      if (!isWorkSourceType(query.sourceType)) return []
      clauses.push('e.source_type = ?')
      params.push(query.sourceType)
    }
    if (query.inheritedPermission !== undefined) {
      if (!isWorkPermission(query.inheritedPermission)) {
        throw new MemoryIsolationError(
          'INVALID_PERMISSION',
          `Invalid WorkSpace inheritedPermission filter "${String(query.inheritedPermission)}".`
        )
      }
      clauses.push('e.inherited_permission = ?')
      params.push(query.inheritedPermission)
    }
    if (query.verifiedOnly) {
      clauses.push('e.verified_at IS NOT NULL')
    }

    const rows = this.db
      .prepare(
        `SELECT e.*, bm25(work_entries_fts, 4.0, 2.0, 3.0, 1.5) AS rank
         FROM work_entries_fts
         JOIN work_entries e ON e.rowid = work_entries_fts.rowid
         WHERE ${clauses.join(' AND ')}`
      )
      .all(...params) as Array<WorkRow & { rank: number }>

    const hits: WorkSearchHit[] = []
    for (const row of rows) {
      const entry = rowToEntry(row)
      if (!matchesAllTags(entry.tags, query.tags)) continue
      const haystack = [
        entry.title,
        entry.content,
        entry.tags.join(' '),
        entry.provenance.sourceRef
      ].join(' ')
      const { score, matchedTokens } = computeSearchScore(trimmed, tokens, haystack, row.rank)
      if (matchedTokens.length === 0) continue
      hits.push({
        entry,
        score,
        matchedTokens,
        citation: {
          entryId: entry.id,
          title: entry.title,
          sourceType: entry.provenance.sourceType,
          sourceRef: entry.provenance.sourceRef,
          inheritedPermission: entry.provenance.inheritedPermission,
          verifiedAt: entry.provenance.verifiedAt,
          tenantId: entry.tenantId,
          workspaceId: entry.workspaceId,
          agentId: entry.agentId,
          projectId: entry.projectId,
          snippet: buildSnippet(entry.content, matchedTokens)
        }
      })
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

  deleteById(id: string, scope: MemoryScope, actorId?: string): boolean {
    this.assertOpen()
    assertEngineMatch('work', scope.engine, 'WorkMemoryLayer.deleteById')
    const { tenantId, workspaceId } = requireTenantWorkspace(scope, 'WorkMemoryLayer.deleteById')

    const txn = this.db.transaction((): boolean => {
      const clauses = ['id = ?', 'tenant_id = ?', 'workspace_id = ?']
      const params: unknown[] = [id, tenantId, workspaceId]
      if (scope.agentId?.trim()) {
        clauses.push('agent_id = ?')
        params.push(scope.agentId.trim())
      }
      if (scope.projectId?.trim()) {
        clauses.push('project_id = ?')
        params.push(scope.projectId.trim())
      }

      const existing = this.db
        .prepare(`SELECT id, agent_id, source_type, source_ref, title FROM work_entries WHERE ${clauses.join(' AND ')}`)
        .get(...params) as
        | {
            id: string
            agent_id: string
            source_type: WorkSourceType
            source_ref: string
            title: string
          }
        | undefined

      if (!existing) return false

      const res = this.db
        .prepare(`DELETE FROM work_entries WHERE id = ? AND tenant_id = ? AND workspace_id = ?`)
        .run(existing.id, tenantId, workspaceId)
      if (Number(res.changes) === 0) return false

      this.appendAudit({
        action: 'delete',
        entryId: existing.id,
        tenantId,
        workspaceId,
        agentId: existing.agent_id,
        actorId: actorId?.trim() || scope.agentId?.trim() || existing.agent_id,
        sourceType: existing.source_type,
        sourceRef: existing.source_ref,
        detail: `Deleted entry "${existing.title}"`,
        createdAt: this.nowIso()
      })
      return true
    })

    return txn()
  }

  pruneExpired(scope?: Partial<MemoryScope>, actorId = 'system:ttl-pruner'): number {
    this.assertOpen()
    if (scope?.engine !== undefined) {
      assertEngineMatch('work', scope.engine, 'WorkMemoryLayer.pruneExpired')
    }
    if (scope && (scope.tenantId !== undefined || scope.workspaceId !== undefined)) {
      requireTenantWorkspace(scope, 'WorkMemoryLayer.pruneExpired')
    }

    const nowIso = this.nowIso()
    const txn = this.db.transaction((): number => {
      const clauses = ['expires_at IS NOT NULL', 'expires_at <= ?']
      const params: unknown[] = [nowIso]
      if (scope?.tenantId?.trim() && scope?.workspaceId?.trim()) {
        clauses.push('tenant_id = ?', 'workspace_id = ?')
        params.push(scope.tenantId.trim(), scope.workspaceId.trim())
      }
      if (scope?.agentId?.trim()) {
        clauses.push('agent_id = ?')
        params.push(scope.agentId.trim())
      }
      if (scope?.projectId?.trim()) {
        clauses.push('project_id = ?')
        params.push(scope.projectId.trim())
      }

      const expiredRows = this.db
        .prepare(
          `SELECT id, tenant_id, workspace_id, agent_id, source_type, source_ref
           FROM work_entries WHERE ${clauses.join(' AND ')}`
        )
        .all(...params) as Array<{
        id: string
        tenant_id: string
        workspace_id: string
        agent_id: string
        source_type: WorkSourceType
        source_ref: string
      }>

      if (!expiredRows.length) return 0

      const del = this.db.prepare(
        'DELETE FROM work_entries WHERE id = ? AND tenant_id = ? AND workspace_id = ?'
      )
      for (const row of expiredRows) {
        del.run(row.id, row.tenant_id, row.workspace_id)
        this.appendAudit({
          action: 'prune',
          entryId: row.id,
          tenantId: row.tenant_id,
          workspaceId: row.workspace_id,
          agentId: row.agent_id,
          actorId,
          sourceType: row.source_type,
          sourceRef: row.source_ref,
          detail: 'Pruned expired TTL entry',
          createdAt: nowIso
        })
      }
      return expiredRows.length
    })

    return txn()
  }

  getAuditLog(query: WorkAuditQuery): WorkAuditLogEntry[] {
    this.assertOpen()
    assertEngineMatch('work', query.engine, 'WorkMemoryLayer.getAuditLog')
    const { tenantId, workspaceId } = requireTenantWorkspace(query, 'WorkMemoryLayer.getAuditLog')

    const clauses = ['tenant_id = ?', 'workspace_id = ?']
    const params: unknown[] = [tenantId, workspaceId]
    if (query.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(query.agentId.trim())
    }
    if (query.entryId?.trim()) {
      clauses.push('entry_id = ?')
      params.push(query.entryId.trim())
    }
    if (query.action) {
      clauses.push('action = ?')
      params.push(query.action)
    }

    const limit = clampLimit(query.limit, 100, 1000)
    params.push(limit)
    const rows = this.db
      .prepare(
        `SELECT * FROM work_memory_audit_log
         WHERE ${clauses.join(' AND ')}
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(...params) as AuditRow[]
    return rows.map(rowToAudit)
  }

  stats(scope?: Partial<MemoryScope>): MemoryLayerStats {
    this.assertOpen()
    if (scope?.engine !== undefined) {
      assertEngineMatch('work', scope.engine, 'WorkMemoryLayer.stats')
    }
    if (scope && (scope.tenantId !== undefined || scope.workspaceId !== undefined)) {
      requireTenantWorkspace(scope, 'WorkMemoryLayer.stats')
    }

    const clauses: string[] = []
    const params: unknown[] = []
    const auditClauses: string[] = []
    const auditParams: unknown[] = []

    if (scope?.tenantId?.trim() && scope?.workspaceId?.trim()) {
      clauses.push('tenant_id = ?', 'workspace_id = ?')
      params.push(scope.tenantId.trim(), scope.workspaceId.trim())
      auditClauses.push('tenant_id = ?', 'workspace_id = ?')
      auditParams.push(scope.tenantId.trim(), scope.workspaceId.trim())
    }
    if (scope?.agentId?.trim()) {
      clauses.push('agent_id = ?')
      params.push(scope.agentId.trim())
      auditClauses.push('agent_id = ?')
      auditParams.push(scope.agentId.trim())
    }
    if (scope?.projectId?.trim()) {
      clauses.push('project_id = ?')
      params.push(scope.projectId.trim())
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const auditWhere = auditClauses.length ? `WHERE ${auditClauses.join(' AND ')}` : ''
    const nowIso = this.nowIso()

    const totals = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN expires_at IS NOT NULL AND expires_at <= ? THEN 1 ELSE 0 END) AS expired,
           MIN(created_at) AS oldest,
           MAX(created_at) AS newest
         FROM work_entries ${where}`
      )
      .get(nowIso, ...params) as {
      total: number
      expired: number | null
      oldest: string | null
      newest: string | null
    }

    const auditCountRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM work_memory_audit_log ${auditWhere}`)
      .get(...auditParams) as { cnt: number }

    const catRows = this.db
      .prepare(`SELECT category, COUNT(*) AS cnt FROM work_entries ${where} GROUP BY category`)
      .all(...params) as Array<{ category: string; cnt: number }>

    const byCategory: Record<string, number> = {}
    for (const row of catRows) byCategory[row.category] = row.cnt

    const totalEntries = Number(totals.total ?? 0)
    const expiredEntries = Number(totals.expired ?? 0)
    const schemaVersion = Number(this.db.pragma('user_version', { simple: true }) ?? 0)

    return {
      engine: 'work',
      dbPath: this.dbPath,
      inMemory: this.inMemory,
      schemaVersion,
      totalEntries,
      activeEntries: totalEntries - expiredEntries,
      expiredEntries,
      byCategory,
      auditLogCount: Number(auditCountRow.cnt ?? 0),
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
