import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { atomicWriteFile } from './atomic'

/**
 * Where a data file goes when the profile root cannot be resolved.
 *
 * Every cognitive store follows the same shape: try `getPaths().root`, and if
 * that throws, use this. The fallback used to be `process.cwd()`, which in a test
 * run is the repo root — so a mocked or incomplete `getPaths()` wrote real state
 * files (and their `.tmp` siblings) into the working tree, where they showed up as
 * untracked clutter and could be read back by a later test.
 *
 * The temp directory is always writable, always outside the working tree, and a
 * leftover there is inert. A test that needs a specific location should mock
 * `getPaths()` completely rather than rely on this.
 */
export function dataFallbackDir(app = 'selfimpulse'): string {
  return join(tmpdir(), app)
}

export function newId(prefix = ''): string {
  const id = randomUUID()
  return prefix ? `${prefix}_${id}` : id
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/** A JSON data file existed but could not be read or parsed. The file is moved
 *  aside first (when the filesystem allows it), so a caller that catches this
 *  and writes a fresh file can never destroy the original bytes. */
export class JsonFileCorruptError extends Error {
  constructor(
    readonly file: string,
    readonly quarantinedTo: string | null,
    readonly cause: unknown
  ) {
    super(
      `Could not read ${file}: ${cause instanceof Error ? cause.message : String(cause)}` +
        (quarantinedTo
          ? ` (the file was preserved as ${quarantinedTo})`
          : ' (the file could not be moved aside and was left untouched)')
    )
    this.name = 'JsonFileCorruptError'
  }
}

/**
 * Move a file the reader could not trust out of the way instead of letting the
 * next write replace it. Same convention as the backend collection store:
 * `<file>.corrupt-<timestamp>` keeps the bytes recoverable and the loud log is
 * the operator-visible signal.
 *
 * Exported for stores that do their own shape checks (a parsed JSON document
 * can still be the wrong version or the wrong shape) and need the same
 * never-overwrite-the-only-copy guarantee as {@link readJson}.
 */
export async function quarantineFile(file: string, cause: unknown): Promise<string | null> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const aside = `${file}.corrupt-${stamp}`
  try {
    await fs.rename(file, aside)
    console.error(
      `[util] unreadable JSON file ${file} - quarantined to ${aside}. Cause:`,
      cause instanceof Error ? cause.message : String(cause)
    )
    return aside
  } catch (error) {
    console.error(
      `[util] unreadable JSON file ${file} could not be quarantined; it is left untouched. Cause:`,
      cause instanceof Error ? cause.message : String(cause),
      'Quarantine failure:',
      error
    )
    return null
  }
}

/**
 * Read JSON strictly: a missing file is a fallback, anything else is an error.
 *
 * The old read collapsed ENOENT, EACCES and parse failures into the fallback,
 * so a corrupt settings.json loaded as `{}` and the next save erased it. A file
 * that exists but cannot be understood now quarantines itself and throws
 * {@link JsonFileCorruptError}; callers that genuinely want the lenient
 * behaviour use {@link readJsonTolerant} explicitly.
 */
export async function readJson<T>(file: string, fallback: T): Promise<T> {
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    if (isEnoent(error)) return fallback
    throw new JsonFileCorruptError(file, await quarantineFile(file, error), error)
  }
  try {
    return JSON.parse(raw) as T
  } catch (error) {
    throw new JsonFileCorruptError(file, await quarantineFile(file, error), error)
  }
}

/** The lenient read: any failure (missing, unreadable, malformed) is the
 *  fallback. A malformed file is still quarantined first, so the fallback a
 *  caller writes back can never replace the only copy of the data. */
export async function readJsonTolerant<T>(file: string, fallback: T): Promise<T> {
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch {
    return fallback
  }
  try {
    return JSON.parse(raw) as T
  } catch (error) {
    await quarantineFile(file, error)
    return fallback
  }
}

/**
 * One in-flight write queue per target file. `atomic.ts` makes each individual
 * write crash-safe (unique temp file, fsync, retry on `EPERM/EACCES/EBUSY`);
 * this chain adds the ordering the read-modify-write callers (settings,
 * schedules, memories) still need, so two concurrent `readJson` + write
 * sequences cannot interleave and lose an update.
 */
const writeChains = new Map<string, Promise<void>>()

function writeOnce<T>(file: string, action: () => Promise<T>): Promise<T> {
  const previous = writeChains.get(file) ?? Promise.resolve()
  const current = previous.then(action, action)
  const tail = current.then(
    () => undefined,
    () => undefined
  )
  writeChains.set(file, tail)
  // The chain tail must never keep a rejection alive as an unhandled error.
  void current.catch(() => undefined)
  // Drop the settled tail so the map does not grow by one entry per file for
  // the life of the process (only when no newer write replaced it meanwhile).
  void tail.then(() => {
    if (writeChains.get(file) === tail) writeChains.delete(file)
  })
  return current
}

export async function atomicWriteJson(file: string, value: unknown): Promise<void> {
  await writeOnce(file, () => atomicWriteFile(file, JSON.stringify(value, null, 2)))
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function truncate(value: string, max = 4000): string {
  if (value.length <= max) return value
  return `${value.slice(0, max)}\n… [truncated ${value.length - max} chars]`
}

export function safeJsonParse<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined
  }
}

/** Read a response with a hard byte budget before handing JSON to a parser. */
export async function readResponseText(response: Response, maxBytes = 1_000_000): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Response byte limit must be positive.')
  if (!response.body) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error(`Response exceeds the ${maxBytes}-byte limit.`)
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`Response exceeds the ${maxBytes}-byte limit.`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

export async function readJsonLimited<T = unknown>(response: Response, maxBytes = 1_000_000): Promise<T> {
  const text = await readResponseText(response, maxBytes)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error('Response was not valid JSON.')
  }
}

export function slugify(value: string, fallback = 'task'): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || fallback
}
