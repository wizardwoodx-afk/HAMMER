import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { CryptoShredder, DsarQueue, RetentionSweeper, type DsarRequest, type RetainedObject } from './shred'

/**
 * Regression: DSAR ids embed caller text (`subjectId.slice(0, 12)`) and the
 * requested scopes are caller-supplied, but the evidence receipt path was a
 * raw `join(evidenceDir, `${id}-${scope}.json`)`. A subject id or scope with
 * `..` segments wrote outside the evidence directory.
 */

let root = ''
let evidenceDir = ''

function memoryStore<T>() {
  let data: T[] | null = null
  return {
    async read(): Promise<T[] | null> {
      return data
    },
    async write(next: T[]): Promise<void> {
      data = next
    }
  }
}

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...filesUnder(full))
    else out.push(full)
  }
  return out
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'selfimpulse-shred-'))
  evidenceDir = join(root, 'evidence')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('DSAR evidence paths', () => {
  it('keeps erasure receipts inside the evidence directory for hostile ids and scopes', async () => {
    const queue = new DsarQueue({
      store: memoryStore<DsarRequest>(),
      evidenceDir,
      shredder: new CryptoShredder({ keyManager: { destroyScope: async () => 1 } })
    })
    const id = await queue.open('erasure', '../../escape', ['../../outside', 'ok/scope'])
    await queue.execute(id)

    const written = filesUnder(evidenceDir)
    expect(written.length).toBe(2)
    for (const file of written) {
      expect(file.startsWith(evidenceDir + sep)).toBe(true)
    }
    // Nothing landed beside the evidence directory.
    expect(readdirSync(root)).toEqual(['evidence'])
    const request = (await queue.list()).find((entry) => entry.id === id)
    expect(request?.status).toBe('completed')
    expect(request?.evidence).toHaveLength(2)
  })

  it('keeps rejection evidence inside the evidence directory', async () => {
    const queue = new DsarQueue({
      store: memoryStore<DsarRequest>(),
      evidenceDir,
      shredder: new CryptoShredder({ keyManager: { destroyScope: async () => 1 } })
    })
    const id = await queue.open('access', '../../escape', [])
    await queue.reject(id, 'not verifiable')

    const written = filesUnder(evidenceDir)
    expect(written).toHaveLength(1)
    expect(written[0]!.startsWith(evidenceDir + sep)).toBe(true)
    expect(existsSync(written[0]!)).toBe(true)
  })
})

describe('retention sweeper', () => {
  it('shreds expired objects but honors legal holds', async () => {
    const registry = memoryStore<RetainedObject>()
    const shredded: string[] = []
    const sweeper = new RetentionSweeper({
      registry,
      shredder: new CryptoShredder({
        keyManager: {
          destroyScope: async (_domain, scope) => {
            shredded.push(scope)
            return 1
          }
        }
      })
    })
    const past = new Date(Date.now() - 1000).toISOString()
    const future = new Date(Date.now() + 60_000).toISOString()
    await registry.write([
      { id: 'a', scope: 'expired', domain: 'workspace', retentionClass: 'diagnostic', keepUntil: past, legalHold: false, notedAt: past },
      { id: 'b', scope: 'held', domain: 'workspace', retentionClass: 'audit-trail', keepUntil: past, legalHold: true, notedAt: past },
      { id: 'c', scope: 'recent', domain: 'workspace', retentionClass: 'diagnostic', keepUntil: future, legalHold: false, notedAt: past }
    ])

    const report = await sweeper.sweep()
    expect(shredded).toEqual(['expired'])
    expect(report.held.map((entry) => entry.scope)).toEqual(['held'])
    expect((await registry.read())?.map((entry) => entry.scope).sort()).toEqual(['held', 'recent'])
  })
})
