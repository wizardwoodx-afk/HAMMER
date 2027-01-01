import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import Database from 'better-sqlite3'
import type { PersonalMemoryLayer } from './personalMemory'
import type { WorkMemoryLayer } from './workMemory'

export type MemoryEngineId = 'personal' | 'work'

export const MEMORY_SCHEMA_VERSION = 1
export const PERSONAL_MEMORY_DB_FILE = 'personal-memory.sqlite'
export const WORK_MEMORY_DB_FILE = 'work-memory.sqlite'

export const PERSONAL_MEMORY_CATEGORIES = [
  'working',
  'episodic',
  'semantic',
  'preference',
  'document'
] as const
export type PersonalMemoryCategory = (typeof PERSONAL_MEMORY_CATEGORIES)[number]

export const WORK_MEMORY_CATEGORIES = [
  'working',
  'episodic',
  'semantic',
  'decision',
  'runbook',
  'document',
  'artifact'
] as const
export type WorkMemoryCategory = (typeof WORK_MEMORY_CATEGORIES)[number]

export type MemoryCategory = PersonalMemoryCategory | WorkMemoryCategory

export const PERSONAL_SOURCE_PERMISSION = 'private-local' as const
export type PersonalSourcePermission = typeof PERSONAL_SOURCE_PERMISSION

export const WORK_SOURCE_TYPES = [
  'user',
  'tool',
  'document',
  'web',
  'agent',
  'code',
  'ticket',
  'meeting',
  'api'
] as const
export type WorkSourceType = (typeof WORK_SOURCE_TYPES)[number]

export const WORK_INHERITED_PERMISSIONS = [
  'public',
  'internal',
  'confidential',
  'restricted',
  'workspace-member',
  'owner-only'
] as const
export type WorkInheritedPermission = (typeof WORK_INHERITED_PERMISSIONS)[number]

export interface MemoryScope {
  engine: MemoryEngineId
  tenantId?: string
  workspaceId?: string
  agentId?: string
  projectId?: string
}

export interface WorkProvenance {
  sourceType: WorkSourceType
  sourceRef: string
  inheritedPermission: WorkInheritedPermission
  verifiedAt: string | null
}

export interface PersonalMemoryEntry {
  id: string
  engine: 'personal'
  category: PersonalMemoryCategory
  title: string
  content: string
  tags: string[]
  emotionalTone: string | null
  contextTags: string[]
  userEditable: boolean
  sourcePermission: PersonalSourcePermission
  agentId: string | null
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
  expiresAt: string | null
}

export interface WorkMemoryEntry {
  id: string
  engine: 'work'
  category: WorkMemoryCategory
  tenantId: string
  workspaceId: string
  agentId: string
  projectId: string | null
  title: string
  content: string
  tags: string[]
  provenance: WorkProvenance
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
  expiresAt: string | null
}

export type MemoryEntry = PersonalMemoryEntry | WorkMemoryEntry

export interface PersonalMemoryWriteInput {
  engine: 'personal'
  id?: string
  category: PersonalMemoryCategory
  title?: string
  content: string
  tags?: string[]
  emotionalTone?: string | null
  contextTags?: string[]
  userEditable?: boolean
  sourcePermission?: PersonalSourcePermission
  agentId?: string | null
  metadata?: Record<string, unknown>
  ttlMs?: number | null
  expiresAt?: string | null
}

export interface PersonalMemoryUpdateInput {
  engine: 'personal'
  id: string
  category?: PersonalMemoryCategory
  title?: string
  content?: string
  tags?: string[]
  emotionalTone?: string | null
  contextTags?: string[]
  metadata?: Record<string, unknown>
  ttlMs?: number | null
  expiresAt?: string | null
}

export interface WorkMemoryWriteInput {
  engine: 'work'
  id?: string
  category: WorkMemoryCategory
  tenantId: string
  workspaceId: string
  agentId: string
  projectId?: string | null
  title?: string
  content: string
  tags?: string[]
  provenance: {
    sourceType: WorkSourceType
    sourceRef: string
    inheritedPermission: WorkInheritedPermission
    verifiedAt?: string | null
  }
  metadata?: Record<string, unknown>
  ttlMs?: number | null
  expiresAt?: string | null
  actorId?: string
}

export type MemoryWriteInput = PersonalMemoryWriteInput | WorkMemoryWriteInput

export interface MemoryQuery {
  engine: MemoryEngineId
  tenantId?: string
  workspaceId?: string
  agentId?: string
  projectId?: string
  categories?: MemoryCategory[]
  tags?: string[]
  contextTags?: string[]
  emotionalTone?: string
  sourceType?: WorkSourceType
  inheritedPermission?: WorkInheritedPermission
  verifiedOnly?: boolean
  includeExpired?: boolean
  limit?: number
  offset?: number
  text?: string
}

export interface PersonalSearchHit {
  entry: PersonalMemoryEntry
  score: number
  matchedTokens: string[]
}

export interface WorkCitation {
  entryId: string
  title: string
  sourceType: WorkSourceType
  sourceRef: string
  inheritedPermission: WorkInheritedPermission
  verifiedAt: string | null
  tenantId: string
  workspaceId: string
  agentId: string
  projectId: string | null
  snippet: string
}

export interface WorkSearchHit {
  entry: WorkMemoryEntry
  score: number
  matchedTokens: string[]
  citation: WorkCitation
}

export type MemorySearchHit = PersonalSearchHit | WorkSearchHit

export interface WorkAuditLogEntry {
  seq: number
  id: string
  action: 'write' | 'update' | 'delete' | 'prune'
  entryId: string | null
  tenantId: string
  workspaceId: string
  agentId: string | null
  actorId: string
  sourceType: WorkSourceType | null
  sourceRef: string | null
  detail: string
  createdAt: string
}

export interface WorkAuditQuery {
  engine: 'work'
  tenantId: string
  workspaceId: string
  agentId?: string
  entryId?: string
  action?: WorkAuditLogEntry['action']
  limit?: number
}

export interface MemoryLayerStats {
  engine: MemoryEngineId
  dbPath: string
  inMemory: boolean
  schemaVersion: number
  totalEntries: number
  activeEntries: number
  expiredEntries: number
  byCategory: Record<string, number>
  auditLogCount?: number
  oldestEntryAt: string | null
  newestEntryAt: string | null
}

export interface MemoryLayerOptions {
  dbPath?: string
  inMemory?: boolean
  now?: () => number
}

export type PersonalMemoryLayerOptions = MemoryLayerOptions
export type WorkMemoryLayerOptions = MemoryLayerOptions

export interface MemoryEngineRouterOptions {
  baseDir?: string
  personalDbPath?: string
  workDbPath?: string
  inMemory?: boolean
  now?: () => number
}

export interface MemoryLayerInterface<
  TEntry extends MemoryEntry = MemoryEntry,
  TWrite extends MemoryWriteInput = MemoryWriteInput,
  THit extends MemorySearchHit = MemorySearchHit
> {
  readonly engine: MemoryEngineId
  readonly dbPath: string
  readonly inMemory: boolean
  write(input: TWrite): TEntry
  getById(id: string, scope: MemoryScope): TEntry | null
  list(query: MemoryQuery): TEntry[]
  search(queryText: string, query: MemoryQuery): THit[]
  deleteById(id: string, scope: MemoryScope, actorId?: string): boolean
  pruneExpired(scope?: Partial<MemoryScope>): number
  stats(scope?: Partial<MemoryScope>): MemoryLayerStats
  close(): void
}

export interface MemoryEngineRouter {
  getMemoryLayer(engine: 'personal'): PersonalMemoryLayer
  getMemoryLayer(engine: 'work'): WorkMemoryLayer
  getMemoryLayer(engine: MemoryEngineId): MemoryLayerInterface
  assertScope(engine: MemoryEngineId, scope: MemoryScope): void
  list(query: MemoryQuery): MemoryEntry[]
  write(input: MemoryWriteInput): MemoryEntry
  search(queryText: string, query: MemoryQuery): MemorySearchHit[]
  deleteById(id: string, scope: MemoryScope, actorId?: string): boolean
  stats(engine: MemoryEngineId, scope?: Partial<MemoryScope>): MemoryLayerStats
  pruneExpired(engine?: MemoryEngineId): { personal: number; work: number }
  closeAll(): void
}

export type MemoryIsolationErrorCode =
  | 'CROSS_ENGINE_ACCESS'
  | 'CROSS_WORKSPACE_ACCESS'
  | 'CROSS_TENANT_ACCESS'
  | 'MISSING_SCOPE'
  | 'EXPORT_FORBIDDEN'
  | 'INVALID_PERMISSION'
  | 'READ_ONLY_FACT'
  | 'IMMUTABLE_AUDIT_LOG'
  | 'LAYER_CLOSED'

export class MemoryIsolationError extends Error {
  readonly code: MemoryIsolationErrorCode

  constructor(code: MemoryIsolationErrorCode, message: string) {
    super(message)
    this.name = 'MemoryIsolationError'
    this.code = code
  }
}

export function isMemoryEngineId(value: unknown): value is MemoryEngineId {
  return value === 'personal' || value === 'work'
}

export function assertEngineMatch(expected: MemoryEngineId, actual: unknown, context: string): void {
  if (actual !== expected) {
    throw new MemoryIsolationError(
      'CROSS_ENGINE_ACCESS',
      `${context}: expected engine "${expected}", received "${String(actual)}".`
    )
  }
}

export function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new MemoryIsolationError('MISSING_SCOPE', `Missing required field "${field}".`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new MemoryIsolationError('MISSING_SCOPE', `Field "${field}" must not be empty.`)
  }
  return trimmed
}

export function normalizeStringList(values: unknown, maxItems = 32, maxLength = 120): string[] {
  if (!Array.isArray(values)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of values) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().slice(0, maxLength)
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
    if (out.length >= maxItems) break
  }
  return out
}

export function parseStringListJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

export function sanitizeMetadata(metadata: unknown): Record<string, unknown> {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {}
  return JSON.parse(JSON.stringify(metadata)) as Record<string, unknown>
}

export function parseMetadataJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return {}
  } catch {
    return {}
  }
}

export function deriveTitle(title: string | undefined, content: string): string {
  const trimmed = (title ?? '').trim()
  if (trimmed) return trimmed.slice(0, 200)
  const firstLine = content.trim().split(/\r?\n/)[0] ?? ''
  return firstLine.slice(0, 120) || 'Untitled memory'
}

export function resolveExpiresAt(
  nowMs: number,
  ttlMs?: number | null,
  expiresAt?: string | null
): string | null {
  if (expiresAt !== undefined && expiresAt !== null) {
    const trimmed = expiresAt.trim()
    if (!trimmed) return null
    const parsed = Date.parse(trimmed)
    if (!Number.isFinite(parsed)) {
      throw new Error(`Invalid expiresAt timestamp "${expiresAt}".`)
    }
    return new Date(parsed).toISOString()
  }
  if (ttlMs !== undefined && ttlMs !== null) {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs < 0) {
      throw new Error(`Invalid ttlMs value "${String(ttlMs)}". Expected a non-negative finite number.`)
    }
    return new Date(nowMs + ttlMs).toISOString()
  }
  return null
}

export function clampLimit(limit: number | undefined, defaultLimit = 50, maxLimit = 500): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return defaultLimit
  return Math.max(1, Math.min(maxLimit, Math.floor(limit)))
}

export function clampOffset(offset: number | undefined): number {
  if (typeof offset !== 'number' || !Number.isFinite(offset)) return 0
  return Math.max(0, Math.floor(offset))
}

export function tokenizeQuery(text: string): string[] {
  const matches = String(text ?? '')
    .toLowerCase()
    .match(/[\p{L}\p{N}_]+/gu)
  if (!matches) return []
  const seen = new Set<string>()
  const tokens: string[] = []
  for (const raw of matches) {
    if (!raw || seen.has(raw)) continue
    seen.add(raw)
    tokens.push(raw)
    if (tokens.length >= 24) break
  }
  return tokens
}

export function buildFtsMatchExpression(tokens: string[]): string {
  return tokens.map((token) => `"${token}"*`).join(' OR ')
}

export function computeSearchScore(
  queryText: string,
  queryTokens: string[],
  haystack: string,
  rawBm25: number
): { score: number; matchedTokens: string[] } {
  const lowerHaystack = haystack.toLowerCase()
  const haystackTokens = new Set(tokenizeQuery(lowerHaystack))
  const matchedTokens = queryTokens.filter(
    (token) =>
      haystackTokens.has(token) ||
      [...haystackTokens].some((candidate) => candidate.startsWith(token))
  )
  const coverage = queryTokens.length > 0 ? matchedTokens.length / queryTokens.length : 0
  const bm25Magnitude = Math.max(0, -rawBm25)
  const bm25Norm = bm25Magnitude / (bm25Magnitude + 1)
  const normalizedQuery = queryText.trim().toLowerCase().replace(/\s+/g, ' ')
  const phraseBoost = normalizedQuery.length >= 3 && lowerHaystack.includes(normalizedQuery) ? 0.15 : 0
  const score = Math.min(1, Number((0.45 * bm25Norm + 0.45 * coverage + phraseBoost).toFixed(4)))
  return { score, matchedTokens }
}

export function buildSnippet(content: string, queryTokens: string[], maxLen = 220): string {
  const compact = content.replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLen) return compact
  const lower = compact.toLowerCase()
  let firstIdx = -1
  for (const token of queryTokens) {
    const idx = lower.indexOf(token)
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx
    }
  }
  if (firstIdx <= Math.floor(maxLen / 3)) {
    return `${compact.slice(0, maxLen - 1).trimEnd()}…`
  }
  const start = Math.max(0, firstIdx - Math.floor(maxLen / 3))
  const end = Math.min(compact.length, start + maxLen - 2)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < compact.length ? '…' : ''
  return `${prefix}${compact.slice(start, end).trim()}${suffix}`
}

export function matchesAllTags(entryTags: string[], requestedTags: string[] | undefined): boolean {
  if (!requestedTags?.length) return true
  const lower = new Set(entryTags.map((t) => t.toLowerCase()))
  return requestedTags.every((t) => lower.has(t.trim().toLowerCase()))
}

export function openIsolatedSqliteDb(options: {
  dbPath: string
  inMemory: boolean
}): { db: Database.Database; resolvedPath: string; inMemory: boolean } {
  const isMemory = options.inMemory || options.dbPath === ':memory:'
  const resolvedPath = isMemory ? ':memory:' : resolve(options.dbPath)
  if (!isMemory) {
    mkdirSync(dirname(resolvedPath), { recursive: true })
  }
  const db = new Database(resolvedPath)
  if (!isMemory) {
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = FULL')
    db.pragma('busy_timeout = 5000')
  }
  db.pragma('foreign_keys = ON')
  return { db, resolvedPath, inMemory: isMemory }
}

export function assertNoPersonalLeakToWork(input: Record<string, unknown>): void {
  if (input.sourcePermission === PERSONAL_SOURCE_PERMISSION) {
    throw new MemoryIsolationError(
      'EXPORT_FORBIDDEN',
      'PersonalSpace private-local memory cannot be exported or written into WorkSpace memory.'
    )
  }
  const metadata = input.metadata
  if (
    metadata &&
    typeof metadata === 'object' &&
    !Array.isArray(metadata) &&
    (metadata as Record<string, unknown>).sourcePermission === PERSONAL_SOURCE_PERMISSION
  ) {
    throw new MemoryIsolationError(
      'EXPORT_FORBIDDEN',
      'Entries carrying private-local sourcePermission metadata cannot enter WorkSpace memory.'
    )
  }
  const provenance = input.provenance
  if (provenance && typeof provenance === 'object' && !Array.isArray(provenance)) {
    const prov = provenance as Record<string, unknown>
    if (
      prov.inheritedPermission === PERSONAL_SOURCE_PERMISSION ||
      prov.sourceType === 'personal'
    ) {
      throw new MemoryIsolationError(
        'EXPORT_FORBIDDEN',
        'PersonalSpace provenance cannot be imported into WorkSpace memory.'
      )
    }
  }
}
