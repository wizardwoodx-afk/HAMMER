/**
 * SelfImpulse — behavioral tests for `@main/durable/groupcommit`.
 *
 * The group-commit log is the durability primitive under the journal writer,
 * so the tests prove both halves of its contract against a real file:
 * coalescing (N concurrent appends cost far fewer than N writes/fsyncs) and
 * durability (every resolved append's bytes are on disk, in call order).
 */

import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { GroupCommitLog } from './groupcommit'
import { ManualScheduler } from './scheduler'

let dir: string
let path: string
let handle: FileHandle
let log: GroupCommitLog

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-gc-'))
  path = join(dir, 'data.bin')
  handle = await open(path, 'w+')
  log = new GroupCommitLog(handle, 0)
})

afterEach(async () => {
  await log.close().catch(() => undefined)
  await handle.close().catch(() => undefined)
  await rm(dir, { recursive: true, force: true })
})

describe('GroupCommitLog', () => {
  it('assigns contiguous offsets synchronously and writes them in order', async () => {
    const first = log.append(Buffer.from('alpha'))
    const second = log.append(Buffer.from('beta'))
    expect(log.logicalOffset).toBe(9)
    expect(await first).toBe(0)
    expect(await second).toBe(5)
    expect((await readFile(path)).toString('utf8')).toBe('alphabeta')
  })

  it('coalesces concurrent durable appends into far fewer writes and fsyncs', async () => {
    const appends: Array<Promise<number>> = []
    for (let i = 0; i < 64; i++) appends.push(log.append(Buffer.from(`[${i}]`)))
    await Promise.all(appends)
    const stats = log.stats()
    expect(stats.writes).toBeLessThan(64)
    expect(stats.fsyncs).toBeLessThan(64)
    expect(stats.fsyncs).toBeGreaterThanOrEqual(1)
    const text = (await readFile(path)).toString('utf8')
    for (let i = 0; i < 64; i++) expect(text).toContain(`[${i}]`)
    expect(text).toBe(Array.from({ length: 64 }, (_, i) => `[${i}]`).join(''))
  })

  it('resolves non-durable appends after the write without demanding an fsync', async () => {
    await log.append(Buffer.from('deferred-a'), { durable: false })
    const afterDeferred = log.stats()
    expect(afterDeferred.fsyncs).toBe(0)
    expect((await readFile(path)).toString('utf8')).toBe('deferred-a')
    await log.append(Buffer.from('durable-b'))
    expect(log.stats().fsyncs).toBe(1)
    expect((await readFile(path)).toString('utf8')).toBe('deferred-adurable-b')
  })

  it('idle-flushes deferred data when the injected timer fires', async () => {
    const scheduler = new ManualScheduler()
    const timed = new GroupCommitLog(handle, log.logicalOffset, { flushIntervalMs: 25, scheduler })
    const pending = timed.append(Buffer.from('later'), { durable: false })
    // The deferred append is not written eagerly while the timer is armed.
    expect(timed.stats().writes).toBe(0)
    scheduler.advance(25)
    await pending
    expect(timed.stats().writes).toBe(1)
    expect((await readFile(path)).toString('utf8')).toBe('later')
    await timed.close()
  })

  it('drains on close and rejects later appends', async () => {
    const pending = log.append(Buffer.from('last'))
    await log.close()
    await pending
    expect((await readFile(path)).toString('utf8')).toBe('last')
    await expect(log.append(Buffer.from('nope'))).rejects.toSatisfy(isSelfImpulseError)
  })

  it('poisons after an I/O failure: every later append rejects', async () => {
    await handle.close()
    await expect(log.append(Buffer.from('boom'))).rejects.toMatchObject({ code: 'STORAGE_WRITE_FAILED' })
    expect(log.isPoisoned).toBe(true)
    await expect(log.append(Buffer.from('again'))).rejects.toMatchObject({ code: 'STORAGE_WRITE_FAILED' })
    // Re-open so afterEach can close cleanly.
    handle = await open(path, 'r')
  })

  it('rejects empty chunks and bad offsets at the boundary', () => {
    expect(() => log.append(new Uint8Array(0))).toThrow(/non-empty/)
    expect(() => new GroupCommitLog(handle, -1)).toThrow(/non-negative/)
  })

  it('reports written bytes through stats and durableOffset', async () => {
    await log.append(Buffer.from('12345'))
    expect(log.durableOffset).toBe(5)
    expect(log.stats().bytesWritten).toBe(5)
    expect((await stat(path)).size).toBe(5)
  })
})
