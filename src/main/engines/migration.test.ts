/**
 * Engine migration contract: pre-engine records gain an engineId by mode
 * (cowork → work, else personal), existing ids are kept, history and every
 * other field are untouched, a backup is written before the change, the run
 * is idempotent, and rollback restores the original bytes.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { engineForMode, migrateToEngines, rollbackEngineMigration } from './migration'

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), 'si-migration-'))
}

const TEAMMATES = join('teammates', 'teammates.json')

function writeStore(root: string, value: unknown): string {
  const file = join(root, TEAMMATES)
  mkdirSync(join(file, '..'), { recursive: true })
  const raw = JSON.stringify(value, null, 2)
  writeFileSync(file, raw, 'utf8')
  return raw
}

const record = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Mate ${id}`,
  job: 'Helper',
  instructions: '',
  isPrimary: false,
  status: 'ready',
  reportsTo: null,
  proposedBy: null,
  proposalDecidedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra
})

describe('engineForMode', () => {
  it('maps the old modes onto engines', () => {
    expect(engineForMode('cowork')).toBe('work')
    expect(engineForMode('chat')).toBe('personal')
    expect(engineForMode(undefined)).toBe('personal')
  })
})

describe('migrateToEngines', () => {
  it('fills a missing engine (by mode) and keeps everything else', async () => {
    const root = makeRoot()
    const original = writeStore(root, {
      version: 1,
      teammates: [record('a'), record('b', { mode: 'cowork' }), record('c', { engineId: 'personal' })],
      facts: [{ id: 'f1', teammateId: 'a', kind: 'fact', text: 'keep me' }]
    })

    const result = await migrateToEngines(root)
    expect(result.ran).toBe(true)
    expect(result.changed).toBe(2)

    const after = JSON.parse(readFileSync(join(root, TEAMMATES), 'utf8'))
    expect(after.teammates.map((t: { engineId: string }) => t.engineId)).toEqual(['personal', 'work', 'personal'])
    expect(after.teammates[0]).toMatchObject({ id: 'a', name: 'Mate a', status: 'ready' })
    expect(after.facts).toEqual([{ id: 'f1', teammateId: 'a', kind: 'fact', text: 'keep me' }])

    // The backup holds the exact pre-migration bytes.
    const backup = readFileSync(join(result.marker!.backupDir, TEAMMATES), 'utf8')
    expect(backup).toBe(original)
  })

  it('is idempotent: a second run does nothing', async () => {
    const root = makeRoot()
    writeStore(root, { version: 1, teammates: [record('a')], facts: [] })
    const first = await migrateToEngines(root)
    const second = await migrateToEngines(root)
    expect(first.ran).toBe(true)
    expect(second.ran).toBe(false)
    expect(second.changed).toBe(0)
  })

  it('never rewrites an engine a record already carries, even an unknown one', async () => {
    const root = makeRoot()
    writeStore(root, {
      version: 1,
      teammates: [
        record('a', { mode: 'chat', engineId: 'work' }),
        record('b', { mode: 'cowork', engineId: 'future-engine' }),
        record('c', { mode: 'cowork', engineId: 'personal' })
      ],
      facts: []
    })

    const result = await migrateToEngines(root)
    expect(result.changed).toBe(0)

    const after = JSON.parse(readFileSync(join(root, TEAMMATES), 'utf8'))
    expect(after.teammates.map((t: { engineId: string }) => t.engineId)).toEqual([
      'work',
      'future-engine',
      'personal'
    ])
  })

  it('marks an empty install so a later run stays a no-op', async () => {
    const root = makeRoot()
    const result = await migrateToEngines(root)
    expect(result.ran).toBe(true)
    expect(result.changed).toBe(0)
    expect((await migrateToEngines(root)).ran).toBe(false)
  })

  it('refuses a store of the wrong shape without changing it', async () => {
    const root = makeRoot()
    const raw = writeStore(root, { version: 1, nope: true })
    await expect(migrateToEngines(root)).rejects.toThrow(/nothing was changed/)
    expect(readFileSync(join(root, TEAMMATES), 'utf8')).toBe(raw)
  })

  it('refuses a store that is not valid JSON without changing it', async () => {
    const root = makeRoot()
    const file = join(root, TEAMMATES)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '{ not json', 'utf8')
    await expect(migrateToEngines(root)).rejects.toThrow(/nothing was changed/)
    expect(readFileSync(file, 'utf8')).toBe('{ not json')
  })

  it('refuses a teammate list with a non-object entry without changing it', async () => {
    const root = makeRoot()
    const raw = writeStore(root, { version: 1, teammates: [record('a'), null], facts: [] })
    await expect(migrateToEngines(root)).rejects.toThrow(/entry 1 is not an object/)
    expect(readFileSync(join(root, TEAMMATES), 'utf8')).toBe(raw)
  })

  it('sets a corrupt marker aside and migrates again instead of wedging', async () => {
    const root = makeRoot()
    writeStore(root, { version: 1, teammates: [record('a')], facts: [] })
    const enginesDir = join(root, 'engines')
    mkdirSync(enginesDir, { recursive: true })
    writeFileSync(join(enginesDir, 'migration-marker.json'), '{ not json', 'utf8')

    const result = await migrateToEngines(root)
    expect(result.ran).toBe(true)
    expect(result.changed).toBe(1)
    expect(
      readdirSync(enginesDir).some((name) => name.startsWith('migration-marker.json.invalid-'))
    ).toBe(true)
    expect(JSON.parse(readFileSync(join(root, TEAMMATES), 'utf8')).teammates[0].engineId).toBe(
      'personal'
    )
  })

  it('rolls back to the exact pre-migration bytes and clears the marker', async () => {
    const root = makeRoot()
    const original = writeStore(root, { version: 1, teammates: [record('a')], facts: [] })
    await migrateToEngines(root)
    expect(readFileSync(join(root, TEAMMATES), 'utf8')).not.toBe(original)

    const rollback = await rollbackEngineMigration(root)
    expect(rollback.restored).toEqual([TEAMMATES])
    expect(readFileSync(join(root, TEAMMATES), 'utf8')).toBe(original)

    // With the marker gone a future run may migrate again.
    expect((await migrateToEngines(root)).ran).toBe(true)
  })

  it('rolls back to nothing when no migration ran', async () => {
    expect(await rollbackEngineMigration(makeRoot())).toEqual({ restored: [] })
  })

  it('refuses a tampered marker that names a path outside the data root', async () => {
    const root = makeRoot()
    const enginesDir = join(root, 'engines')
    const backupDir = join(enginesDir, 'backups', 'x')
    mkdirSync(backupDir, { recursive: true })
    const escapeRel = `../escaped-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`
    writeFileSync(
      join(enginesDir, 'migration-marker.json'),
      JSON.stringify({ version: 1, ranAt: '2026-01-01T00:00:00.000Z', backupDir, files: [escapeRel] }),
      'utf8'
    )

    await expect(rollbackEngineMigration(root)).rejects.toThrow(/outside the data root/)
    expect(existsSync(join(root, escapeRel))).toBe(false)
  })

  it('refuses a tampered marker whose backup directory is outside the data root', async () => {
    const root = makeRoot()
    const outside = makeRoot()
    mkdirSync(join(outside, 'teammates'), { recursive: true })
    writeFileSync(join(outside, TEAMMATES), 'injected', 'utf8')
    const enginesDir = join(root, 'engines')
    mkdirSync(enginesDir, { recursive: true })
    writeFileSync(
      join(enginesDir, 'migration-marker.json'),
      JSON.stringify({
        version: 1,
        ranAt: '2026-01-01T00:00:00.000Z',
        backupDir: outside,
        files: [TEAMMATES]
      }),
      'utf8'
    )

    await expect(rollbackEngineMigration(root)).rejects.toThrow(/outside the data root/)
    expect(existsSync(join(root, TEAMMATES))).toBe(false)
  })

  it('refuses a malformed marker instead of guessing, and keeps it', async () => {
    const root = makeRoot()
    const enginesDir = join(root, 'engines')
    mkdirSync(enginesDir, { recursive: true })
    const markerPath = join(enginesDir, 'migration-marker.json')
    writeFileSync(markerPath, JSON.stringify({ version: 1, files: 'nope' }), 'utf8')

    await expect(rollbackEngineMigration(root)).rejects.toThrow(/not the expected shape/)
    expect(existsSync(markerPath)).toBe(true)
  })
})
