/**
 * Behavioral tests for `@main/security/lock` (advisory file locks).
 *
 * Uses real tmp directories and real file system contention — including a
 * live-pid holder (this process) and mtime backdating for staleness.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { FileLock, LOCK_STALE_MS } from './lock'
import { SelfImpulseError } from '@shared/contracts'

let dir: string

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'si-lock-'))
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

/** A pid that cannot exist on any mainstream system (way past pid_max). */
const DEAD_PID = 2_000_000_000

async function expectErrorCode(fn: () => unknown, code: string): Promise<void> {
  let thrown: unknown
  try {
    await fn()
  } catch (e) {
    thrown = e
  }
  expect(thrown).toBeInstanceOf(SelfImpulseError)
  expect((thrown as SelfImpulseError).code).toBe(code)
}

async function writeHolderLock(lockPath: string, pid: number): Promise<void> {
  const content = {
    id: 'someone-elses-lock',
    pid,
    host: os.hostname(),
    acquiredAt: new Date().toISOString()
  }
  await fs.writeFile(lockPath, JSON.stringify(content), 'utf8')
}

describe('FileLock acquire/release', () => {
  it('creates the lock file atomically with identifying content', async () => {
    const lockPath = path.join(dir, 'test.lock')
    const lock = await FileLock.acquire(lockPath, 1000)

    expect(lock.isHeld()).toBe(true)
    expect(lock.path).toBe(lockPath)
    expect(typeof lock.id).toBe('string')

    const raw = await fs.readFile(lockPath, 'utf8')
    const parsed = JSON.parse(raw) as { id: string; pid: number; host: string; acquiredAt: string }
    expect(parsed.id).toBe(lock.id)
    expect(parsed.pid).toBe(process.pid)
    expect(parsed.host).toBe(os.hostname())
    expect(Number.isNaN(Date.parse(parsed.acquiredAt))).toBe(false)
    expect(lock.acquiredAt).toBe(parsed.acquiredAt)

    await lock.release()
  })

  it('release unlinks the file and is idempotent', async () => {
    const lockPath = path.join(dir, 'idempotent.lock')
    const lock = await FileLock.acquire(lockPath, 1000)
    await lock.release()
    await expect(fs.stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(lock.isHeld()).toBe(false)

    // Second and third release are no-ops, not errors.
    await lock.release()
    await lock.release()
  })

  it('allows reacquire after release', async () => {
    const lockPath = path.join(dir, 'cycle.lock')
    const first = await FileLock.acquire(lockPath, 1000)
    await first.release()
    const second = await FileLock.acquire(lockPath, 1000)
    expect(second.isHeld()).toBe(true)
    await second.release()
  })

  it('times out with STORAGE_LOCK_HELD while another live holder keeps it', async () => {
    const lockPath = path.join(dir, 'held.lock')
    const holder = await FileLock.acquire(lockPath, 10_000)

    await expectErrorCode(() => FileLock.acquire(lockPath, 250), 'STORAGE_LOCK_HELD')

    // The live holder's lock file must be untouched by the failed acquire.
    await fs.stat(holder.path) // still present
    await holder.release()
  })

  it('rejects a second concurrent acquire exactly once', async () => {
    const lockPath = path.join(dir, 'race.lock')
    const results = await Promise.allSettled([
      FileLock.acquire(lockPath, 5_000),
      FileLock.acquire(lockPath, 300)
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const reason = rejected[0]
    if (reason.status === 'rejected') {
      expect(reason.reason).toBeInstanceOf(SelfImpulseError)
      expect((reason.reason as SelfImpulseError).code).toBe('STORAGE_LOCK_HELD')
    }
    if (fulfilled[0].status === 'fulfilled') {
      await fulfilled[0].value.release()
    }
  })

  it('treats timeoutMs 0 as a single attempt', async () => {
    const lockPath = path.join(dir, 'single.lock')
    await writeHolderLock(lockPath, process.pid)
    await expectErrorCode(() => FileLock.acquire(lockPath, 0), 'STORAGE_LOCK_HELD')
  })

  it('validates its inputs', async () => {
    await expectErrorCode(() => FileLock.acquire('', 100), 'INVALID_INPUT')
    await expectErrorCode(() => FileLock.acquire(path.join(dir, 'x.lock'), -5), 'INVALID_INPUT')
    await expectErrorCode(() => FileLock.acquire(path.join(dir, 'x.lock'), Number.NaN), 'INVALID_INPUT')
  })

  it('creates missing parent directories on demand', async () => {
    const lockPath = path.join(dir, 'deeply', 'nested', 'tree.lock')
    const lock = await FileLock.acquire(lockPath, 1000)
    await fs.stat(lockPath)
    await lock.release()
  })
})

describe('staleness detection', () => {
  it('takes over a lock whose holder pid is gone (fresh mtime)', async () => {
    const lockPath = path.join(dir, 'deadpid.lock')
    await writeHolderLock(lockPath, DEAD_PID)

    const lock = await FileLock.acquire(lockPath, 2_000)
    expect(lock.isHeld()).toBe(true)

    // Takeover replaced the previous holder's file with our own.
    const raw = await fs.readFile(lockPath, 'utf8')
    expect((JSON.parse(raw) as { id: string }).id).toBe(lock.id)
    await lock.release()
  })

  it('takes over a lock whose mtime is past LOCK_STALE_MS (holder pid alive)', async () => {
    const lockPath = path.join(dir, 'stale-mtime.lock')
    await writeHolderLock(lockPath, process.pid)

    const ancient = new Date(Date.now() - LOCK_STALE_MS * 4)
    await fs.utimes(lockPath, ancient, ancient)

    const lock = await FileLock.acquire(lockPath, 2_000)
    expect(lock.isHeld()).toBe(true)
    await lock.release()
  })

  it('takes over an unparseable lock file once mtime goes stale', async () => {
    const lockPath = path.join(dir, 'garbage.lock')
    await fs.writeFile(lockPath, 'not json at all', 'utf8')
    const ancient = new Date(Date.now() - LOCK_STALE_MS * 4)
    await fs.utimes(lockPath, ancient, ancient)

    const lock = await FileLock.acquire(lockPath, 2_000)
    expect(lock.isHeld()).toBe(true)
    await lock.release()
  })

  it('does not take over a fresh lock held by a live pid', async () => {
    const lockPath = path.join(dir, 'fresh.lock')
    await writeHolderLock(lockPath, process.pid)
    // mtime is fresh and the pid (ours) is alive: must time out, not steal.
    await expectErrorCode(() => FileLock.acquire(lockPath, 200), 'STORAGE_LOCK_HELD')
  })

  it('waits out a transient holder and acquires after it releases', async () => {
    const lockPath = path.join(dir, 'transient.lock')
    const holder = await FileLock.acquire(lockPath, 10_000)
    const pending = FileLock.acquire(lockPath, 3_000)
    // Release while the second acquire is backing off.
    setTimeout(() => void holder.release(), 60)
    const acquired = await pending
    expect(acquired.isHeld()).toBe(true)
    await acquired.release()
  })
})

describe('takeover ownership semantics', () => {
  it('release by an overtaken holder leaves the new holder intact', async () => {
    const lockPath = path.join(dir, 'takeover.lock')
    const original = await FileLock.acquire(lockPath, 10_000)

    // Make the original stale, then let a new holder take it over.
    const ancient = new Date(Date.now() - LOCK_STALE_MS * 4)
    await fs.utimes(lockPath, ancient, ancient)
    const successor = await FileLock.acquire(lockPath, 2_000)

    // The stale holder releases: must NOT delete the successor's file.
    await original.release()
    const raw = await fs.readFile(lockPath, 'utf8')
    expect((JSON.parse(raw) as { id: string }).id).toBe(successor.id)

    await successor.release()
    await expect(fs.stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('bumps the generation marker on takeover', async () => {
    const lockPath = path.join(dir, 'generation.lock')
    const original = await FileLock.acquire(lockPath, 10_000)
    const before = JSON.parse(await fs.readFile(lockPath, 'utf8')) as { generation: number }
    expect(before.generation).toBe(0)

    const ancient = new Date(Date.now() - LOCK_STALE_MS * 4)
    await fs.utimes(lockPath, ancient, ancient)
    const successor = await FileLock.acquire(lockPath, 2_000)

    const after = JSON.parse(await fs.readFile(lockPath, 'utf8')) as { generation: number }
    expect(after.generation).toBe(before.generation + 1)

    await original.release()
    await fs.stat(lockPath) // still the successor's file
    await successor.release()
  })

  it('release never unlinks a successor lock file that is still empty', async () => {
    const lockPath = path.join(dir, 'empty-successor.lock')
    const original = await FileLock.acquire(lockPath, 10_000)

    const ancient = new Date(Date.now() - LOCK_STALE_MS * 4)
    await fs.utimes(lockPath, ancient, ancient)
    const successor = await FileLock.acquire(lockPath, 2_000)

    // Simulate the successor's O_EXCL create winning but its content not
    // being written yet: the file exists and is empty.
    await fs.writeFile(lockPath, '', 'utf8')
    await original.release()
    await fs.stat(lockPath) // must still exist

    await fs.unlink(lockPath) // drop the simulated half-written file
    await successor.release() // tolerates it being gone
  })

  it('a repeated release cannot unlink a later holder', async () => {
    const lockPath = path.join(dir, 'double-release.lock')
    const first = await FileLock.acquire(lockPath, 1000)
    await first.release()
    const second = await FileLock.acquire(lockPath, 1000)

    await first.release() // stale handle: second release must be a no-op
    await fs.stat(lockPath)
    expect(second.isHeld()).toBe(true)

    await second.release()
    await expect(fs.stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('tolerates release when the lock file was deleted externally', async () => {
    const lockPath = path.join(dir, 'external-delete.lock')
    const lock = await FileLock.acquire(lockPath, 1000)
    await fs.unlink(lockPath)
    await lock.release() // must not throw
  })
})
