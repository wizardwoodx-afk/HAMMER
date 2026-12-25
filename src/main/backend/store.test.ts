/**
 * Corrupt-collection handling: a truncated/corrupt JSON file must be
 * quarantined (bytes preserved, error logged), never silently replaced
 * by the fallback and then overwritten by the next save.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendStore, Collection } from './store'

describe('backend Collection corrupt-file handling', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'si-backend-store-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('quarantines corrupt JSON instead of overwriting it with the fallback', () => {
    const file = join(dir, 'sessions.json')
    writeFileSync(file, '{"id":"keep-me","title":"truncated', 'utf8')
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const store = new BackendStore(dir)
    expect(store.sessions.all()).toEqual([])

    const siblings = readdirSync(dir)
    const quarantined = siblings.filter((name) => name.startsWith('sessions.json.corrupt-'))
    expect(quarantined).toHaveLength(1)
    expect(existsSync(file)).toBe(false)
    expect(errSpy.mock.calls.flat().join(' ')).toMatch(/corrupt collection file/)
  })

  it('loads a healthy collection unchanged', () => {
    const file = join(dir, 'sessions.json')
    writeFileSync(
      file,
      JSON.stringify([{ id: 's1', title: 'ok', agentId: 'a1', createdAt: 1, updatedAt: 1, usage: 0 }]),
      'utf8'
    )
    const store = new BackendStore(dir)
    expect(store.sessions.all()).toHaveLength(1)
    expect(readdirSync(dir).filter((n) => n.includes('corrupt'))).toHaveLength(0)
  })

  it('treats a missing file as a fresh collection with no quarantine', () => {
    const store = new BackendStore(dir)
    expect(store.sessions.all()).toEqual([])
    expect(readdirSync(dir).filter((n) => n.includes('corrupt'))).toHaveLength(0)
  })

  it('flushes through a unique temp name and replaces the file', () => {
    const file = join(dir, 'things.json')
    const collection = new Collection<{ id: string }>(file, [])
    collection.insert({ id: 'one' })
    collection.flushNow()
    expect(readdirSync(dir).filter((n) => n.includes('.tmp'))).toHaveLength(0)
    const reloaded = new Collection<{ id: string }>(file, [])
    expect(reloaded.all()).toEqual([{ id: 'one' }])
  })

  it('keeps the in-memory collection and cleans the temp file when a save fails', () => {
    const file = join(dir, 'things.json')
    const collection = new Collection<{ id: string }>(file, [])
    collection.insert({ id: 'one' })
    /* A directory at the destination makes the rename fail — the stand-in
     * for a full disk or a scanner holding the file. */
    mkdirSync(file)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(() => collection.flushNow()).not.toThrow()
    expect(collection.all()).toEqual([{ id: 'one' }])
    expect(readdirSync(dir).filter((n) => n.includes('.tmp'))).toHaveLength(0)
    expect(errSpy.mock.calls.flat().join(' ')).toMatch(/could not save/)

    /* Once the obstruction is gone the next save lands. */
    rmSync(file, { recursive: true })
    collection.flushNow()
    expect(new Collection<{ id: string }>(file, []).all()).toEqual([{ id: 'one' }])
  })
})
