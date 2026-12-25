import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dialog } from 'electron'
import { DatabaseSync } from 'node:sqlite'
import { ContextSpineEngine, redactHistoryText } from './spineEngine'
import { LATEST_VERSION, MIGRATIONS, readUserVersion, runMigrations } from './migrations'

describe('ContextSpineEngine', () => {
  let engine: ContextSpineEngine
  let root: string

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'spine-security-'))
    engine = new ContextSpineEngine({ dbPath: join(root, 'spine.db') })
    engine.init()
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })
  })

  afterEach(async () => {
    engine.close()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('indexes and searches entries across corpus sources', () => {
    engine.insertOrUpdateEntry({
      id: 'test_file_1',
      uri: 'file:///D:/project/README.md',
      title: 'README.md',
      source: 'files',
      snippet: 'SelfImpulse local-first autonomous agent',
      fullText: 'SelfImpulse local-first autonomous agent with context spine',
      hash: '',
      citationId: 'cite-fl-001',
      timestamp: new Date().toISOString()
    })

    const result = engine.search('autonomous')
    expect(result.citations.length).toBeGreaterThan(0)
    expect(result.citations[0].citationId).toBe('cite-fl-001')
    expect(result.citations[0].title).toBe('README.md')
  })

  it('keeps sensitive sources off by default and requires native consent', async () => {
    expect(engine.getSourcePolicy('powershell').enabled).toBe(false)
    expect(engine.getSourcePolicy('browser').enabled).toBe(false)
    await expect(engine.indexPowerShellHistory()).resolves.toBe(0)
    await expect(engine.indexBrowserHistory()).resolves.toBe(0)

    await engine.setSourcePolicy('powershell', { enabled: true, retentionDays: 7, allowModelAccess: false })
    expect(dialog.showMessageBox).toHaveBeenCalledOnce()
    expect(engine.getSourcePolicy('powershell').enabled).toBe(true)
    expect(engine.getSourcePolicy('browser').enabled).toBe(false)
  })

  it('fails closed when native consent is declined', async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false })
    await engine.setSourcePolicy('powershell', { enabled: true, retentionDays: 7, allowModelAccess: true })
    expect(engine.getSourcePolicy('powershell').enabled).toBe(false)
  })

  it('redacts command-line and URL secrets before indexing', () => {
    const redacted = redactHistoryText(
      'curl -H "Authorization: Bearer abc123" -H "Cookie: session=secret" "https://user:pass@example.com/a?token=abc&safe=yes" --password=hunter2 $env:API_KEY="sk-secret"'
    )
    expect(redacted).not.toMatch(/abc123|secret|user:pass|token=abc|hunter2|sk-secret/)
    expect(redacted).toContain('[REDACTED]')
    expect(redacted).toContain('safe=yes')
  })

  it('requires source filtering and model consent for sensitive retrieval', async () => {
    await engine.setSourcePolicy('powershell', { enabled: true, retentionDays: 7, allowModelAccess: true })
    engine.insertOrUpdateEntry({
      id: 'sensitive', uri: 'powershell://history/0', title: 'PowerShell', source: 'powershell',
      snippet: 'credential marker', fullText: 'credential marker', hash: '', citationId: 'cite-ps-sensitive',
      timestamp: new Date().toISOString()
    })
    expect(engine.search('credential').citations).toHaveLength(0)
    expect(engine.search('credential', 'powershell', { modelAccess: true }).citations).toHaveLength(1)
    await engine.setSourcePolicy('powershell', { enabled: true, retentionDays: 7, allowModelAccess: false })
    expect(engine.search('credential', 'powershell', { modelAccess: true }).citations).toHaveLength(0)
  })

  it('purges expired and source-specific indexed content', async () => {
    await engine.setSourcePolicy('powershell', { enabled: true, retentionDays: 7, allowModelAccess: true })
    engine.insertOrUpdateEntry({
      id: 'old', uri: 'powershell://history/0', title: 'old', source: 'powershell', snippet: 'expired marker',
      fullText: 'expired marker', hash: '', citationId: 'cite-ps-old', timestamp: '2000-01-01T00:00:00.000Z'
    })
    expect(engine.search('expired', 'powershell', { modelAccess: true }).citations).toHaveLength(0)
    engine.purgeSource('powershell')
    expect(engine.getStatus().sources.powershell).toBe(0)
  })

  it('rejects index roots outside separately supplied granted folders', async () => {
    const granted = join(root, 'granted')
    const outside = join(root, 'outside')
    await fs.mkdir(granted)
    await fs.mkdir(outside)
    await fs.writeFile(join(outside, 'leak.txt'), 'outside marker')
    await expect(engine.indexAll([outside], { grantedRoots: [granted] })).rejects.toThrow(/outside|granted/i)
    expect(engine.search('outside', 'files').citations).toHaveLength(0)
  })

  it('verifies valid evidence citations in assistant answers', async () => {
    await engine.setSourcePolicy('powershell', { enabled: true, retentionDays: 7, allowModelAccess: true })
    engine.insertOrUpdateEntry({
      id: 'test_ps_1',
      uri: 'powershell://history/42',
      title: 'PowerShell command',
      source: 'powershell',
      snippet: 'git commit -m "feat: context spine"',
      fullText: 'git commit -m "feat: context spine"',
      hash: '',
      citationId: 'cite-ps-042',
      timestamp: new Date().toISOString()
    })

    const answer = 'According to the console history [cite:cite-ps-042], the commit was created.'
    const verification = engine.verifyAnswerEvidence(answer)

    expect(verification.ok).toBe(true)
    expect(verification.verdict).toBe('verified')
    expect(verification.citations.length).toBe(1)
    expect(verification.citations[0].citationId).toBe('cite-ps-042')
    expect(verification.missingCitations.length).toBe(0)
    expect(verification.invalidCitations.length).toBe(0)
  })

  it('refuses answers with forged or missing citations', () => {
    const forgedAnswer = 'Here is an answer citing non-existent evidence [cite:cite-fake-999].'
    const verification = engine.verifyAnswerEvidence(forgedAnswer)

    expect(verification.ok).toBe(false)
    expect(verification.missingCitations).toContain('cite-fake-999')
    expect(verification.verdict).toBe('unverified')
  })
})

describe('context spine migrations', () => {
  let root: string

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'spine-migrations-'))
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('exports a non-empty migration list with a monotonic version', () => {
    expect(MIGRATIONS.length).toBeGreaterThan(0)
    expect(LATEST_VERSION).toBeGreaterThan(0)
    const versions = MIGRATIONS.map((m) => m.version)
    expect(versions).toEqual([...versions].sort((a, b) => a - b))
  })

  it('stamps a fresh DB to LATEST_VERSION and creates the core tables', () => {
    const db = new DatabaseSync(join(root, 'fresh.db'))
    try {
      expect(readUserVersion(db)).toBe(0)
      const applied = runMigrations(db)
      expect(applied).toBe(LATEST_VERSION)
      expect(readUserVersion(db)).toBe(LATEST_VERSION)

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('spine_entries', 'spine_deltas')")
        .all() as Array<{ name: string }>
      expect(tables.map((t) => t.name).sort()).toEqual(['spine_deltas', 'spine_entries'])
    } finally {
      db.close()
    }
  })

  it('does not re-run applied migrations when the DB is re-opened', () => {
    const dbPath = join(root, 'reopen.db')
    let runs = 0
    const spyMigrations = [{ version: 1, up: () => { runs++ } }]

    const first = new DatabaseSync(dbPath)
    try {
      runMigrations(first, spyMigrations)
      expect(runs).toBe(1)
    } finally {
      first.close()
    }

    const second = new DatabaseSync(dbPath)
    try {
      runMigrations(second, spyMigrations)
      expect(runs).toBe(1)
      expect(readUserVersion(second)).toBe(1)
    } finally {
      second.close()
    }
  })

  it('applies only pending migrations when upgrading an older DB', () => {
    const dbPath = join(root, 'upgrade.db')
    const calls: number[] = []
    const migrations = [
      { version: 1, up: () => { calls.push(1) } },
      { version: 2, up: () => { calls.push(2) } }
    ]

    const v1 = new DatabaseSync(dbPath)
    try {
      runMigrations(v1, migrations.slice(0, 1))
      expect(readUserVersion(v1)).toBe(1)
    } finally {
      v1.close()
    }

    const v2 = new DatabaseSync(dbPath)
    try {
      runMigrations(v2, migrations)
      expect(calls).toEqual([1, 2])
      expect(readUserVersion(v2)).toBe(2)
    } finally {
      v2.close()
    }
  })
})
