/**
 * SelfImpulse — storage layer internal filesystem primitives.
 *
 * Every durable write in the main process funnels through the primitives in
 * this file:
 *
 * - `atomicWriteFile` — temp file in the target directory, fsync of the file,
 *   rename over the target, fsync of the directory. A reader therefore
 *   observes either the previous content or the complete new content, never a
 *   torn write, and the rename itself survives a crash.
 *
 * - `quarantineFile` / `quarantineRange` — corrupt data is never silently
 *   deleted. Whole files (or a damaged byte range of a file) are moved into
 *   a `.quarantine/` sidecar directory next to the original, with a
 *   millisecond-precision stamp so repeated incidents never overwrite each
 *   other. The recovery path (truncate, rebuild, fall back) is left to the
 *   caller; the evidence stays on disk.
 *
 * - `assertJsonSafe` — the recursive walk that guarantees an event body (or
 *   any persisted value) is representable as deterministic JSON: finite
 *   numbers, plain objects only, no cycles, no `undefined`, functions,
 *   symbols or bigints. Storage refuses at the boundary instead of writing
 *   a record it could not faithfully read back.
 *
 * This module is INTERNAL to `@main/storage`. It is not re-exported from the
 * storage index and no other module may import it directly.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { SelfImpulseError } from './contracts'

/**
 * Version stamp written into every envelope file produced by the storage
 * layer (`index.json`, segment indexes, projection snapshots, search index).
 * A file whose stamp differs from this value is treated as foreign/corrupt.
 */
export const SI_FILE_VERSION = 1

/** Size of the copy buffer used when salvaging a damaged byte range. */
const QUARANTINE_CHUNK_BYTES = 64 * 1024

/** ISO-8601 UTC timestamp with millisecond precision. */
export function nowIso(): string {
  return new Date().toISOString()
}

/** Narrow an `unknown` to a plain record (not array, not null, not primitive). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** True when `e` is a Node filesystem error carrying `code`. */
export function isNodeError(e: unknown, code: string): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as NodeJS.ErrnoException).code === code
  )
}

/** Human-readable one-liner for an arbitrary thrown value. */
export function describeError(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/**
 * Wrap a filesystem failure into the storage error family. A write-path
 * failure (ENOSPC, EACCES, EIO, …) becomes `STORAGE_WRITE_FAILED`, which the
 * error taxonomy marks retryable; anything already a `SelfImpulseError` is
 * passed through untouched.
 */
export function storageWriteError(what: string, e: unknown): SelfImpulseError {
  if (e instanceof SelfImpulseError) return e
  return new SelfImpulseError('STORAGE_WRITE_FAILED', `${what}: ${describeError(e)}`, {
    details: { reason: describeError(e) }
  })
}

/**
 * Validate a caller-supplied string that must be present and non-blank.
 * Returns the value unchanged (whitespace is significant in paths); only
 * emptiness, null bytes and absurd lengths are rejected.
 */
export function assertNonEmptyString(value: unknown, label: string, maxLength = 4096): string {
  if (typeof value !== 'string') {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must be a string`)
  }
  if (value.trim().length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must not be empty or blank`)
  }
  if (value.length > maxLength) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} exceeds ${maxLength} characters`)
  }
  if (value.includes('\0')) {
    throw new SelfImpulseError('INVALID_INPUT', `${label} must not contain null bytes`)
  }
  return value
}

/** `mkdir -p`. Failures (path exists as file, permissions) wrap into storage errors. */
export async function ensureDir(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true })
  } catch (e) {
    throw storageWriteError(`cannot create directory ${dir}`, e)
  }
}

/**
 * Best-effort fsync of a directory so a rename or file creation inside it is
 * durable across a crash. Directory fsync is a POSIX guarantee; on platforms
 * that refuse to open directories this is a no-op, and the atomicity of the
 * rename within the running OS session is still preserved.
 */
export async function fsyncDir(dir: string): Promise<void> {
  let handle: FileHandle | null = null
  try {
    handle = await open(dir, 'r')
    await handle.sync()
  } catch {
    // Unsupported on some platforms (notably Windows); best effort by design.
  } finally {
    if (handle !== null) await handle.close().catch(() => undefined)
  }
}

/** Short random hex token for temp-file and quarantine-file names. */
function randomToken(): string {
  return randomBytes(6).toString('hex')
}

/**
 * Atomically replace `filePath` with `data` (text or raw bytes):
 * write to `.basename.tmp-<pid>-<token>` in the same directory, fsync the
 * file, rename over the target, fsync the directory. On any failure the temp
 * file is removed and a `STORAGE_WRITE_FAILED` error is thrown — the
 * previous content of the target is untouched in every failure mode.
 */
export async function atomicWriteFile(filePath: string, data: string | Uint8Array): Promise<void> {
  const dir = dirname(filePath)
  await ensureDir(dir)
  const temp = join(dir, `.${basename(filePath)}.tmp-${process.pid}-${randomToken()}`)
  let handle: FileHandle | null = null
  try {
    handle = await open(temp, 'w')
    if (typeof data === 'string') {
      await handle.write(data)
    } else {
      await handle.write(data, 0, data.byteLength)
    }
    await handle.sync()
    await handle.close()
    handle = null
    await rename(temp, filePath)
    await fsyncDir(dir)
  } catch (e) {
    if (handle !== null) await handle.close().catch(() => undefined)
    await unlink(temp).catch(() => undefined)
    throw storageWriteError(`atomic write failed for ${basename(filePath)}`, e)
  }
}

/** Quarantine target for an original path: `<dir>/.quarantine/<name>.<stamp>`. */
function quarantineTargetPath(originalPath: string): string {
  const dir = dirname(originalPath)
  const qdir = join(dir, '.quarantine')
  return join(qdir, `${basename(originalPath)}.${Date.now()}-${randomToken()}`)
}

/**
 * Move a whole corrupt file into the `.quarantine/` sidecar directory.
 * Returns the quarantine path, or `null` when the file was already gone (or
 * the move failed) — quarantine is best effort and never masks the caller's
 * recovery path.
 */
export async function quarantineFile(filePath: string): Promise<string | null> {
  try {
    const target = quarantineTargetPath(filePath)
    await ensureDir(dirname(target))
    await rename(filePath, target)
    await fsyncDir(dirname(target))
    return target
  } catch {
    return null
  }
}

/**
 * Salvage a damaged tail: copy bytes `[fromOffset, EOF)` of `filePath` into
 * the quarantine directory (evidence preserved), then truncate the original
 * file to `fromOffset` and fsync it, so the log's good prefix survives and
 * later appends overwrite the damaged region. Returns the quarantine path or
 * `null` when there was nothing to salvage.
 */
export async function quarantineRange(
  filePath: string,
  fromOffset: number
): Promise<string | null> {
  if (!Number.isInteger(fromOffset) || fromOffset < 0) return null
  let source: FileHandle | null = null
  let target: FileHandle | null = null
  try {
    source = await open(filePath, 'r+')
    const size = (await source.stat()).size
    if (fromOffset >= size) {
      await source.close()
      return null
    }
    const targetPath = quarantineTargetPath(filePath)
    await ensureDir(dirname(targetPath))
    target = await open(targetPath, 'w')
    const chunk = Buffer.allocUnsafe(QUARANTINE_CHUNK_BYTES)
    let pos = fromOffset
    while (pos < size) {
      const { bytesRead } = await source.read(chunk, 0, chunk.length, pos)
      if (bytesRead === 0) break
      await target.write(chunk, 0, bytesRead)
      pos += bytesRead
    }
    await target.sync()
    await target.close()
    target = null
    await source.truncate(fromOffset)
    await source.sync()
    await source.close()
    source = null
    await fsyncDir(dirname(targetPath))
    return targetPath
  } catch {
    if (source !== null) await source.close().catch(() => undefined)
    if (target !== null) await target.close().catch(() => undefined)
    return null
  }
}

/**
 * Assert that `value` is fully representable as deterministic JSON:
 * strings, finite numbers, booleans, null, arrays and plain objects only.
 * Rejects `undefined`, functions, symbols, bigints, NaN/Infinity, class
 * instances and cyclic structures, pointing at the offending path so a
 * caller can fix the payload instead of shipping a record the store would
 * silently mangle.
 */
export function assertJsonSafe(value: unknown, label = 'value'): void {
  walkJsonSafe(value, label, new Set())
}

function walkJsonSafe(value: unknown, path: string, seen: Set<object>): void {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return
    case 'number':
      if (!Number.isFinite(value)) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: NaN and Infinity are not JSON-safe`)
      }
      return
    case 'object': {
      if (value === null) return
      if (Array.isArray(value)) {
        if (seen.has(value)) {
          throw new SelfImpulseError('INVALID_INPUT', `${path}: cyclic structure`)
        }
        seen.add(value)
        for (let i = 0; i < value.length; i++) {
          walkJsonSafe(value[i], `${path}[${i}]`, seen)
        }
        seen.delete(value)
        return
      }
      const proto = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: only plain objects are JSON-safe`)
      }
      if (seen.has(value)) {
        throw new SelfImpulseError('INVALID_INPUT', `${path}: cyclic structure`)
      }
      seen.add(value)
      for (const key of Object.keys(value as Record<string, unknown>)) {
        walkJsonSafe((value as Record<string, unknown>)[key], `${path}.${key}`, seen)
      }
      seen.delete(value)
      return
    }
    default:
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `${path}: values of type ${typeof value} are not JSON-safe`
      )
  }
}
