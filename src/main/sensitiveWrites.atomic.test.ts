/**
 * C004 — sensitive state must never be observed half-written.
 *
 * The kill switch, the receipt signer's key, the credential vault and the auth
 * secret store are all "the old value or the new value, never a mixture"
 * artefacts. A torn write is not a cosmetic bug there: a truncated kill switch
 * reads as disengaged, a truncated key file silently turns receipts unsigned,
 * and a truncated vault looks like every saved credential was lost.
 *
 * These tests pin the property at the two levels that matter:
 *   1. the atomic primitive itself (replace, no temp left, target intact on
 *      failure);
 *   2. the sensitive call sites (the kill-switch store writes its copies through
 *      it and fails closed, with no partial state).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Only the synchronous rename is replaced, and only to make it fail: the async
// helper uses `fs.promises.rename`, which is untouched, so this does not change
// what the rest of the suite exercises.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, renameSync: vi.fn(actual.renameSync) }
})

import { atomicWriteFileSync } from './atomic'
import { fileKillSwitchStore } from './nomos'
import { useKillSwitchAnchorFile, writeKillSwitchAnchorSync, readKillSwitchAnchorSync } from './nomos/killAnchor'

let directory = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'si-sensitive-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

const tempsIn = (dir: string): string[] => readdirSync(dir).filter((name) => name.includes('.tmp'))

describe('the atomic primitive', () => {
  it('replaces the target and leaves no temporary file behind', () => {
    const file = join(directory, 'state.json')
    atomicWriteFileSync(file, 'old')
    atomicWriteFileSync(file, 'new')
    expect(readFileSync(file, 'utf8')).toBe('new')
    expect(tempsIn(directory)).toEqual([])
  })

  it('leaves the previous value intact when the replace keeps failing', () => {
    const file = join(directory, 'state.json')
    atomicWriteFileSync(file, 'old')

    // The helper makes exactly eight replace attempts before giving up; only
    // those are failed, so the real rename applies again afterwards.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      vi.mocked(renameSync).mockImplementationOnce(() => {
        throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
      })
    }

    expect(() => atomicWriteFileSync(file, 'new')).toThrow(/EBUSY/)
    expect(readFileSync(file, 'utf8'), 'the target must survive a failed replace').toBe('old')
    expect(tempsIn(directory), 'a failed write must clean up its temporary').toEqual([])
  })
})

describe('the kill-switch store', () => {
  it('writes both copies and the ledger without leaving a partial state', () => {
    const file = join(directory, 'kill-switch.json')
    const store = fileKillSwitchStore(file)

    store.save({
      engaged: true,
      reason: 'integration test',
      at: '2026-11-12T00:00:00.000Z',
      by: 'tester'
    })

    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      engaged: true,
      reason: 'integration test',
      by: 'tester'
    })
    expect(JSON.parse(readFileSync(`${file}.mirror`, 'utf8')).engaged).toBe(true)
    expect(readFileSync(`${file}.ledger`, 'utf8').trim().split('\n')).toHaveLength(1)
    expect(tempsIn(directory), 'no temporary may survive a successful save').toEqual([])
    expect(store.load()?.engaged).toBe(true)
  })

  it('fails closed and writes no mirror when the first copy cannot be written', () => {
    // A regular file where the directory should be: mkdir fails before any
    // state is touched.
    const blocker = join(directory, 'blocker')
    writeFileSync(blocker, 'not a directory', 'utf8')
    const file = join(blocker, 'kill-switch.json')
    const store = fileKillSwitchStore(file)

    expect(() =>
      store.save({ engaged: true, reason: 'x', at: '2026-11-12T00:00:00.000Z', by: 'tester' })
    ).toThrow()
    expect(existsSync(`${file}.mirror`), 'a failed save must not leave a second copy').toBe(false)
  })
})

describe('the external kill-switch anchor', () => {
  it('round-trips an engagement through an atomic write', () => {
    const anchor = join(directory, 'kill-switch.anchor.json')
    const restore = useKillSwitchAnchorFile(anchor)
    try {
      writeKillSwitchAnchorSync('operator request', 'tester', '2026-11-12T00:00:00.000Z')

      const raw = JSON.parse(readFileSync(anchor, 'utf8')) as { payload?: unknown }
      expect(typeof raw.payload).toBe('string')
      expect(readKillSwitchAnchorSync()).toMatchObject({
        engaged: true,
        reason: 'operator request',
        by: 'tester'
      })
      expect(tempsIn(directory), 'the anchor write must not leave a temporary').toEqual([])
    } finally {
      restore()
    }
  })
})