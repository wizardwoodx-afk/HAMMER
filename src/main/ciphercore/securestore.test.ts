import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { utf8 } from './bytes'
import { KeyManager } from './hierarchy'
import {
  BlindIndex,
  blindIndexTestKey,
  EncryptedEventLog,
  EncryptedJsonFile,
  normalizeIndexTerm,
  SECURE_STORE_VERSION,
  type EnvelopeKeySource
} from './securestore'

const dirs: string[] = []
function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-cipher-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const keychain = {
  encrypt: (plain: Uint8Array) => new Uint8Array(plain.map((b) => b ^ 0x5a)),
  decrypt: (data: Uint8Array) => new Uint8Array(data.map((b) => b ^ 0x5a))
}

async function keys(): Promise<EnvelopeKeySource> {
  const km = new KeyManager({ dir: freshDir(), keychain })
  await km.init(true)
  return km
}

interface Doc {
  counter: number
  label: string
}

describe('EncryptedJsonFile', () => {
  it('round-trips a document and persists ciphertext only', async () => {
    const dir = freshDir()
    const path = join(dir, 'doc.json')
    const file = new EncryptedJsonFile<Doc>({ path, keys: await keys(), scope: 'settings' })
    expect(await file.read()).toBeNull()

    await file.write({ counter: 1, label: 'first' })
    expect(await file.read()).toEqual({ counter: 1, label: 'first' })

    const raw = readFileSync(path, 'utf-8')
    expect(raw).not.toContain('first')
    const parsed = JSON.parse(raw) as { v: number; kind: string; envelope: { kid: string; box: string } }
    expect(parsed.v).toBe(SECURE_STORE_VERSION)
    expect(parsed.kind).toBe('json')
    expect(parsed.envelope.kid).toBe('workspace/settings/1')
    expect(parsed.envelope.box.length).toBeGreaterThan(0)
  })

  it('persists across a fresh key source (same on-disk master)', async () => {
    const keyDir = freshDir()
    const km = new KeyManager({ dir: keyDir, keychain })
    await km.init(true)
    const path = join(freshDir(), 'persisted.json')
    await new EncryptedJsonFile<Doc>({ path, keys: km, scope: 'settings' }).write({ counter: 7, label: 'kept' })

    const reopened = new KeyManager({ dir: keyDir, keychain })
    await reopened.init(false)
    const file = new EncryptedJsonFile<Doc>({ path, keys: reopened, scope: 'settings' })
    expect(await file.read()).toEqual({ counter: 7, label: 'kept' })
  })

  it('updates atomically via read-modify-write', async () => {
    const file = new EncryptedJsonFile<Doc>({ path: join(freshDir(), 'u.json'), keys: await keys(), scope: 'settings' })
    await file.update(() => ({ counter: 1, label: 'a' }))
    const next = await file.update((current) => ({ counter: (current?.counter ?? 0) + 1, label: 'b' }))
    expect(next).toEqual({ counter: 2, label: 'b' })
    expect(await file.read()).toEqual({ counter: 2, label: 'b' })
  })

  it('serializes concurrent updates so no read-modify-write is lost', async () => {
    const file = new EncryptedJsonFile<Doc>({
      path: join(freshDir(), 'concurrent.json'),
      keys: await keys(),
      scope: 'settings'
    })
    await file.write({ counter: 0, label: 'start' })
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        file.update((current) => ({
          counter: (current?.counter ?? 0) + 1,
          label: `update-${index}`
        }))
      )
    )
    /* Without serialization every update read counter 0 and the last write
     * won, leaving 1. In call order each update must see the previous one. */
    expect(results.map((entry) => entry.counter)).toEqual([1, 2, 3, 4, 5])
    expect(await file.read()).toEqual({ counter: 5, label: 'update-4' })
  })

  it('fails closed when the document is tampered with', async () => {
    const path = join(freshDir(), 't.json')
    const source = await keys()
    await new EncryptedJsonFile<Doc>({ path, keys: source, scope: 'settings' }).write({ counter: 1, label: 'x' })
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as { envelope: { box: string } }
    raw.envelope.box = raw.envelope.box.slice(0, -4) + 'AAAA'
    const { writeFileSync } = await import('node:fs')
    writeFileSync(path, JSON.stringify(raw))
    const file = new EncryptedJsonFile<Doc>({ path, keys: source, scope: 'settings' })
    await expect(file.read()).rejects.toThrow()
    expect(existsSync(path)).toBe(true)
  })
})

describe('EncryptedEventLog', () => {
  it('appends sealed bodies with plaintext metadata and reloads them', async () => {
    const path = join(freshDir(), 'events.jsonl')
    const source = await keys()
    const log = new EncryptedEventLog({ path, keys: source, scope: 'runs' })
    expect((await log.load()).count).toBe(0)
    await log.append('run.started', { runId: 'r1', secretNote: 'do-not-leak' })
    await log.append('run.finished', { runId: 'r1' })

    const raw = readFileSync(path, 'utf-8')
    expect(raw).not.toContain('do-not-leak')
    expect(raw).toContain('"kind":"run.started"')

    const reopened = new EncryptedEventLog({ path, keys: source, scope: 'runs' })
    expect(await reopened.load()).toEqual({ count: 2, headSeq: 2 })
    const rows = await reopened.readAll()
    expect(rows.map((row) => row.seq)).toEqual([1, 2])
    expect(rows[0]!.body).toEqual({ runId: 'r1', secretNote: 'do-not-leak' })
  })
})

describe('BlindIndex', () => {
  it('searches by normalized term without storing the term', async () => {
    const path = join(freshDir(), 'index.json')
    const index = new BlindIndex({ path, keys: blindIndexTestKey(utf8('workspace-key')) })
    await index.load()
    await index.put('doc-1', 'Ünïcode Café')
    await index.put('doc-2', 'other value')

    expect(index.search('unicode cafe')).toEqual(['doc-1'])
    expect(index.search('other   VALUE'.replace(/\s+/g, ' '))).toEqual(['doc-2'])
    expect(index.search('missing')).toEqual([])

    const raw = readFileSync(path, 'utf-8')
    expect(raw).not.toContain('Café')
    expect(raw).not.toContain('unicode cafe')
    // Ids are the map keys; only the indexed term is hidden behind the digest.
    expect(JSON.parse(raw)).toHaveProperty('doc-1')
  })

  it('reloads the persisted map and supports removal', async () => {
    const path = join(freshDir(), 'index.json')
    const key = blindIndexTestKey(utf8('workspace-key'))
    const index = new BlindIndex({ path, keys: key })
    await index.put('doc-1', 'alpha')
    await index.put('doc-2', 'beta')

    const reloaded = new BlindIndex({ path, keys: key })
    expect(await reloaded.load()).toBe(2)
    expect(reloaded.search('beta')).toEqual(['doc-2'])
    expect(await reloaded.remove('doc-2')).toBe(true)
    expect(await reloaded.remove('doc-2')).toBe(false)
    expect(reloaded.search('beta')).toEqual([])
  })

  it('cannot be searched across workspaces', async () => {
    const path = join(freshDir(), 'index.json')
    const a = new BlindIndex({ path, keys: blindIndexTestKey(utf8('workspace-a')) })
    await a.put('doc-1', 'alpha')
    const b = new BlindIndex({ path, keys: blindIndexTestKey(utf8('workspace-b')) })
    await b.load()
    expect(b.search('alpha')).toEqual([])
  })

  it('normalizes terms stably and rejects bad ids', async () => {
    expect(normalizeIndexTerm('  HÉLLO  ')).toBe('hello')
    const index = new BlindIndex({ path: join(freshDir(), 'i.json'), keys: blindIndexTestKey(utf8('k')) })
    await expect(index.put('bad id!', 'x')).rejects.toThrow()
  })
})
