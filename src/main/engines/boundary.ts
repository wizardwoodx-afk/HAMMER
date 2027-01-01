/**
 * The data boundary: what one coworker may touch, and what it may never reach.
 *
 * Every coworker owns a tree under the app data root:
 *
 *   <root>/coworkers/<coworkerId>/workspace
 *   <root>/coworkers/<coworkerId>/memory
 *   <root>/coworkers/<coworkerId>/logs
 *   <root>/coworkers/<coworkerId>/outbox
 *
 * and may additionally read/write the folders a person granted it
 * (`grantedFolders`). Nothing else. A path is judged in three passes:
 *
 *   1. lexical: refuse `..` segments and anything that resolves outside the
 *      roots before touching disk;
 *   2. canonical: realpath the target (or its nearest existing ancestor) and
 *      the roots, so a symlink or junction cannot re-point a checked path;
 *   3. cross-engine: a root granted to a *different engine's* coworker is
 *      refused even if it is also granted here, unless both sides are the
 *      same coworker. Copying between engines is the explicit `copyTo` path.
 *
 * Credentials live in a per-engine, per-coworker namespace; a secret saved
 * under one namespace is not readable from another (see credentialKey).
 */
import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { EngineId } from '@shared/engines'
import { resolveEngine } from '@shared/engines'

/** The coworker facts the boundary needs. */
export interface BoundarySubject {
  id: string
  engineId: EngineId
  /** Folders the person granted this coworker. Empty is the normal start. */
  grantedFolders?: string[]
}

/** One coworker's directory layout, rooted at an explicit data root. */
export interface CoworkerStorage {
  root: string
  workspace: string
  memory: string
  logs: string
  outbox: string
}

export class BoundaryError extends Error {
  readonly code:
    | 'invalid-id'
    | 'outside-roots'
    | 'traversal'
    | 'symlink-escape'
    | 'cross-engine'
    | 'copy-needs-ends'
  constructor(code: BoundaryError['code'], message: string) {
    super(message)
    this.name = 'BoundaryError'
    this.code = code
  }
}

/* ── Ids and layout ────────────────────────────────────────────────────── */

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/**
 * Win32 device names are never a directory name, with or without an extension
 * (`con`, `nul`, `com1`, `lpt9.txt`): a path built from one addresses the
 * device instead of a file, so the coworker tree could never be created.
 */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i

/**
 * A coworker id is one path-safe segment, never `.` or `..` and never a name
 * Win32 would reinterpret. A trailing dot is stripped by Win32, so `cw_a.` and
 * `cw_a` would share one directory; the check is applied on every platform so
 * an id means the same thing wherever the data directory is opened.
 */
export function assertCoworkerId(id: string): string {
  const value = String(id ?? '')
  if (
    !ID_PATTERN.test(value) ||
    value === '.' ||
    value === '..' ||
    value.endsWith('.') ||
    WINDOWS_DEVICE_NAME.test(value)
  ) {
    throw new BoundaryError('invalid-id', `"${value}" is not a valid coworker id.`)
  }
  return value
}

/** The coworker's tree under an explicit data root (the app's `getPaths().root` in production). */
export function coworkerStorage(dataRoot: string, coworkerId: string): CoworkerStorage {
  assertCoworkerId(coworkerId)
  const root = join(dataRoot, 'coworkers', coworkerId)
  return {
    root,
    workspace: join(root, 'workspace'),
    memory: join(root, 'memory'),
    logs: join(root, 'logs'),
    outbox: join(root, 'outbox')
  }
}

/** Create the tree (owner-only where the platform honours it). */
export async function ensureCoworkerStorage(dataRoot: string, coworkerId: string): Promise<CoworkerStorage> {
  const storage = coworkerStorage(dataRoot, coworkerId)
  for (const dir of [storage.workspace, storage.memory, storage.logs, storage.outbox]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  }
  return storage
}

/* ── Path canonicalisation ────────────────────────────────────────────── */

/** Case-fold only where the filesystem is case-insensitive. */
function foldForPlatform(value: string): string {
  return process.platform === 'win32' || process.platform === 'darwin' ? value.toLowerCase() : value
}

function hasTraversal(value: string): boolean {
  return value.split(/[\\/]+/).some((segment) => segment === '..')
}

/** The real path of an existing file, or of its nearest existing ancestor. */
async function deepestRealPath(value: string): Promise<string> {
  let existing = value
  for (;;) {
    try {
      return await fs.realpath(existing)
    } catch {
      const parent = resolve(existing, '..')
      if (parent === existing) return existing
      existing = parent
    }
  }
}

/**
 * Canonical form of a path that may not exist yet: the nearest existing
 * ancestor is realpath'd (so a symlink cannot lie about the location) and
 * the not-yet-existing tail is re-appended literally. Without the tail a
 * write to `dir/new/file.txt` would resolve to `dir` itself.
 */
async function canonicalTarget(value: string): Promise<string> {
  let existing = value
  for (;;) {
    try {
      const real = await fs.realpath(existing)
      const tail = relative(existing, value)
      return tail ? join(real, tail) : real
    } catch {
      const parent = resolve(existing, '..')
      if (parent === existing) return existing
      existing = parent
    }
  }
}

/**
 * True when `child` is `parent` or inside it (after both are canonical).
 *
 * A relative path is a parent step only when it is exactly `..` or starts with
 * `..` followed by a separator. A file or folder merely *named* `..cache` is a
 * normal child; treating it as an escape used to hide it from the cross-engine
 * check (and wrongly refuse it as outside its own root).
 */
export function withinCanonical(parent: string, child: string): boolean {
  const rel = relative(foldForPlatform(parent), foldForPlatform(child))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** Canonicalise a root for comparison; a missing root is compared lexically. */
export async function canonicalRoot(root: string): Promise<string> {
  const absolute = resolve(root)
  return deepestRealPath(absolute)
}

/**
 * Canonicalise and validate one target against a set of roots.
 * Returns the real path on success and throws BoundaryError on refusal.
 */
export async function canonicalizeWithin(
  roots: readonly string[],
  target: string,
  opts: { mode?: 'read' | 'write' } = {}
): Promise<string> {
  if (typeof target !== 'string' || !target.trim() || target.includes('\0')) {
    throw new BoundaryError('outside-roots', 'Invalid path.')
  }
  if (hasTraversal(target)) {
    throw new BoundaryError('traversal', `Path "${target}" contains a ".." segment, which is never allowed.`)
  }
  const absolute = isAbsolute(target) ? resolve(target) : resolve(roots[0] ?? process.cwd(), target)
  const lexicalInside = roots.some((root) => withinCanonical(resolve(root), absolute))
  if (!lexicalInside) {
    throw new BoundaryError('outside-roots', `Path "${target}" is outside the folders granted to this coworker.`)
  }
  const realTarget = await canonicalTarget(absolute)
  for (const root of roots) {
    const realRoot = await canonicalRoot(root)
    if (withinCanonical(realRoot, realTarget)) {
      if (opts.mode === 'read') await fs.access(realTarget)
      return realTarget
    }
  }
  throw new BoundaryError(
    'symlink-escape',
    `Path "${target}" resolves outside the folders granted to this coworker.`
  )
}

/* ── The per-coworker boundary ────────────────────────────────────────── */

export interface BoundaryOptions {
  /** The app data root; `getPaths().root` in production, a temp dir in tests. */
  dataRoot: string
  /** Every coworker on this machine, so cross-engine grants can be checked. */
  coworkers: readonly BoundarySubject[]
}

export interface AccessRequest {
  path: string
  mode?: 'read' | 'write'
}

/**
 * One coworker's view of the world. Construct it with the subject and the
 * full coworker list; `access` is the only door for paths, `credentialKey`
 * the only door for secrets.
 */
export class CoworkerBoundary {
  private readonly subject: BoundarySubject
  private readonly dataRoot: string
  private readonly coworkers: readonly BoundarySubject[]

  constructor(subject: BoundarySubject, options: BoundaryOptions) {
    this.subject = subject
    this.dataRoot = options.dataRoot
    this.coworkers = options.coworkers
  }

  storage(): CoworkerStorage {
    return coworkerStorage(this.dataRoot, this.subject.id)
  }

  /** The coworker's own workspace plus the folders granted to it. */
  roots(): string[] {
    const granted = (this.subject.grantedFolders ?? []).map((folder) => resolve(folder))
    return [this.storage().workspace, ...granted]
  }

  /**
   * Resolve one path for this coworker. Refuses:
   * - anything outside the workspace and the granted folders;
   * - `..` in the input;
   * - symlink/junction escapes;
   * - a folder that belongs to a *different engine's* coworker.
   */
  async access(request: AccessRequest): Promise<string> {
    const target = request.path
    const foreign = this.foreignEngineRoots()
    const absolute = isAbsolute(target) ? resolve(target) : resolve(this.roots()[0], target)
    for (const { folder, engineId, coworkerId } of foreign) {
      if (withinCanonical(resolve(folder), absolute)) {
        throw new BoundaryError(
          'cross-engine',
          `"${target}" belongs to a ${engineId} engine coworker (${coworkerId}); ` +
            `${this.subject.engineId} engine coworkers may not read it. Use "Copy to..." to move data deliberately.`
        )
      }
    }
    const resolved = await canonicalizeWithin(this.roots(), target, { mode: request.mode ?? 'read' })
    for (const { folder, engineId, coworkerId } of foreign) {
      if (withinCanonical(await canonicalRoot(folder), resolved)) {
        throw new BoundaryError(
          'cross-engine',
          `"${target}" resolves into a ${engineId} engine coworker's folder (${coworkerId}). ` +
            `Use "Copy to..." to move data deliberately.`
        )
      }
    }
    return resolved
  }

  /** Granted folders belonging to a coworker of the other engine. */
  private foreignEngineRoots(): Array<{ folder: string; engineId: EngineId; coworkerId: string }> {
    const out: Array<{ folder: string; engineId: EngineId; coworkerId: string }> = []
    for (const coworker of this.coworkers) {
      if (coworker.id === this.subject.id) continue
      if (coworker.engineId === this.subject.engineId) continue
      for (const folder of coworker.grantedFolders ?? []) {
        out.push({ folder, engineId: coworker.engineId, coworkerId: coworker.id })
      }
    }
    return out
  }

  /**
   * The credential namespace for this engine and coworker: [engine, coworker].
   * The vault keys records by these segments, so one namespace's secrets are
   * not even addressable from another.
   */
  credentialNamespace(): [EngineId, string] {
    return [this.subject.engineId, this.subject.id]
  }

  /** The engine's own prefix for vault keys (from its data boundary). */
  private credentialPrefix(): string {
    return resolveEngine(this.subject.engineId).dataBoundary.credentialNamespace
  }

  /** A flat vault key: `engine:coworker:name`. Never logged with its value. */
  credentialKey(name: string): string {
    if (!name || /[\u0000-\u001f:]/.test(name)) {
      throw new BoundaryError('invalid-id', 'A credential name must be printable and contain no ":".')
    }
    return `${this.credentialPrefix()}:${this.subject.id}:${name}`
  }

  /**
   * The explicit cross-boundary move. Both ends are required, both are
   * validated, and a source under another engine's root is refused: a person
   * who wants that data moved asks the coworker that owns it.
   */
  async copyTo(source: string, target: string): Promise<string> {
    if (!source || !target) {
      throw new BoundaryError('copy-needs-ends', 'Copying needs an explicit source and target.')
    }
    const from = await this.access({ path: source, mode: 'read' })
    const to = await this.access({ path: target, mode: 'write' })
    await fs.mkdir(dirname(to), { recursive: true })
    await fs.copyFile(from, to)
    return to
  }
}

/** Convenience: the boundary for one subject under one data root. */
export function coworkerBoundary(subject: BoundarySubject, options: BoundaryOptions): CoworkerBoundary {
  return new CoworkerBoundary(subject, options)
}

/** A path's display form inside a root, for logs that must not leak absolutes. */
export function displayPath(root: string, target: string): string {
  const rel = relative(root, target)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : '<outside>'
}
