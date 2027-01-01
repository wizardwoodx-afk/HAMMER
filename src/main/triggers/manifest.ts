/**
 * Loading a trigger manifest from YAML into an immutable revision.
 *
 * The manifest is the workspace's source of truth, so a bad file must fail
 * loudly and precisely - file, path, reason - and a failed reload must leave
 * the previous revision serving. A successful reload publishes a brand-new
 * frozen object; nothing mutates a revision someone already holds.
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { parseDocument } from 'yaml'
import {
  TRIGGER_LIMITS,
  TriggerManifestSchema,
  type TriggerManifest
} from './schemas'

export interface TriggerManifestIssue {
  /** Dotted path inside the document, or `yaml` for a syntax error. */
  path: string
  message: string
}

export class TriggerManifestError extends Error {
  readonly file: string
  readonly issues: readonly TriggerManifestIssue[]

  constructor(file: string, issues: readonly TriggerManifestIssue[]) {
    const head = issues
      .slice(0, 6)
      .map((issue) => `${issue.path === '' ? '<root>' : issue.path}: ${issue.message}`)
      .join('; ')
    super(`${file}: ${head}${issues.length > 6 ? ` (+${issues.length - 6} more)` : ''}`)
    this.name = 'TriggerManifestError'
    this.file = file
    this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })))
  }
}

export interface TriggerManifestRevision {
  /** 1-based, increments only when the file content changes. */
  readonly revision: number
  readonly file: string
  readonly hash: string
  readonly loadedAt: string
  readonly manifest: TriggerManifest
}

/** Recursively freeze JSON-shaped data. */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key])
  }
  return Object.freeze(value)
}

function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Parse YAML text into a validated manifest. Throws `TriggerManifestError`
 * with every problem found, not just the first.
 */
export function parseTriggerManifest(text: string, file = '<inline>'): TriggerManifest {
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > TRIGGER_LIMITS.manifestBytes) {
    throw new TriggerManifestError(file, [
      {
        path: '',
        message: `manifest is ${bytes} bytes, over the ${TRIGGER_LIMITS.manifestBytes}-byte limit`
      }
    ])
  }

  const document = parseDocument(text, { prettyErrors: true, uniqueKeys: true })
  if (document.errors.length > 0) {
    throw new TriggerManifestError(
      file,
      document.errors.map((error) => {
        const position = error.linePos?.[0]
        return {
          path: 'yaml',
          message:
            position === undefined
              ? error.message
              : `${error.message} (line ${position.line}, column ${position.col})`
        }
      })
    )
  }

  let raw: unknown
  try {
    raw = document.toJS({ maxAliasCount: 100 })
  } catch (error) {
    throw new TriggerManifestError(file, [
      { path: 'yaml', message: error instanceof Error ? error.message : 'unreadable YAML document' }
    ])
  }

  const parsed = TriggerManifestSchema.safeParse(raw)
  if (!parsed.success) {
    throw new TriggerManifestError(
      file,
      parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message
      }))
    )
  }
  return deepFreeze(parsed.data)
}

/** Read and validate one manifest file. */
export async function readTriggerManifest(file: string): Promise<{
  manifest: TriggerManifest
  hash: string
  text: string
}> {
  let size: number
  try {
    size = (await fs.stat(file)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new TriggerManifestError(file, [
        { path: '', message: 'manifest file does not exist' }
      ])
    }
    throw new TriggerManifestError(file, [
      {
        path: '',
        message: `cannot read manifest: ${error instanceof Error ? error.message : String(error)}`
      }
    ])
  }
  if (size > TRIGGER_LIMITS.manifestBytes) {
    throw new TriggerManifestError(file, [
      {
        path: '',
        message: `manifest is ${size} bytes, over the ${TRIGGER_LIMITS.manifestBytes}-byte limit`
      }
    ])
  }
  const text = await fs.readFile(file, 'utf8')
  return { manifest: parseTriggerManifest(text, file), hash: hashText(text), text }
}

/**
 * Holds the current manifest revision and reloads it without ever handing a
 * caller a mutable or half-updated view.
 */
export class TriggerManifestLoader {
  private readonly file: string
  private readonly clock: () => Date
  private current: TriggerManifestRevision | null = null

  constructor(options: { file: string; clock?: () => Date }) {
    if (typeof options?.file !== 'string' || options.file.trim() === '') {
      throw new Error('TriggerManifestLoader needs a manifest file path.')
    }
    this.file = options.file
    this.clock = options.clock ?? (() => new Date())
  }

  /** The last successfully loaded revision, or null before the first load. */
  revision(): TriggerManifestRevision | null {
    return this.current
  }

  /** Load once. A later call returns the current revision without reading disk. */
  async load(): Promise<TriggerManifestRevision> {
    if (this.current) return this.current
    return this.read()
  }

  /**
   * Re-read the file. Unchanged content keeps the current revision object;
   * changed content publishes the next revision. On any error the previous
   * revision stays current and the error is rethrown.
   */
  async reload(): Promise<TriggerManifestRevision> {
    return this.read()
  }

  private async read(): Promise<TriggerManifestRevision> {
    const { manifest, hash } = await readTriggerManifest(this.file)
    if (this.current && this.current.hash === hash) return this.current
    const revision = Object.freeze({
      revision: (this.current?.revision ?? 0) + 1,
      file: this.file,
      hash,
      loadedAt: this.clock().toISOString(),
      manifest
    })
    this.current = revision
    return revision
  }
}
