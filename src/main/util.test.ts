import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  atomicWriteJson,
  JsonFileCorruptError,
  newId,
  readJson,
  readJsonTolerant,
  safeJsonParse,
  slugify,
  truncate
} from './util'

let dir = ''

beforeAll(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-util-'))
})

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('readJson', () => {
  it('returns a fallback for a missing file', async () => {
    expect(await readJson(join(dir, 'missing.json'), { fallback: true })).toEqual({
      fallback: true
    })
  })

  it('quarantines malformed JSON instead of serving it as an empty file', async () => {
    const file = join(dir, 'broken.json')
    await fs.writeFile(file, '{not json', 'utf8')
    await expect(readJson(file, [])).rejects.toBeInstanceOf(JsonFileCorruptError)
    /* The bytes are preserved aside so the next write cannot erase them. */
    const aside = (await fs.readdir(dir)).find((name) => name.startsWith('broken.json.corrupt-'))
    expect(aside).toBeTruthy()
    expect(await fs.readFile(join(dir, aside!), 'utf8')).toBe('{not json')
    expect(await readJson(file, [])).toEqual([])
  })

  it('returns a fallback for malformed JSON only when tolerance is explicit', async () => {
    const file = join(dir, 'broken-tolerant.json')
    await fs.writeFile(file, '{not json', 'utf8')
    expect(await readJsonTolerant(file, [])).toEqual([])
  })

  it('parses valid JSON', async () => {
    const file = join(dir, 'valid.json')
    await fs.writeFile(file, JSON.stringify({ hello: 'world' }), 'utf8')
    expect(await readJson(file, null)).toEqual({ hello: 'world' })
  })
})

describe('atomicWriteJson', () => {
  it('creates parent folders and writes formatted JSON', async () => {
    const file = join(dir, 'nested', 'settings.json')
    await atomicWriteJson(file, { theme: 'dark', count: 2 })
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ theme: 'dark', count: 2 })
    const entries = await fs.readdir(join(dir, 'nested'))
    expect(entries.filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('replaces existing content', async () => {
    const file = join(dir, 'replace.json')
    await atomicWriteJson(file, { version: 1 })
    await atomicWriteJson(file, { version: 2 })
    expect(await readJson(file, null)).toEqual({ version: 2 })
  })

  it('uses distinct temporary files for concurrent writers', async () => {
    const file = join(dir, 'concurrent.json')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(123456789)
    try {
      await Promise.all(
        Array.from({ length: 16 }, (_, writer) => atomicWriteJson(file, { writer }))
      )
    } finally {
      clock.mockRestore()
    }
    const saved = await readJson<{ writer: number } | null>(file, null)
    expect(saved?.writer).toBeGreaterThanOrEqual(0)
    expect(saved?.writer).toBeLessThan(16)
    const entries = await fs.readdir(dir)
    expect(
      entries.filter((name) => name.startsWith('concurrent.json.') && name.endsWith('.tmp'))
    ).toEqual([])
  })

  it('survives 64 concurrent writers on one file without throwing', async () => {
    const file = join(dir, 'hammer.json')
    const results = await Promise.allSettled(
      Array.from({ length: 64 }, (_, writer) => atomicWriteJson(file, { writer }))
    )
    expect(results.filter((r) => r.status === 'rejected')).toEqual([])
    const saved = await readJson<{ writer: number } | null>(file, null)
    expect(saved?.writer).toBeGreaterThanOrEqual(0)
    const leftovers = (await fs.readdir(dir)).filter((n) => n.endsWith('.tmp'))
    expect(leftovers).toEqual([])
  })

  it('drops a settled per-file write chain instead of growing the registry', async () => {
    const file = join(dir, 'chain-eviction.json')
    /* The chain registry is module-private; its eviction is observable as a
     * Map delete for this file once the tail settles. */
    const originalDelete = Map.prototype.delete
    const deletedKeys: unknown[] = []
    const spy = vi
      .spyOn(Map.prototype, 'delete')
      .mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
        deletedKeys.push(key)
        return originalDelete.call(this, key)
      })
    try {
      await atomicWriteJson(file, { ok: true })
      // Eviction runs on the microtask after the chain tail settles.
      await new Promise((resolve) => setImmediate(resolve))
      expect(deletedKeys).toContain(file)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('helpers', () => {
  it('builds unique prefixed ids', () => {
    expect(newId('task')).toMatch(/^task_/)
    expect(newId('task')).not.toBe(newId('task'))
    expect(newId()).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('truncates long text with a marker', () => {
    expect(truncate('hello', 10)).toBe('hello')
    const value = truncate('a'.repeat(20), 10)
    expect(value.startsWith('a'.repeat(10))).toBe(true)
    expect(value).toContain('[truncated 10 chars]')
  })

  it('parses JSON safely', () => {
    expect(safeJsonParse<{ a: number }>('{"a":1}')).toEqual({ a: 1 })
    expect(safeJsonParse('nope')).toBeUndefined()
  })

  it('slugifies titles', () => {
    expect(slugify('  Q3 Market Brief! ')).toBe('q3-market-brief')
    expect(slugify('!!!', 'task')).toBe('task')
  })
})
