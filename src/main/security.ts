import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path'

export class PathAccessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PathAccessError'
  }
}

/** The spelling Windows actually compares by: verbatim prefix, drive-letter
 *  case, trailing dots/spaces and separators are all folded away. */
export function normalizeWin(p: string): string {
  let value = p
  if (/^\\\\\?\\UNC\\/i.test(value)) value = `\\\\${value.slice(8)}`
  else if (/^\\\\\?\\/i.test(value)) value = value.slice(4)
  const absolute = win32.resolve(value)
  const cleaned = absolute
    .split('\\')
    .map((segment, index) => (index === 0 ? segment : segment.replace(/[. ]+$/, '')))
    .join('\\')
  return /^[a-z]:/.test(cleaned) ? cleaned[0].toUpperCase() + cleaned.slice(1) : cleaned
}

function normPath(p: string): string {
  const r = process.platform === 'win32' ? normalizeWin(p) : resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

function segments(p: string): string[] {
  return p
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((segment) => segment.toLowerCase())
}

/** Segment containment, so `C:\Windows-old` is not inside `C:\Windows`. */
function containsSegments(root: string, target: string): boolean {
  const parent = segments(root)
  const child = segments(target)
  if (parent.length === 0 || parent.length > child.length) return false
  for (let i = 0; i < parent.length; i += 1) {
    if (parent[i] !== child[i]) return false
  }
  return true
}

interface DenyRoots {
  never: string[]
  writes: string[]
}

/**
 * The running app's own profile directory, registered once by paths.ts after
 * it resolves userData. The agent may never write here: the kill switch, the
 * passport registry, the receipt journal and the sealed keys live in it.
 */
const protectedRoots: string[] = []
const allowedProfileRoots: string[] = []

export function protectProfileRoot(dir: string, allowed: string[] = []): void {
  if (dir && !protectedRoots.includes(dir)) protectedRoots.push(dir)
  for (const path of allowed) {
    if (path && !allowedProfileRoots.includes(path)) allowedProfileRoots.push(path)
  }
}

function denyRoots(): DenyRoots {
  const home = process.env.USERPROFILE || homedir()
  const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming')
  const localAppData = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
  const programData = process.env.ProgramData || 'C:\\ProgramData'
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'

  return {
    never: [
      join(home, '.ssh'),
      join(home, '.aws'),
      join(home, '.gnupg'),
      join(home, '.kube'),
      join(home, '.docker', 'config.json'),
      join(appData, 'Microsoft', 'Credentials'),
      join(localAppData, 'Microsoft', 'Credentials'),
      join(windir, 'System32', 'config'),
      ...protectedRoots
    ],
    writes: [
      windir,
      programFiles,
      programFilesX86,
      programData,
      join(localAppData, 'Google'),
      join(localAppData, 'Microsoft', 'Edge'),
      join(appData, 'Mozilla'),
      join(localAppData, 'BraveSoftware'),
      join(localAppData, 'Chromium'),
      join(localAppData, 'Vivaldi'),
      join(appData, 'Opera Software')
    ]
  }
}

const CREDENTIALS_DENIED =
  'This location can hold saved credentials, so the agent may not read, change or delete it.'
const SYSTEM_DENIED =
  'This is a protected system or application location; the agent may not change or delete anything in it.'

/** A folder grant is permission to work somewhere, never permission to reach
 *  credentials or the operating system's own installation. Refuses if unsure. */
export function isDeniedPath(abs: string, mode: 'read' | 'write' | 'delete'): string | null {
  try {
    if (typeof abs !== 'string' || !abs.trim()) return CREDENTIALS_DENIED
    const target = normPath(abs)
    const { never, writes } = denyRoots()
    const insideWritableProfile = allowedProfileRoots.some((root) => containsSegments(normPath(root), target))
    for (const root of never) {
      if (containsSegments(normPath(root), target) && !insideWritableProfile) return CREDENTIALS_DENIED
    }
    // System locations are refused for reads as well as writes: a folder grant
    // is permission to work somewhere, never permission to reach the OS install.
    for (const root of writes) {
      if (containsSegments(normPath(root), target)) return SYSTEM_DENIED
    }
    if (mode === 'read') return null
    if (mode !== 'write' && mode !== 'delete') return CREDENTIALS_DENIED
    return null
  } catch {
    return CREDENTIALS_DENIED
  }
}

export function isWithin(parent: string, child: string): boolean {
  const normP = normPath(parent)
  const normC = normPath(child)
  const rel = relative(normP, normC)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

async function realRoots(roots: string[]): Promise<string[]> {
  const out: string[] = []
  for (const root of roots) {
    if (!root) continue
    try {
      out.push(await fs.realpath(root))
    } catch {
      out.push(resolve(root))
    }
  }
  return out
}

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
 * Resolve a user/model supplied path and guarantee it stays inside one of the
 * allowed roots. Lexical checks run first, then real paths (for existing files
 * and the nearest existing ancestor) to reject symlink escapes, and the deny
 * list is applied to both forms so an alias cannot sidestep it.
 */
export async function resolveSafePath(
  roots: string[],
  target: string,
  opts: { mode?: 'read' | 'write' | 'delete' } = {}
): Promise<string> {
  if (!target || target.includes('\0')) throw new PathAccessError('Invalid path.')
  const mode = opts.mode ?? 'write'

  let absolute: string
  if (isAbsolute(target)) {
    absolute = resolve(target)
  } else {
    let found = false
    let candidate = resolve(roots[0] ?? process.cwd(), target)
    for (const r of roots) {
      if (!r) continue
      const attempt = resolve(r, target)
      try {
        await fs.access(attempt)
        candidate = attempt
        found = true
        break
      } catch {
        // continue
      }
    }
    if (!found) {
      candidate = resolve(roots[1] ?? roots[0] ?? process.cwd(), target)
    }
    absolute = candidate
  }

  const normalized = process.platform === 'win32' ? normalizeWin(absolute) : resolve(absolute)
  const denied = isDeniedPath(normalized, mode)
  if (denied) throw new PathAccessError(denied)

  const inRoots = roots.some((root) => isWithin(root, normalized))
  if (!inRoots) {
    throw new PathAccessError(`Path is outside the folders granted to this task: ${target}`)
  }

  const names = await realRoots(roots)
  const existing = await deepestRealPath(normalized)
  if (!names.some((root) => isWithin(root, existing))) {
    throw new PathAccessError('Path resolves outside the folders granted to this task.')
  }
  const realDenied = isDeniedPath(existing, mode)
  if (realDenied) throw new PathAccessError(realDenied)

  /* A path that does not exist yet inherits the containment of the directory it
   * would land in, so its parent is judged. When the target is already on disk,
   * the real-path check above proved where it sits and the parent adds nothing —
   * keeping it there wrongly refused "create the folder you were just granted",
   * whose own parent was never part of any grant. */
  const alreadyThere = await fs
    .stat(normalized)
    .then(() => true)
    .catch(() => false)

  if ((mode === 'write' || mode === 'delete') && !alreadyThere) {
    const realParent = await deepestRealPath(dirname(normalized))
    if (!names.some((root) => isWithin(root, realParent))) {
      throw new PathAccessError('Path resolves outside the folders granted to this task.')
    }
    const parentDenied = isDeniedPath(realParent, mode)
    if (parentDenied) throw new PathAccessError(parentDenied)
  }

  if (mode === 'read') {
    await fs.access(normalized)
  }

  return normalized
}

export function shortenPath(path: string, roots: string[]): string {
  for (const root of roots) {
    if (isWithin(root, path)) {
      const rel = relative(root, path)
      return rel ? rel : '.'
    }
  }
  return path
}

export function joinInside(root: string, ...parts: string[]): string {
  const target = join(root, ...parts)
  if (!isWithin(root, target)) throw new PathAccessError('Resolved path escaped its root.')
  return target
}
