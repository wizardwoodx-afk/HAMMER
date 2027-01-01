import { app, dialog } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, promises as fs, copyFileSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { spawnSync } from 'node:child_process'
import { passportManager } from '../../sphragis/passport'
import { memoryService } from '../memory'
import { resolveSafePath } from '../../security'
import { runMigrations } from './migrations'
import type {
  CorpusSource,
  EvidenceCitation,
  EvidenceVerificationResult,
  SpineDelta,
  SpineEntry,
  SpineSearchResult,
  ContextSpineStatus,
  ContextSourcePolicy,
  ContextSpineIndexOptions,
  SensitiveCorpusSource
} from './types'

// Dynamic import or require for node:sqlite to ensure compatibility.
// Type-only query: erased at runtime, keeps the dynamic load intact.
type SpineDb = InstanceType<typeof import('node:sqlite').DatabaseSync>
type SpineDbCtor = typeof import('node:sqlite').DatabaseSync

let DatabaseSyncClass: SpineDbCtor | null = null
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sqlite = require('node:sqlite') as typeof import('node:sqlite')
  DatabaseSyncClass = sqlite.DatabaseSync
} catch {
  DatabaseSyncClass = null
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** node:sqlite hands back SQLOutputValue (string | number | bigint | Uint8Array | null). */
function sqlText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  return String(value)
}

const SENSITIVE_SOURCES = new Set<CorpusSource>(['powershell', 'browser'])
const REDACTED = '[REDACTED]'
const SENSITIVE_QUERY_KEYS = /^(?:token|access_token|refresh_token|id_token|api[_-]?key|apikey|password|passwd|pwd|secret|client_secret|session|sessionid|auth|authorization|credential|signature|sig|code)$/i

/** Redact secrets before history reaches either SQLite, FTS, citations, or a model. */
export function redactHistoryText(value: string): string {
  let text = String(value ?? '')
  // Header/assignment forms, including quoted JSON and PowerShell/CURL arguments.
  text = text.replace(/((?:authorization|cookie|set-cookie|proxy-authorization)\s*["']?\s*[:=]\s*["']?\s*(?:bearer|basic)\s+)[^"'\s,;]+/gi, `$1${REDACTED}`)
  text = text.replace(/((?:authorization|cookie|set-cookie|proxy-authorization)\s*["']?\s*[:=]\s*["']?)[^"'\s,;]+/gi, `$1${REDACTED}`)
  text = text.replace(/((?:--?(?:password|passwd|pwd|token|api-key|apikey|secret|client-secret|credential)\s*(?:[:=]|\s)\s*))(["']?)[^\s"',;]+\2/gi, `$1${REDACTED}`)
  text = text.replace(/(\b(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|PASSWD|SECRET|CLIENT_SECRET|SESSION_TOKEN)\b\s*=\s*(["']?))[^\s"',;]+\2/gi, `$1${REDACTED}`)
  // URLs: remove userinfo and sensitive query values while retaining useful navigation context.
  text = text.replace(/\bhttps?:\/\/[^\s<>"']+/gi, (raw) => {
    try {
      const url = new URL(raw)
      url.username = ''
      url.password = ''
      for (const key of [...url.searchParams.keys()]) {
        if (SENSITIVE_QUERY_KEYS.test(key)) url.searchParams.set(key, REDACTED)
      }
      return url.toString()
    } catch {
      return raw.replace(/(\/\/)[^/@\s]+@/i, `$1${REDACTED}@`)
    }
  })
  text = text.replace(/(\b(?:token|access_token|refresh_token|id_token|api[_-]?key|apikey|password|passwd|pwd|secret|client_secret|sessionid|auth|authorization|credential|signature|sig|code)=)[^&\s"']*/gi, `$1${REDACTED}`)
  return text
}

export class ContextSpineEngine {
  private db: SpineDb | null = null
  private inMemoryFallback: SpineEntry[] = []
  private deltasFallback: SpineDelta[] = []
  private initialized = false
  private dbPath = ''
  private lastIndexedAt?: string
  private sourcePolicies: Record<SensitiveCorpusSource, ContextSourcePolicy> = {
    powershell: { enabled: false, retentionDays: 7, allowModelAccess: false },
    browser: { enabled: false, retentionDays: 7, allowModelAccess: false }
  }

  constructor(options: { dbPath?: string } = {}) {
    this.dbPath = options.dbPath ?? ''
  }

  getSourcePolicy(source: SensitiveCorpusSource): ContextSourcePolicy {
    return { ...this.sourcePolicies[source] }
  }

  /** Native consent is the only way to enable a sensitive source. */
  async setSourcePolicy(source: SensitiveCorpusSource, input: Omit<ContextSourcePolicy, 'confirmedAt'>): Promise<ContextSourcePolicy> {
    const retentionDays = Math.max(1, Math.min(30, Math.floor(input.retentionDays)))
    if (!input.enabled) {
      this.sourcePolicies[source] = { enabled: false, retentionDays, allowModelAccess: false }
      this.purgeSource(source)
      return this.getSourcePolicy(source)
    }
    const result = await dialog.showMessageBox({
      type: 'warning',
      buttons: ['Allow this source', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: `Enable ${source} history?`,
      message: `Allow Context Spine to index ${source} history?`,
      detail: `History may contain credentials and private activity. Secrets are redacted before storage. Entries expire after ${retentionDays} days. ${input.allowModelAccess ? 'Approved agent calls may send matching redacted excerpts to the configured model.' : 'Matching excerpts will not be sent to the model.'}`
    })
    if (result.response !== 0) return this.getSourcePolicy(source)
    this.sourcePolicies[source] = { enabled: true, retentionDays, allowModelAccess: input.allowModelAccess === true, confirmedAt: new Date().toISOString() }
    this.purgeExpired()
    return this.getSourcePolicy(source)
  }

  private canInsert(source: CorpusSource, timestamp: string): boolean {
    if (!SENSITIVE_SOURCES.has(source)) return true
    const policy = this.sourcePolicies[source as SensitiveCorpusSource]
    const age = Date.now() - Date.parse(timestamp)
    return policy.enabled && Number.isFinite(age) && age <= policy.retentionDays * 86_400_000
  }

  purgeExpired(): void {
    this.init()
    const cutoff = new Date()
    for (const source of SENSITIVE_SOURCES) {
      const until = new Date(cutoff.getTime() - this.sourcePolicies[source as SensitiveCorpusSource].retentionDays * 86_400_000).toISOString()
      if (this.db) {
        try {
          this.db.prepare('DELETE FROM spine_fts WHERE rowid IN (SELECT rowid FROM spine_entries WHERE source = ? AND timestamp < ?)').run(source, until)
          this.db.prepare('DELETE FROM spine_entries WHERE source = ? AND timestamp < ?').run(source, until)
        } catch { /* best-effort maintenance; reads are also filtered */ }
      }
      this.inMemoryFallback = this.inMemoryFallback.filter((entry) => entry.source !== source || Date.parse(entry.timestamp) >= Date.parse(until))
    }
  }

  purgeSource(source: CorpusSource): void {
    this.init()
    if (this.db) {
      try {
        this.db.prepare('DELETE FROM spine_fts WHERE source = ?').run(source)
        this.db.prepare('DELETE FROM spine_entries WHERE source = ?').run(source)
        this.db.prepare('DELETE FROM spine_deltas WHERE uri LIKE ?').run(`${source}://%`)
      } catch { /* ignore unavailable FTS */ }
    }
    this.inMemoryFallback = this.inMemoryFallback.filter((entry) => entry.source !== source)
  }

  /** Release the SQLite handle; WAL sidecar files stay locked until this runs. */
  close(): void {
    if (this.db) {
      try {
        this.db.close()
      } catch { /* already closed or unavailable */ }
      this.db = null
    }
    this.initialized = false
  }

  purgeAll(): void {
    this.init()
    if (this.db) {
      try {
        this.db.exec('DELETE FROM spine_fts; DELETE FROM spine_entries; DELETE FROM spine_deltas;')
      } catch { /* ignore unavailable FTS */ }
    }
    this.inMemoryFallback = []
    this.deltasFallback = []
  }

  init(): void {
    if (this.initialized) return
    this.initialized = true

    try {
      const userData = app?.getPath ? app.getPath('userData') : join(homedir(), '.selfimpulse')
      if (!this.dbPath) this.dbPath = join(userData, 'context_spine.db')

      if (DatabaseSyncClass) {
        this.db = new DatabaseSyncClass(this.dbPath)
        try {
          this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
        } catch {
          // ignore pragma fallback
        }
        // Apply versioned schema migrations (PRAGMA user_version) before any
        // ad-hoc DDL. Migration 1 creates the core tables; see ./migrations.
        runMigrations(this.db)

        // FTS5 is best-effort: an FTS5-less build degrades to LIKE scans
        // rather than rolling back the core-table migration above.
        try {
          this.db.exec(`
            CREATE VIRTUAL TABLE IF NOT EXISTS spine_fts USING fts5(
              title,
              full_text,
              uri,
              source,
              citation_id
            );
          `)
        } catch {
          // FTS5 fallback
        }
      }
    } catch (err) {
      console.warn('[ContextSpine] Falling back to structured in-memory index:', err)
      this.db = null
    }
  }

  getStatus(): ContextSpineStatus {
    const sources: Record<CorpusSource, number> = {
      files: 0,
      git: 0,
      powershell: 0,
      browser: 0,
      notes: 0
    }

    if (this.db) {
      try {
        const rows = this.db.prepare('SELECT source, count(*) as count FROM spine_entries GROUP BY source').all()
        for (const row of rows) {
          const src = sqlText(row.source)
          if (src in sources) {
            sources[src as CorpusSource] = Number(row.count)
          }
        }
        const total = this.db.prepare('SELECT count(*) as total FROM spine_entries').get()?.total ?? 0
        return {
          enabled: true,
          totalIndexed: Number(total),
          sources,
          lastIndexedAt: this.lastIndexedAt,
          dbPath: this.dbPath
        }
      } catch {
        // fallback
      }
    }

    for (const entry of this.inMemoryFallback) {
      sources[entry.source] = (sources[entry.source] || 0) + 1
    }

    return {
      enabled: true,
      totalIndexed: this.inMemoryFallback.length,
      sources,
      lastIndexedAt: this.lastIndexedAt,
      dbPath: this.dbPath || ':memory:'
    }
  }

  insertOrUpdateEntry(entry: SpineEntry): void {
    this.init()
    if (!this.canInsert(entry.source, entry.timestamp)) return
    if (SENSITIVE_SOURCES.has(entry.source)) {
      entry.snippet = redactHistoryText(entry.snippet)
      entry.fullText = redactHistoryText(entry.fullText)
      entry.title = redactHistoryText(entry.title)
      entry.uri = redactHistoryText(entry.uri)
    }
    const hash = sha256(entry.fullText)
    entry.hash = hash

    if (this.db) {
      try {
        const stmt = this.db.prepare(`
          INSERT INTO spine_entries (id, uri, title, source, snippet, full_text, hash, citation_id, timestamp)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            uri=excluded.uri,
            title=excluded.title,
            snippet=excluded.snippet,
            full_text=excluded.full_text,
            hash=excluded.hash,
            timestamp=excluded.timestamp
        `)
        stmt.run(
          entry.id,
          entry.uri,
          entry.title,
          entry.source,
          entry.snippet,
          entry.fullText,
          entry.hash,
          entry.citationId,
          entry.timestamp
        )

        try {
          const ftsStmt = this.db.prepare(`
            INSERT INTO spine_fts (title, full_text, uri, source, citation_id)
            VALUES (?, ?, ?, ?, ?)
          `)
          ftsStmt.run(entry.title, entry.fullText, entry.uri, entry.source, entry.citationId)
        } catch {
          // ignore FTS insert errors
        }

        // Persist delta record
        const deltaStmt = this.db.prepare(`
          INSERT INTO spine_deltas (id, uri, change_type, hash, timestamp)
          VALUES (?, ?, ?, ?, ?)
        `)
        deltaStmt.run(`delta_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, entry.uri, 'modified', hash, new Date().toISOString())
        return
      } catch (err) {
        console.warn('[ContextSpine] DB insert error:', err)
      }
    }

    const idx = this.inMemoryFallback.findIndex((e) => e.id === entry.id)
    if (idx >= 0) {
      this.inMemoryFallback[idx] = entry
    } else {
      this.inMemoryFallback.push(entry)
    }
  }

  async indexWorkspaceFiles(folders: string[], options?: ContextSpineIndexOptions): Promise<number> {
    this.init()
    let count = 0
    const IGNORE_PATTERNS = [/node_modules/, /\.git/, /dist/, /release/, /out/, /\.next/, /build/]
    const grantedRoots = options?.grantedRoots ?? []

    for (const requested of folders) {
      try {
        const folder = await resolveSafePath(grantedRoots, requested, { mode: 'read' })
        const stat = await fs.stat(folder)
        if (!stat.isDirectory()) continue
        const entries = await fs.readdir(folder, { withFileTypes: true, recursive: true })
        for (const item of entries) {
          if (!item.isFile()) continue
          const fullPath = join(item.parentPath || folder, item.name)
          if (IGNORE_PATTERNS.some((p) => p.test(fullPath))) continue

          // Index source code and markdown documents
          const ext = item.name.split('.').pop()?.toLowerCase() || ''
          if (!['ts', 'tsx', 'js', 'jsx', 'json', 'md', 'txt', 'html', 'css', 'py', 'rs', 'go'].includes(ext)) {
            continue
          }

          try {
            const safeFile = await resolveSafePath(grantedRoots, fullPath, { mode: 'read' })
            const stat = await fs.stat(safeFile)
            if (stat.size > 250_000) continue // Skip very large files

            const content = await fs.readFile(safeFile, 'utf8')
            const snippet = content.slice(0, 300).trim()
            const id = `file_${sha256(fullPath).slice(0, 16)}`
            const citationId = `cite-fl-${id.slice(5, 13)}`

            this.insertOrUpdateEntry({
              id,
              uri: `file:///${fullPath.replace(/\\/g, '/')}`,
              title: basename(fullPath),
              source: 'files',
              snippet,
              fullText: content,
              hash: sha256(content),
              citationId,
              timestamp: stat.mtime.toISOString()
            })
            count++
          } catch {
            // skip unreadable
          }
        }
      } catch (err) {
        console.warn(`[ContextSpine] Error scanning workspace folder ${requested}:`, err)
      }
    }

    this.lastIndexedAt = new Date().toISOString()
    return count
  }

  async indexGitLog(repoDir: string, options?: ContextSpineIndexOptions): Promise<number> {
    this.init()
    let count = 0
    try {
      const safeRepo = await resolveSafePath(options?.grantedRoots ?? [], repoDir, { mode: 'read' })
      const gitRes = spawnSync('git', ['log', '-n', '50', '--pretty=format:%h\t%an\t%ad\t%s'], {
        cwd: safeRepo,
        encoding: 'utf8',
        timeout: 4000
      })
      if (gitRes.status === 0 && gitRes.stdout) {
        const lines = gitRes.stdout.split('\n').filter(Boolean)
        for (const line of lines) {
          const [hash, author, date, message] = line.split('\t')
          if (!hash || !message) continue

          const id = `git_${hash.trim()}`
          const citationId = `cite-gt-${hash.trim().slice(0, 8)}`
          const snippet = `Commit ${hash}: ${message} (by ${author || 'unknown'} on ${date || ''})`

          this.insertOrUpdateEntry({
            id,
            uri: `git://commit/${hash.trim()}`,
            title: `Git Commit: ${message.slice(0, 50)}`,
            source: 'git',
            snippet,
            fullText: line,
            hash: sha256(line),
            citationId,
            timestamp: new Date().toISOString()
          })
          count++
        }
      }
    } catch {
      // Git not present or not a repo
    }
    return count
  }

  async indexPowerShellHistory(): Promise<number> {
    this.init()
    if (!this.sourcePolicies.powershell.enabled) return 0
    let count = 0
    try {
      const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      const psHistPath = join(appData, 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine', 'ConsoleHost_history.txt')

      if (existsSync(psHistPath)) {
        const text = await fs.readFile(psHistPath, 'utf8')
        const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 3)
        const recent = lines.slice(-100) // Last 100 commands

        recent.forEach((cmd, idx) => {
          const id = `ps_${idx}_${sha256(cmd).slice(0, 8)}`
          const citationId = `cite-ps-${id.slice(3, 11)}`

          this.insertOrUpdateEntry({
            id,
            uri: `powershell://history/${idx}`,
            title: `PowerShell: ${cmd.slice(0, 45)}`,
            source: 'powershell',
            snippet: cmd,
            fullText: cmd,
            hash: sha256(cmd),
            citationId,
            timestamp: new Date().toISOString()
          })
          count++
        })
      }
    } catch (err) {
      console.warn('[ContextSpine] Could not read PowerShell history:', err)
    }
    return count
  }

  async indexBrowserHistory(): Promise<number> {
    this.init()
    if (!this.sourcePolicies.browser.enabled) return 0
    let count = 0
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    const candidates = [
      { name: 'Chrome', path: join(localAppData, 'Google', 'Chrome', 'User Data', 'Default', 'History') },
      { name: 'Edge', path: join(localAppData, 'Microsoft', 'Edge', 'User Data', 'Default', 'History') }
    ]

    for (const candidate of candidates) {
      if (!existsSync(candidate.path)) continue

      // Copy locked SQLite file to temp to avoid exclusive lock contention
      const tempDbPath = join(tmpdir(), `selfimpulse_${candidate.name.toLowerCase()}_history_${Date.now()}.db`)
      try {
        copyFileSync(candidate.path, tempDbPath)

        if (DatabaseSyncClass) {
          const histDb = new DatabaseSyncClass(tempDbPath, { readOnly: true })
          try {
            const rows = histDb.prepare(`
              SELECT title, url, visit_count, CAST(last_visit_time AS TEXT) AS last_visit_time
              FROM urls
              ORDER BY last_visit_time DESC
              LIMIT 60
            `).all()

            for (const row of rows) {
              if (!row.url) continue
              const url = sqlText(row.url)
              const title = row.title || row.url
              const snippet = `${title} (${url}) · Visits: ${row.visit_count ?? 1}`
              const id = `brw_${sha256(url).slice(0, 16)}`
              const citationId = `cite-br-${id.slice(4, 12)}`

              this.insertOrUpdateEntry({
                id,
                uri: url,
                title: String(title).slice(0, 60),
                source: 'browser',
                snippet,
                fullText: `${title} ${row.url}`,
                hash: sha256(`${title}|${row.url}`),
                citationId,
                timestamp: new Date().toISOString()
              })
              count++
            }
          } finally {
            try {
              histDb.close()
            } catch {
              // ignore
            }
          }
        }
      } catch (err) {
        console.warn(`[ContextSpine] Could not extract ${candidate.name} history:`, err)
      } finally {
        try {
          if (existsSync(tempDbPath)) unlinkSync(tempDbPath)
        } catch {
          // ignore temp clean
        }
      }
    }
    return count
  }

  async indexMemoryNotes(): Promise<number> {
    this.init()
    let count = 0
    try {
      const notes = await memoryService.list()
      for (const note of notes) {
        const id = `note_${note.id}`
        const citationId = `cite-nt-${note.id.slice(0, 8)}`
        const snippet = note.text.slice(0, 250)

        this.insertOrUpdateEntry({
          id,
          uri: `note://memory/${note.id}`,
          title: `Note: ${note.tags.join(', ') || 'General'}`,
          source: 'notes',
          snippet,
          fullText: `${note.text} ${note.tags.join(' ')}`,
          hash: sha256(note.text),
          citationId,
          timestamp: note.createdAt
        })
        count++
      }
    } catch (err) {
      console.warn('[ContextSpine] Error indexing memory notes:', err)
    }
    return count
  }

  async indexAll(workspaceFolders: string[] = [], options?: ContextSpineIndexOptions): Promise<ContextSpineStatus> {
    this.init()
    const grantedRoots = options?.grantedRoots ?? []
    if (workspaceFolders.length > 0 && grantedRoots.length === 0) {
      throw new Error('Workspace indexing requires main-process verified granted folders.')
    }
    // Validate every requested root before starting any indexer; never treat renderer roots as grants.
    const safeFolders: string[] = []
    for (const folder of workspaceFolders) {
      const safe = await resolveSafePath(grantedRoots, folder, { mode: 'read' })
      if (!(await fs.stat(safe)).isDirectory()) throw new Error(`Index root is not a folder: ${folder}`)
      safeFolders.push(safe)
    }
    const indexOptions = { grantedRoots }
    await Promise.allSettled([
      this.indexWorkspaceFiles(safeFolders, indexOptions),
      this.indexPowerShellHistory(),
      this.indexBrowserHistory(),
      this.indexMemoryNotes(),
      safeFolders.length > 0 ? this.indexGitLog(safeFolders[0], indexOptions) : Promise.resolve(0)
    ])
    this.purgeExpired()
    return this.getStatus()
  }

  search(query: string, sourceFilter?: CorpusSource, options: { modelAccess?: boolean } = {}): SpineSearchResult {
    this.init()
    this.purgeExpired()
    if (sourceFilter && SENSITIVE_SOURCES.has(sourceFilter)) {
      const policy = this.sourcePolicies[sourceFilter as SensitiveCorpusSource]
      if (!policy.enabled || (options.modelAccess && !policy.allowModelAccess)) return { citations: [], totalMatches: 0 }
    }
    const terms = query
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter((t) => t.length > 2)

    if (terms.length === 0) return { citations: [], totalMatches: 0 }

    if (this.db) {
      try {
        let sql = `
          SELECT id, uri, title, source, snippet, full_text, hash, citation_id, timestamp
          FROM spine_entries
          WHERE (title LIKE ? OR full_text LIKE ? OR snippet LIKE ?)
        `
        const params: import('node:sqlite').SQLInputValue[] = [`%${terms[0]}%`, `%${terms[0]}%`, `%${terms[0]}%`]

        if (sourceFilter) {
          sql += ' AND source = ?'
          params.push(sourceFilter)
        } else {
          sql += " AND source NOT IN ('powershell', 'browser')"
        }
        if (sourceFilter && SENSITIVE_SOURCES.has(sourceFilter)) {
          sql += ' AND timestamp >= ?'
          params.push(new Date(Date.now() - this.sourcePolicies[sourceFilter as SensitiveCorpusSource].retentionDays * 86_400_000).toISOString())
        }
        sql += ' LIMIT 20'

        const rows = this.db.prepare(sql).all(...params)
        const citations: EvidenceCitation[] = rows.map((r) => ({
          citationId: sqlText(r.citation_id),
          uri: sqlText(r.uri),
          title: sqlText(r.title),
          source: sqlText(r.source) as CorpusSource,
          snippet: sqlText(r.snippet),
          hash: sqlText(r.hash),
          verified: true
        }))

        return { citations, totalMatches: citations.length }
      } catch (err) {
        console.warn('[ContextSpine] Search query error:', err)
      }
    }

    const matched = this.inMemoryFallback.filter((entry) => {
      if (SENSITIVE_SOURCES.has(entry.source) && !this.canInsert(entry.source, entry.timestamp)) return false
      if (sourceFilter && entry.source !== sourceFilter) return false
      if (!sourceFilter && SENSITIVE_SOURCES.has(entry.source)) return false
      const haystack = `${entry.title} ${entry.snippet} ${entry.fullText}`.toLowerCase()
      return terms.some((t) => haystack.includes(t))
    })

    const citations: EvidenceCitation[] = matched.slice(0, 20).map((r) => ({
      citationId: r.citationId,
      uri: r.uri,
      title: r.title,
      source: r.source,
      snippet: r.snippet,
      hash: r.hash,
      verified: true
    }))

    return { citations, totalMatches: matched.length }
  }

  verifyAnswerEvidence(answerText: string): EvidenceVerificationResult {
    this.init()
    const citationRegex = /\[cite:(cite-[a-z0-9-]+)(?:#[^\]]+)?\]/gi
    const matches: string[] = []
    let match: RegExpExecArray | null

    while ((match = citationRegex.exec(answerText)) !== null) {
      matches.push(match[1])
    }

    if (matches.length === 0) {
      return {
        ok: false,
        verdict: 'unverified',
        citations: [],
        missingCitations: [],
        invalidCitations: [],
        reason: 'No evidence citations found in response.'
      }
    }

    const verifiedCitations: EvidenceCitation[] = []
    const invalidCitations: string[] = []
    const missingCitations: string[] = []

    for (const citeId of matches) {
      let entry: SpineEntry | null = null

      if (this.db) {
        try {
          const row = this.db.prepare('SELECT * FROM spine_entries WHERE citation_id = ?').get(citeId)
          if (row) {
            entry = {
              id: sqlText(row.id),
              uri: sqlText(row.uri),
              title: sqlText(row.title),
              source: sqlText(row.source) as CorpusSource,
              snippet: sqlText(row.snippet),
              fullText: sqlText(row.full_text),
              hash: sqlText(row.hash),
              citationId: sqlText(row.citation_id),
              timestamp: sqlText(row.timestamp)
            }
          }
        } catch {
          // ignore
        }
      }

      if (!entry) {
        entry = this.inMemoryFallback.find((e) => e.citationId === citeId) || null
      }

      if (!entry) {
        missingCitations.push(citeId)
        continue
      }

      // Re-read and re-compute hash for verification
      const currentHash = sha256(entry.fullText)
      if (currentHash !== entry.hash) {
        invalidCitations.push(citeId)
        continue
      }

      // Sign verification into Sphragis passport if signer is active
      let signature: string | undefined
      try {
        const signer = (
          passportManager as unknown as {
            signer?: { signDigest?: (digest: string) => string }
          }
        ).signer
        if (signer && typeof signer.signDigest === 'function') {
          signature = signer.signDigest(currentHash)
        }
      } catch {
        // signature optional
      }

      verifiedCitations.push({
        citationId: entry.citationId,
        uri: entry.uri,
        title: entry.title,
        source: entry.source,
        snippet: entry.snippet,
        hash: currentHash,
        signature,
        verified: true
      })
    }

    const ok = invalidCitations.length === 0 && missingCitations.length === 0 && verifiedCitations.length > 0
    return {
      ok,
      verdict: ok ? 'verified' : invalidCitations.length > 0 ? 'refused' : 'unverified',
      citations: verifiedCitations,
      missingCitations,
      invalidCitations,
      reason: ok
        ? 'All citations cryptographically re-read and verified against local corpus.'
        : `Verification failed: ${missingCitations.length} missing, ${invalidCitations.length} invalid hash citations.`
    }
  }
}

export const contextSpine = new ContextSpineEngine()
