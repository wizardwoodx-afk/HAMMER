import { randomUUID } from 'node:crypto'
import { promises as fs, closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { abortableSleep, isTransientError, retryDelayMs } from './retry'

/**
 * Bounded retry for rename-over-target, which briefly fails on Windows while
 * another writer or the virus scanner has the target open. The policy lives in
 * the central retry module; this file only supplies the Windows errno set.
 */
const RENAME_ATTEMPTS = 8
const RENAME_RETRY = {
  attempts: RENAME_ATTEMPTS,
  initialDelayMs: 10,
  maxDelayMs: 160,
  multiplier: 2,
  jitter: 0
} as const

/* Creating and writing the temp file can be interrupted by the same Windows
   races (observed as `UNKNOWN: unknown error, open ...tmp` in the field). That
   phase gets its own bounded retry; the rename keeps its separate policy. */
const WRITE_ATTEMPTS = 8
const WRITE_RETRY = {
  attempts: WRITE_ATTEMPTS,
  initialDelayMs: 10,
  maxDelayMs: 160,
  multiplier: 2,
  jitter: 0
} as const

function temporaryPath(file: string): string {
  return `${file}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
}

/** File-system failures a retry can clear: AV/indexer locks and handle pressure. */
function isTransientFsError(error: unknown): boolean {
  if (isTransientError(error)) return true
  const code = (error as { code?: unknown } | null)?.code
  return code === 'UNKNOWN' || code === 'EMFILE' || code === 'ENFILE'
}

/** Create the temp file and flush the value, retrying transient failures. */
async function writeTempFile(
  tmp: string,
  value: string | Uint8Array,
  mode: number
): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    let handle: fs.FileHandle | undefined
    try {
      handle = await fs.open(tmp, 'wx', mode)
      await handle.writeFile(value)
      await handle.sync()
      await handle.close()
      return
    } catch (error) {
      lastError = error
      if (handle) await handle.close().catch(() => undefined)
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      if (!isTransientFsError(error) || attempt === WRITE_ATTEMPTS - 1) throw error
      await abortableSleep(retryDelayMs(attempt + 1, WRITE_RETRY))
    }
  }
  throw lastError
}

/** Crash-safe write: temp file + fsync + bounded rename retry. */
export async function atomicWriteFile(
  file: string,
  value: string | Uint8Array,
  options: { mode?: number } = {}
): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  const tmp = temporaryPath(file)
  try {
    await writeTempFile(tmp, value, options.mode ?? 0o600)
    let lastError: unknown
    for (let attempt = 0; attempt < RENAME_ATTEMPTS; attempt += 1) {
      try {
        await fs.rename(tmp, file)
        return
      } catch (error) {
        lastError = error
        if (!isTransientFsError(error) || attempt === RENAME_ATTEMPTS - 1) break
        await abortableSleep(retryDelayMs(attempt + 1, RENAME_RETRY))
      }
    }
    throw lastError
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
  }
}

function synchronousPause(milliseconds: number): void {
  const signal = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(signal, 0, 0, milliseconds)
}

/** Synchronous twin of {@link writeTempFile}. */
function writeTempFileSync(tmp: string, value: string | Uint8Array, mode: number): void {
  let lastError: unknown
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    try {
      const descriptor = openSync(tmp, 'wx', mode)
      try {
        writeFileSync(descriptor, value)
        fsyncSync(descriptor)
      } finally {
        closeSync(descriptor)
      }
      return
    } catch (error) {
      lastError = error
      rmSync(tmp, { force: true })
      if (!isTransientFsError(error) || attempt === WRITE_ATTEMPTS - 1) throw error
      synchronousPause(retryDelayMs(attempt + 1, WRITE_RETRY))
    }
  }
  throw lastError
}

/** Synchronous counterpart for the native key/value adapter and secret stores. */
export function atomicWriteFileSync(
  file: string,
  value: string | Uint8Array,
  options: { mode?: number } = {}
): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = temporaryPath(file)
  try {
    writeTempFileSync(tmp, value, options.mode ?? 0o600)
    let lastError: unknown
    for (let attempt = 0; attempt < RENAME_ATTEMPTS; attempt += 1) {
      try {
        renameSync(tmp, file)
        return
      } catch (error) {
        lastError = error
        if (!isTransientFsError(error) || attempt === RENAME_ATTEMPTS - 1) break
        synchronousPause(retryDelayMs(attempt + 1, RENAME_RETRY))
      }
    }
    throw lastError
  } finally {
    rmSync(tmp, { force: true })
  }
}
