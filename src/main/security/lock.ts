/**
 * SelfImpulse — advisory inter-process file locks.
 *
 * The storage layer serializes writes to shared JSON files across processes
 * (main process, workers, tests) with lock files created atomically via
 * `O_CREAT | O_EXCL`. Only one `open(path, 'wx')` can win; every loser
 * retries with randomized exponential backoff until a deadline.
 *
 * Crash safety: a holder that dies leaves the file behind, so staleness has
 * two signals — the recorded pid no longer exists on this host, or the lock
 * file's mtime has not been touched for `LOCK_STALE_MS`. A stale lock is
 * taken over with an atomic rename so exactly one waiter can win even if
 * several notice at once.
 *
 * These are advisory locks: cooperating code must acquire the lock to be
 * protected, and a lock never prevents file access by non-cooperating
 * processes. That is exactly the contract needed for `@main/storage`
 * atomic-file serialization.
 */

import { open, mkdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { SelfImpulseError } from '@shared/contracts'

/**
 * A lock file whose mtime is older than this is considered abandoned and
 * may be taken over by the next waiter, regardless of the recorded pid.
 * Holders are expected to finish their critical section in milliseconds;
 * 30 s covers pathological pauses (scrypt on a slow disk, GC storms) without
 * letting a crashed holder block everyone for long.
 *
 * @internal — exported so operators and tests can reason about staleness.
 */
export const LOCK_STALE_MS = 30_000

/** Default acquire timeout when none is given. */
export const DEFAULT_LOCK_TIMEOUT_MS = 10_000

const FIRST_BACKOFF_MS = 20
const BACKOFF_FACTOR = 1.7
const MAX_BACKOFF_MS = 250
/** Random bytes in the takeover graveyard file name (12 hex chars). */
const GRAVEYARD_ID_BYTES = 6

/** What a lock file records so staleness can be decided by other processes. */
interface LockFileContent {
  id: string
  pid: number
  host: string
  acquiredAt: string
  /**
   * Takeover generation: 0 for a fresh lock, bumped every time a stale lock is
   * replaced. A handle may only release the file while its generation is
   * still the one recorded there.
   */
  generation: number
}

/**
 * Advisory lock handle. Obtain via {@link FileLock.acquire}; always pair
 * with {@link FileLock.release} (a `try/finally` around the critical
 * section). Releasing is idempotent and safe after a takeover.
 */
export class FileLock {
  readonly #lockPath: string
  readonly #id: string
  readonly #acquiredAt: Date
  readonly #generation: number
  #released: boolean

  private constructor(lockPath: string, id: string, acquiredAt: Date, generation: number) {
    this.#lockPath = lockPath
    this.#id = id
    this.#acquiredAt = acquiredAt
    this.#generation = generation
    this.#released = false
  }

  /** Absolute (or cwd-relative) path of the underlying lock file. */
  get path(): string {
    return this.#lockPath
  }

  /** Unique id recorded inside the lock file; used to prove ownership on release. */
  get id(): string {
    return this.#id
  }

  /** True until {@link FileLock.release} has been called. */
  isHeld(): boolean {
    return !this.#released
  }

  /** ISO timestamp of the moment this handle won the lock. */
  get acquiredAt(): string {
    return this.#acquiredAt.toISOString()
  }

  /**
   * Acquire the advisory lock at `lockPath`.
   *
   * - Creates the lock file with `O_CREAT | O_EXCL` so exactly one caller
   *   can win, then writes pid/host/id and fsyncs (a crash right after the
   *   create leaves a stale-but-identified file, never a half-written one).
   * - If the file exists, waits with randomized exponential backoff
   *   (jitter avoids thundering-herd lockstep between many waiters).
   * - If the current holder looks dead (pid gone on this host, or mtime
   *   older than {@link LOCK_STALE_MS}), takes the file over via an atomic
   *   rename so only one of the noticing waiters can win.
   *
   * Rejects with `STORAGE_LOCK_HELD` once `timeoutMs` (default 10 s) has
   * elapsed without winning. A `timeoutMs` of 0 performs a single attempt.
   * The parent directory is created when missing.
   */
  static async acquire(lockPath: string, timeoutMs: number = DEFAULT_LOCK_TIMEOUT_MS): Promise<FileLock> {
    if (typeof lockPath !== 'string' || lockPath.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'FileLock.acquire: lockPath must be a non-empty string')
    }
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'FileLock.acquire: timeoutMs must be a non-negative finite number')
    }

    const parent = dirname(lockPath)
    if (parent.length > 0 && parent !== '.') {
      await mkdir(parent, { recursive: true })
    }

    const deadline = Date.now() + timeoutMs
    let backoff = FIRST_BACKOFF_MS

    for (;;) {
      const created = await tryCreateLock(lockPath, 0)
      if (created !== null) {
        // Reuse the exact timestamp written into the lock file so the
        // handle and the on-disk record can never disagree across a
        // millisecond boundary.
        return new FileLock(lockPath, created.id, new Date(created.acquiredAt), created.generation)
      }

      const holder = await inspectHolder(lockPath)
      if (holder.state === 'stale') {
        const takeover = await tryTakeoverStaleLock(lockPath)
        if (takeover !== null) {
          return new FileLock(lockPath, takeover.id, new Date(takeover.acquiredAt), takeover.generation)
        }
        // Someone else released or took over between our checks — retry now.
        continue
      }

      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new SelfImpulseError('STORAGE_LOCK_HELD', `FileLock.acquire: lock is held (timeout after ${timeoutMs} ms)`, {
          details: { lockPath, waitedMs: timeoutMs }
        })
      }

      // Jittered backoff: uniform in [backoff/2, backoff], capped, and never
      // sleeping past the deadline.
      const jittered = backoff * (0.5 + Math.random())
      const delay = Math.min(Math.max(1, Math.round(jittered)), MAX_BACKOFF_MS, remaining)
      backoff = Math.min(backoff * BACKOFF_FACTOR, MAX_BACKOFF_MS)
      await sleep(delay)
    }
  }

  /**
   * Release the lock: unlink the lock file if — and only if — it still
   * carries this handle's id and takeover generation. If the lock was taken
   * over from us (we were judged stale and another process owns the file
   * now), the new holder's file is left untouched; so is a file we cannot
   * parse, because a successor may have created it but not yet written it.
   *
   * Idempotent: calling release twice is a no-op. Unlink is atomic, so a
   * crash during release can at worst leave a stale file that the next
   * acquirer takes over.
   */
  async release(): Promise<void> {
    if (this.#released) return
    this.#released = true

    let content: string
    try {
      content = await readFile(this.#lockPath, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return // already gone
      throw wrapIo('FileLock.release: read', this.#lockPath, e)
    }

    let parsed: { id?: unknown; generation?: unknown }
    try {
      parsed = JSON.parse(content) as { id?: unknown; generation?: unknown }
    } catch {
      // Unparseable content: a successor may have won the file with O_EXCL
      // and not written it yet. Ownership cannot be proven, so never unlink.
      return
    }
    if (parsed?.id !== this.#id || parsed?.generation !== this.#generation) {
      // Taken over by another holder (its generation was bumped) or
      // otherwise no longer ours.
      return
    }

    try {
      await unlink(this.#lockPath)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw wrapIo('FileLock.release: unlink', this.#lockPath, e)
      }
    }
  }
}

/**
 * Create the lock file with O_EXCL. Returns null when it already exists.
 * The returned `acquiredAt` is the exact ISO string persisted in the file.
 */
async function tryCreateLock(
  lockPath: string,
  generation: number
): Promise<{ id: string; acquiredAt: string; generation: number } | null> {
  const id = randomBytes(16).toString('hex')
  const acquiredAt = new Date().toISOString()
  const content: LockFileContent = {
    id,
    pid: process.pid,
    host: hostname(),
    acquiredAt,
    generation
  }
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(lockPath, 'wx', 0o600)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return null
    throw wrapIo('FileLock: create', lockPath, e)
  }
  try {
    await handle.writeFile(JSON.stringify(content), 'utf8')
    await handle.sync()
  } catch (e) {
    throw wrapIo('FileLock: write', lockPath, e)
  } finally {
    await handle.close()
  }
  return { id, acquiredAt, generation }
}

/**
 * Decide whether the current holder looks abandoned. Returns:
 * - 'fresh'  — holder alive / mtime recent; keep waiting
 * - 'stale'  — holder's pid is gone on this host, or mtime past LOCK_STALE_MS
 * - 'gone'   — the file vanished (released); retry immediately
 */
async function inspectHolder(lockPath: string): Promise<{ state: 'fresh' | 'stale' | 'gone' }> {
  let raw: string
  let mtimeMs: number
  try {
    raw = await readFile(lockPath, 'utf8')
    mtimeMs = (await stat(lockPath)).mtimeMs
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'gone' }
    throw wrapIo('FileLock: inspect', lockPath, e)
  }

  let holder: LockFileContent | null = null
  try {
    const parsed = JSON.parse(raw) as Partial<LockFileContent>
    if (
      typeof parsed?.id === 'string' &&
      typeof parsed?.pid === 'number' &&
      Number.isInteger(parsed.pid) &&
      typeof parsed?.host === 'string'
    ) {
      holder = parsed as LockFileContent
    }
  } catch {
    holder = null
  }

  if (holder !== null && holder.host === hostname() && !isPidAlive(holder.pid)) {
    return { state: 'stale' }
  }
  if (Date.now() - mtimeMs > LOCK_STALE_MS) {
    return { state: 'stale' }
  }
  return { state: 'fresh' }
}

/**
 * Take over a stale lock: rename it under a unique name (atomic — only one
 * concurrent renamer can succeed), read its generation, unlink our copy, then
 * create a fresh lock whose generation is one past the old chain. Returns null
 * when someone beat us to it.
 */
async function tryTakeoverStaleLock(
  lockPath: string
): Promise<{ id: string; acquiredAt: string; generation: number } | null> {
  const graveyardPath = `${lockPath}.stale.${randomBytes(GRAVEYARD_ID_BYTES).toString('hex')}`
  try {
    await rename(lockPath, graveyardPath)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null // released or already taken over
    throw wrapIo('FileLock: takeover rename', lockPath, e)
  }
  let previousGeneration = 0
  try {
    const parsed = JSON.parse(await readFile(graveyardPath, 'utf8')) as { generation?: unknown }
    if (typeof parsed?.generation === 'number' && Number.isFinite(parsed.generation)) {
      previousGeneration = parsed.generation
    }
  } catch {
    // Unreadable / unparseable stale file: start a new generation chain.
  }
  try {
    await unlink(graveyardPath)
  } catch {
    // Best effort cleanup; a leftover .stale file never blocks anyone.
  }
  return await tryCreateLock(lockPath, previousGeneration + 1)
}

/** `kill(pid, 0)` liveness probe: success or EPERM both prove existence. */
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function wrapIo(what: string, lockPath: string, cause: unknown): SelfImpulseError {
  const message = cause instanceof Error ? cause.message : String(cause)
  return new SelfImpulseError('STORAGE_WRITE_FAILED', `${what} failed for ${lockPath}: ${message}`)
}
