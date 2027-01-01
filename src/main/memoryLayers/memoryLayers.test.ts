import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MEMORY_SCHEMA_VERSION,
  MemoryIsolationError,
  PERSONAL_MEMORY_DB_FILE,
  PersonalMemoryLayer,
  WORK_MEMORY_DB_FILE,
  WorkMemoryLayer,
  closeAll,
  configureMemoryLayers,
  createMemoryEngineRouter,
  getMemoryLayer,
  type MemoryEngineRouter,
  type MemoryScope,
  type PersonalMemoryWriteInput,
  type WorkMemoryWriteInput
} from './index'

function makePersonalWrite(overrides: Partial<PersonalMemoryWriteInput> = {}): PersonalMemoryWriteInput {
  return {
    engine: 'personal',
    category: 'semantic',
    title: 'Morning ritual',
    content: 'Prefers Ethiopian pour-over coffee at 7am before journaling.',
    tags: ['coffee', 'morning'],
    emotionalTone: 'calm',
    contextTags: ['home', 'routine'],
    userEditable: true,
    sourcePermission: 'private-local',
    ...overrides
  }
}

function makeWorkWrite(overrides: Partial<WorkMemoryWriteInput> = {}): WorkMemoryWriteInput {
  return {
    engine: 'work',
    category: 'decision',
    tenantId: 'tenant-alpha',
    workspaceId: 'ws-core',
    agentId: 'agent-ops',
    projectId: 'proj-atlas',
    title: 'Queue partitioning decision',
    content: 'Partition billing webhooks by tenant hash to prevent noisy neighbor starvation.',
    tags: ['billing', 'architecture'],
    provenance: {
      sourceType: 'document',
      sourceRef: 'docs/rfc-042.md#L12',
      inheritedPermission: 'internal',
      verifiedAt: '2026-12-20T10:00:00.000Z'
    },
    ...overrides
  }
}

describe('memoryLayers isolation & storage', () => {
  let tempDir: string
  let clockMs: number
  let router: MemoryEngineRouter

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'selfimpulse-memory-layers-'))
    clockMs = Date.parse('2026-12-28T12:00:00.000Z')
    router = createMemoryEngineRouter({ baseDir: tempDir, now: () => clockMs })
  })

  afterEach(() => {
    router.closeAll()
    closeAll()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('stores PersonalSpace and WorkSpace in physically separate WAL SQLite files with user_version = 1', () => {
    const personal = router.getMemoryLayer('personal')
    const work = router.getMemoryLayer('work')

    personal.write(makePersonalWrite())
    work.write(makeWorkWrite())

    const expectedPersonalPath = join(tempDir, PERSONAL_MEMORY_DB_FILE)
    const expectedWorkPath = join(tempDir, WORK_MEMORY_DB_FILE)

    expect(personal.dbPath).toBe(expectedPersonalPath)
    expect(work.dbPath).toBe(expectedWorkPath)
    expect(personal.dbPath).not.toBe(work.dbPath)
    expect(existsSync(expectedPersonalPath)).toBe(true)
    expect(existsSync(expectedWorkPath)).toBe(true)
    expect(personal.journalMode()).toBe('wal')
    expect(work.journalMode()).toBe('wal')
    expect(personal.stats().schemaVersion).toBe(MEMORY_SCHEMA_VERSION)
    expect(work.stats().schemaVersion).toBe(MEMORY_SCHEMA_VERSION)

    // Verify directly on disk that personal DB contains zero work tables and vice versa
    const rawPersonal = new Database(expectedPersonalPath, { readonly: true })
    const rawWork = new Database(expectedWorkPath, { readonly: true })
    try {
      const pTables = rawPersonal
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>
      const wTables = rawWork
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>
      expect(pTables.some((t) => t.name === 'work_entries')).toBe(false)
      expect(pTables.some((t) => t.name === 'work_memory_audit_log')).toBe(false)
      expect(wTables.some((t) => t.name === 'personal_entries')).toBe(false)
    } finally {
      rawPersonal.close()
      rawWork.close()
    }
  })

  it('rejects routers configured with identical DB paths for personal and work', () => {
    const sharedPath = join(tempDir, 'shared.sqlite')
    const badRouter = createMemoryEngineRouter({
      personalDbPath: sharedPath,
      workDbPath: sharedPath
    })
    expect(() => badRouter.getMemoryLayer('personal')).toThrowError(MemoryIsolationError)
  })

  it('supports isolated in-memory databases for tests', () => {
    const memRouter = createMemoryEngineRouter({ inMemory: true, now: () => clockMs })
    try {
      const personal = memRouter.getMemoryLayer('personal')
      const work = memRouter.getMemoryLayer('work')
      expect(personal.inMemory).toBe(true)
      expect(work.inMemory).toBe(true)
      expect(personal.dbPath).toBe(':memory:')
      expect(work.dbPath).toBe(':memory:')

      personal.write(makePersonalWrite({ id: 'shared-id', content: 'Private diary secret' }))
      expect(
        work.getById('shared-id', {
          engine: 'work',
          tenantId: 'tenant-alpha',
          workspaceId: 'ws-core'
        })
      ).toBeNull()
    } finally {
      memRouter.closeAll()
    }
  })

  it('enforces zero cross-engine leakage and blocks personal-to-work exports', () => {
    const personal = router.getMemoryLayer('personal')
    const work = router.getMemoryLayer('work')

    const saved = personal.write(
      makePersonalWrite({ content: 'Private passport renewal reminder for Zurich trip.' })
    )

    // Cross-engine calls into PersonalMemoryLayer must throw
    expect(() =>
      personal.list({ engine: 'work' })
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))
    expect(() =>
      personal.search('passport', { engine: 'work' })
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))
    expect(() =>
      personal.getById(saved.id, { engine: 'work' })
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))
    expect(() =>
      personal.deleteById(saved.id, { engine: 'work' })
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))
    expect(() =>
      personal.write({ ...makePersonalWrite(), engine: 'work' } as unknown as PersonalMemoryWriteInput)
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))

    // Cross-engine calls into WorkMemoryLayer must throw
    expect(() =>
      work.list({ engine: 'personal', tenantId: 't1', workspaceId: 'w1' })
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))
    expect(() =>
      work.search('billing', { engine: 'personal', tenantId: 't1', workspaceId: 'w1' })
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))
    expect(() =>
      work.write(saved as unknown as WorkMemoryWriteInput)
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))

    // Attempting to export a private-local entry or metadata into WorkSpace must throw EXPORT_FORBIDDEN
    expect(() =>
      work.write({
        ...makeWorkWrite(),
        metadata: { sourcePermission: 'private-local' }
      })
    ).toThrowError(expect.objectContaining({ code: 'EXPORT_FORBIDDEN' }))

    expect(() =>
      work.write({
        ...makeWorkWrite(),
        provenance: {
          sourceType: 'document',
          sourceRef: 'personal://note/1',
          inheritedPermission: 'private-local' as unknown as WorkMemoryWriteInput['provenance']['inheritedPermission']
        }
      })
    ).toThrowError(expect.objectContaining({ code: 'EXPORT_FORBIDDEN' }))

    // Non-private-local sourcePermission in PersonalSpace must throw INVALID_PERMISSION
    expect(() =>
      personal.write({
        ...makePersonalWrite(),
        sourcePermission: 'public' as unknown as 'private-local'
      })
    ).toThrowError(expect.objectContaining({ code: 'INVALID_PERMISSION' }))

    // Router search in WorkSpace never sees PersonalSpace content
    expect(
      work.search('passport Zurich', {
        engine: 'work',
        tenantId: 'tenant-alpha',
        workspaceId: 'ws-core'
      })
    ).toEqual([])
  })

  it('enforces strict cross-tenant and cross-workspace isolation in WorkSpace', () => {
    const work = router.getMemoryLayer('work')

    const alphaCore = work.write(
      makeWorkWrite({
        id: 'doc-secret-1',
        tenantId: 'tenant-alpha',
        workspaceId: 'ws-core',
        agentId: 'agent-ops',
        content: 'Alpha core encryption rotation runbook for payroll service.'
      })
    )

    const alphaMarketing = work.write(
      makeWorkWrite({
        id: 'doc-mkt-1',
        tenantId: 'tenant-alpha',
        workspaceId: 'ws-marketing',
        agentId: 'agent-growth',
        content: 'Q1 campaign launch checklist for payroll webinar.'
      })
    )

    const betaCore = work.write(
      makeWorkWrite({
        id: 'doc-beta-1',
        tenantId: 'tenant-beta',
        workspaceId: 'ws-core',
        agentId: 'agent-ops',
        content: 'Beta tenant internal payroll migration plan.'
      })
    )

    // Missing scope throws
    expect(() =>
      work.list({ engine: 'work', tenantId: 'tenant-alpha' })
    ).toThrowError(expect.objectContaining({ code: 'MISSING_SCOPE' }))
    expect(() =>
      work.list({ engine: 'work', workspaceId: 'ws-core' })
    ).toThrowError(expect.objectContaining({ code: 'MISSING_SCOPE' }))

    // Cross-workspace get/list/search/delete never leak or mutate
    const alphaMktScope: MemoryScope = {
      engine: 'work',
      tenantId: 'tenant-alpha',
      workspaceId: 'ws-marketing'
    }
    expect(work.getById(alphaCore.id, alphaMktScope)).toBeNull()
    expect(work.list({ engine: 'work', tenantId: 'tenant-alpha', workspaceId: 'ws-marketing' }).map((e) => e.id)).toEqual([
      alphaMarketing.id
    ])
    expect(
      work.search('payroll', { engine: 'work', tenantId: 'tenant-alpha', workspaceId: 'ws-marketing' }).map((h) => h.entry.id)
    ).toEqual([alphaMarketing.id])
    expect(work.deleteById(alphaCore.id, alphaMktScope)).toBe(false)

    // Cross-tenant get/list/search/delete never leak or mutate
    const betaScope: MemoryScope = {
      engine: 'work',
      tenantId: 'tenant-beta',
      workspaceId: 'ws-core'
    }
    expect(work.getById(alphaCore.id, betaScope)).toBeNull()
    expect(
      work.search('payroll', { engine: 'work', tenantId: 'tenant-beta', workspaceId: 'ws-core' }).map((h) => h.entry.id)
    ).toEqual([betaCore.id])
    expect(work.deleteById(alphaCore.id, betaScope)).toBe(false)

    // Overwrite attempts across workspace or tenant throw explicit isolation errors
    expect(() =>
      work.write(
        makeWorkWrite({
          id: alphaCore.id,
          tenantId: 'tenant-alpha',
          workspaceId: 'ws-marketing'
        })
      )
    ).toThrowError(expect.objectContaining({ code: 'CROSS_WORKSPACE_ACCESS' }))

    expect(() =>
      work.write(
        makeWorkWrite({
          id: alphaCore.id,
          tenantId: 'tenant-beta',
          workspaceId: 'ws-core'
        })
      )
    ).toThrowError(expect.objectContaining({ code: 'CROSS_TENANT_ACCESS' }))

    // Original alphaCore entry remains intact
    expect(
      work.getById(alphaCore.id, {
        engine: 'work',
        tenantId: 'tenant-alpha',
        workspaceId: 'ws-core'
      })?.content
    ).toBe(alphaCore.content)
  })

  it('records immutable audit log entries for WorkSpace writes, updates, deletes, and prunes', () => {
    const work = router.getMemoryLayer('work')

    const created = work.write(
      makeWorkWrite({
        id: 'audit-entry-1',
        ttlMs: 1_000,
        actorId: 'user-harshen'
      })
    )
    work.write(
      makeWorkWrite({
        id: 'audit-entry-1',
        content: 'Updated partition strategy using consistent hashing.',
        actorId: 'agent-ops',
        ttlMs: 1_000
      })
    )
    expect(
      work.deleteById(
        created.id,
        { engine: 'work', tenantId: 'tenant-alpha', workspaceId: 'ws-core' },
        'user-harshen'
      )
    ).toBe(true)

    work.write(
      makeWorkWrite({
        id: 'audit-entry-ttl',
        ttlMs: 500,
        actorId: 'agent-ops'
      })
    )
    clockMs += 1_000
    expect(work.pruneExpired()).toBe(1)

    const log = work.getAuditLog({
      engine: 'work',
      tenantId: 'tenant-alpha',
      workspaceId: 'ws-core'
    })
    expect(log.map((l) => l.action)).toEqual(['write', 'update', 'delete', 'write', 'prune'])
    expect(log[0]?.actorId).toBe('user-harshen')
    expect(log[0]?.sourceRef).toBe('docs/rfc-042.md#L12')

    // Other workspace cannot read this workspace's audit log
    expect(
      work.getAuditLog({
        engine: 'work',
        tenantId: 'tenant-beta',
        workspaceId: 'ws-core'
      })
    ).toEqual([])

    // Verify immutability directly in SQLite triggers
    const raw = new Database(work.dbPath)
    try {
      expect(() =>
        raw.prepare("UPDATE work_memory_audit_log SET detail = 'tampered' WHERE seq = 1").run()
      ).toThrow(/immutable/i)
      expect(() =>
        raw.prepare('DELETE FROM work_memory_audit_log WHERE seq = 1').run()
      ).toThrow(/immutable/i)
    } finally {
      raw.close()
    }
  })

  it('supports PersonalSpace emotional tone, context tags, editable vs read-only facts, and forget by id/category', () => {
    const personal = router.getMemoryLayer('personal')

    const editable = personal.write(
      makePersonalWrite({
        category: 'preference',
        title: 'Sleep wind-down',
        content: 'Reads fiction at 10pm without screens.',
        emotionalTone: 'peaceful',
        contextTags: ['evening', 'sleep']
      })
    )
    const locked = personal.write(
      makePersonalWrite({
        category: 'semantic',
        title: 'Birth city',
        content: 'Born in Bengaluru.',
        userEditable: false
      })
    )
    personal.write(
      makePersonalWrite({
        category: 'episodic',
        title: 'Concert memory',
        content: 'Enjoyed a quiet cello concert last Friday.',
        emotionalTone: 'reflective',
        contextTags: ['music', 'weekend']
      })
    )

    const updated = personal.update({
      engine: 'personal',
      id: editable.id,
      content: 'Reads essays at 10:30pm with dim lamp.',
      emotionalTone: 'relaxed'
    })
    expect(updated.content).toContain('10:30pm')
    expect(updated.emotionalTone).toBe('relaxed')

    // Read-only fact cannot be updated or overwritten
    expect(() =>
      personal.update({ engine: 'personal', id: locked.id, content: 'Tampered' })
    ).toThrowError(expect.objectContaining({ code: 'READ_ONLY_FACT' }))
    expect(() =>
      personal.write(makePersonalWrite({ id: locked.id, content: 'Tampered overwrite' }))
    ).toThrowError(expect.objectContaining({ code: 'READ_ONLY_FACT' }))

    // Filter by emotional tone & context tags
    expect(
      personal.list({ engine: 'personal', emotionalTone: 'reflective', contextTags: ['music'] }).map((e) => e.title)
    ).toEqual(['Concert memory'])

    // Forget by id
    expect(personal.deleteById(editable.id, { engine: 'personal' })).toBe(true)
    expect(personal.getById(editable.id, { engine: 'personal' })).toBeNull()

    // Forget by category
    const deletedSemantic = personal.deleteByCategory('semantic', { engine: 'personal' })
    expect(deletedSemantic).toBe(1)
    expect(personal.list({ engine: 'personal', categories: ['semantic'] })).toEqual([])
    expect(personal.search('Bengaluru', { engine: 'personal' })).toEqual([])
  })

  it('prunes expired TTL entries cleanly in both PersonalSpace and WorkSpace', () => {
    const personal = router.getMemoryLayer('personal')
    const work = router.getMemoryLayer('work')

    const pShort = personal.write(
      makePersonalWrite({ title: 'Temp note', content: 'Buy milk before dinner', ttlMs: 5_000 })
    )
    const pKeep = personal.write(
      makePersonalWrite({ title: 'Standing preference', content: 'No meetings before 9am', ttlMs: null })
    )
    const wShort = work.write(
      makeWorkWrite({ title: 'Temp deploy lock', content: 'Freeze deploys during canary', ttlMs: 5_000 })
    )
    const wKeep = work.write(
      makeWorkWrite({ title: 'Long runbook', content: 'Restart worker pool cleanly', ttlMs: 60_000 })
    )

    clockMs += 10_000

    // Expired entries are hidden even before pruning
    expect(personal.getById(pShort.id, { engine: 'personal' })).toBeNull()
    expect(
      work.getById(wShort.id, { engine: 'work', tenantId: 'tenant-alpha', workspaceId: 'ws-core' })
    ).toBeNull()
    expect(personal.stats().expiredEntries).toBe(1)
    expect(work.stats().expiredEntries).toBe(1)

    const pruned = router.pruneExpired()
    expect(pruned).toEqual({ personal: 1, work: 1 })
    expect(personal.stats().totalEntries).toBe(1)
    expect(work.stats().totalEntries).toBe(1)
    expect(personal.getById(pKeep.id, { engine: 'personal' })).not.toBeNull()
    expect(
      work.getById(wKeep.id, { engine: 'work', tenantId: 'tenant-alpha', workspaceId: 'ws-core' })
    ).not.toBeNull()

    // Search never returns pruned entries
    expect(personal.search('milk', { engine: 'personal' })).toEqual([])
    expect(
      work.search('canary', { engine: 'work', tenantId: 'tenant-alpha', workspaceId: 'ws-core' })
    ).toEqual([])
  })

  it('filters WorkSpace entries by provenance and returns accurate citation-ready search results', () => {
    const work = router.getMemoryLayer('work')

    work.write(
      makeWorkWrite({
        id: 'prov-1',
        title: 'TLS rotation verified',
        content: 'Rotate ingress TLS certificates every 30 days using cert-manager automation.',
        tags: ['security', 'tls'],
        provenance: {
          sourceType: 'code',
          sourceRef: 'infra/tls/rotate.ts#L44',
          inheritedPermission: 'restricted',
          verifiedAt: '2026-12-27T08:00:00.000Z'
        }
      })
    )
    work.write(
      makeWorkWrite({
        id: 'prov-2',
        title: 'Unverified web note on TLS',
        content: 'External blog mentions TLS certificate pinning pitfalls and renewal drift.',
        tags: ['security', 'tls'],
        provenance: {
          sourceType: 'web',
          sourceRef: 'https://example.invalid/tls-notes',
          inheritedPermission: 'public',
          verifiedAt: null
        }
      })
    )
    work.write(
      makeWorkWrite({
        id: 'prov-3',
        title: 'Quarterly budget memo',
        content: 'Approved cloud observability spend increase for Q1 incident response.',
        tags: ['finance'],
        provenance: {
          sourceType: 'document',
          sourceRef: 'docs/budget-q1.pdf#p3',
          inheritedPermission: 'confidential',
          verifiedAt: '2026-12-25T09:30:00.000Z'
        }
      })
    )

    const baseScope = {
      engine: 'work' as const,
      tenantId: 'tenant-alpha',
      workspaceId: 'ws-core'
    }

    // Verified-only filter
    const verifiedHits = work.search('TLS certificate', { ...baseScope, verifiedOnly: true })
    expect(verifiedHits.map((h) => h.entry.id)).toEqual(['prov-1'])
    expect(verifiedHits[0]?.citation).toMatchObject({
      entryId: 'prov-1',
      title: 'TLS rotation verified',
      sourceType: 'code',
      sourceRef: 'infra/tls/rotate.ts#L44',
      inheritedPermission: 'restricted',
      verifiedAt: '2026-12-27T08:00:00.000Z',
      tenantId: 'tenant-alpha',
      workspaceId: 'ws-core',
      agentId: 'agent-ops',
      projectId: 'proj-atlas'
    })
    expect(verifiedHits[0]?.citation.snippet).toContain('TLS certificates')

    // Filter by sourceType and inheritedPermission
    expect(work.list({ ...baseScope, sourceType: 'web' }).map((e) => e.id)).toEqual(['prov-2'])
    expect(
      work.list({ ...baseScope, inheritedPermission: 'confidential' }).map((e) => e.id)
    ).toEqual(['prov-3'])
    expect(
      work.search('TLS', { ...baseScope, sourceType: 'web', inheritedPermission: 'public' }).map((h) => h.entry.id)
    ).toEqual(['prov-2'])

    // Punctuation-heavy FTS query never throws syntax errors
    expect(() =>
      work.search('TLS "OR" (cert-manager) -- NEAR/2', baseScope)
    ).not.toThrow()
    expect(
      work.search('TLS "OR" (cert-manager) -- NEAR/2', baseScope).map((h) => h.entry.id)
    ).toContain('prov-1')

    // Tag filtering
    expect(work.list({ ...baseScope, tags: ['security', 'tls'] }).map((e) => e.id).sort()).toEqual([
      'prov-1',
      'prov-2'
    ])
  })

  it('ranks PersonalSpace FTS5 search accurately and handles updates and closed layers', () => {
    const personal = router.getMemoryLayer('personal')

    personal.write(
      makePersonalWrite({
        id: 'p-1',
        title: 'Sourdough hydration ratio',
        content: 'Best country loaf uses 78 percent hydration and cold overnight fermentation.',
        tags: ['baking', 'bread'],
        emotionalTone: 'excited',
        contextTags: ['kitchen']
      })
    )
    personal.write(
      makePersonalWrite({
        id: 'p-2',
        title: 'Weekly grocery list',
        content: 'Oat milk, bread flour, berries, dark chocolate.',
        tags: ['shopping'],
        emotionalTone: 'neutral',
        contextTags: ['errands']
      })
    )

    const hits = personal.search('sourdough fermentation', { engine: 'personal' })
    expect(hits[0]?.entry.id).toBe('p-1')
    expect(hits[0]?.score).toBeGreaterThan(0)
    expect(hits[0]?.matchedTokens).toEqual(expect.arrayContaining(['sourdough', 'fermentation']))

    // Updating an entry re-indexes FTS5 properly
    personal.update({
      engine: 'personal',
      id: 'p-1',
      title: 'Rye starter notes',
      content: 'Switch levain feed to dark rye flour before weekend bake.'
    })
    expect(personal.search('sourdough', { engine: 'personal' })).toEqual([])
    expect(personal.search('levain rye', { engine: 'personal' })[0]?.entry.id).toBe('p-1')

    // Direct standalone instances honour close()
    const standaloneP = new PersonalMemoryLayer({ inMemory: true })
    const standaloneW = new WorkMemoryLayer({ inMemory: true })
    standaloneP.close()
    standaloneW.close()
    expect(() => standaloneP.list({ engine: 'personal' })).toThrowError(
      expect.objectContaining({ code: 'LAYER_CLOSED' })
    )
    expect(() =>
      standaloneW.list({ engine: 'work', tenantId: 't', workspaceId: 'w' })
    ).toThrowError(expect.objectContaining({ code: 'LAYER_CLOSED' }))
  })

  it('wires default singleton router via configureMemoryLayers, getMemoryLayer, and closeAll', () => {
    const singletonDir = join(tempDir, 'singleton')
    configureMemoryLayers({ baseDir: singletonDir, now: () => clockMs })

    const p = getMemoryLayer('personal')
    const w = getMemoryLayer('work')
    expect(p.dbPath).toBe(join(singletonDir, PERSONAL_MEMORY_DB_FILE))
    expect(w.dbPath).toBe(join(singletonDir, WORK_MEMORY_DB_FILE))

    p.write(makePersonalWrite({ id: 'sg-p' }))
    w.write(makeWorkWrite({ id: 'sg-w' }))
    expect(p.stats().totalEntries).toBe(1)
    expect(w.stats().totalEntries).toBe(1)
    expect(w.stats().auditLogCount).toBe(1)

    // Invalid engine id throws CROSS_ENGINE_ACCESS
    expect(() =>
      getMemoryLayer('shared' as unknown as 'personal')
    ).toThrowError(expect.objectContaining({ code: 'CROSS_ENGINE_ACCESS' }))

    closeAll()
    // Re-opening after closeAll creates fresh handles backed by persisted SQLite files
    const pReopened = getMemoryLayer('personal')
    expect(pReopened.stats().totalEntries).toBe(1)
    closeAll()
  })
})
