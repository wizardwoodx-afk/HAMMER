/**
 * Work Engine — pure path utilities.
 *
 * Sandbox rules, fs tools, and workspace management need path logic that
 * behaves identically in Node main, tests, and the preview runtime — so
 * this module implements a small POSIX-flavored path layer with no
 * `node:path` import. All inputs are treated as `/`-separated absolute or
 * workspace-relative paths; Windows drive letters are normalized away by
 * the Electron-side adapter before reaching the engine.
 */

/* ------------------------------------------------------------------ */
/* Normalization                                                       */
/* ------------------------------------------------------------------ */

/** Normalize separators, collapse `.` and `..`, strip trailing slashes. */
export function normalizePath(input: string): string {
  // The engine keeps a POSIX-flavoured layer, but the desktop host hands it
  // real Windows paths (drive letter + backslashes). Normalize both spellings
  // to the same internal form so containment checks work on every platform.
  const normalized = input.replace(/\\/g, '/')
  const drive = /^([A-Za-z]:)\//.exec(normalized)?.[1] ?? ''
  const rest = drive ? normalized.slice(drive.length + 1) : normalized
  const isAbs = drive !== '' || rest.startsWith('/')
  const parts = rest.split('/').filter((p) => p.length > 0 && p !== '.')
  const stack: string[] = []
  for (const part of parts) {
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop()
      } else if (!isAbs) {
        stack.push('..')
      }
      // Absolute paths can't go above root — drop it.
    } else {
      stack.push(part)
    }
  }
  const joined = stack.join('/')
  if (drive) return `${drive}/${joined}`
  if (isAbs) return `/${joined}`
  return joined === '' ? '.' : joined
}

export function joinPath(...segments: readonly string[]): string {
  return normalizePath(segments.join('/'))
}

export function dirname(input: string): string {
  const normalized = normalizePath(input)
  if (normalized === '/' || normalized === '.') return '.'
  const lastSlash = normalized.lastIndexOf('/')
  if (lastSlash === -1) return '.'
  if (lastSlash === 0) return '/'
  return normalizePath(normalized.slice(0, lastSlash))
}

export function basename(input: string): string {
  const normalized = normalizePath(input)
  if (normalized === '/' || normalized === '.') return normalized
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

export function extname(input: string): string {
  const name = basename(input)
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return ''
  return name.slice(dot)
}

/** Split into segments; absolute paths start with `''`. */
export function segments(input: string): readonly string[] {
  return normalizePath(input).split('/').filter((p) => p.length > 0)
}

/* ------------------------------------------------------------------ */
/* Relations                                                           */
/* ------------------------------------------------------------------ */

/** True when `child` equals or lies inside `parent`. */
export function isWithin(parent: string, child: string): boolean {
  const p = normalizePath(parent)
  const c = normalizePath(child)
  if (p === c) return true
  if (p === '/') return c.startsWith('/')
  return c === p || c.startsWith(`${p}/`)
}

/** Relative path from `from` to `to` when `to` is inside `from`, else null. */
export function relativeWithin(parent: string, child: string): string | null {
  if (!isWithin(parent, child)) return null
  const p = normalizePath(parent)
  const c = normalizePath(child)
  if (p === c) return '.'
  if (p === '/') return c.slice(1)
  return c.slice(p.length + 1)
}

/** Lexicographic path compare — stable ordering for listings. */
export function comparePaths(a: string, b: string): number {
  const sa = segments(a)
  const sb = segments(b)
  const len = Math.min(sa.length, sb.length)
  for (let i = 0; i < len; i++) {
    const cmp = sa[i] < sb[i] ? -1 : sa[i] > sb[i] ? 1 : 0
    if (cmp !== 0) return cmp
  }
  return sa.length - sb.length
}

/* ------------------------------------------------------------------ */
/* Safety                                                              */
/* ------------------------------------------------------------------ */

/** Reject null bytes, Windows reserved device names, and traversal tails. */
export function isSafeSegment(segment: string): boolean {
  if (segment.length === 0 || segment.length > 255) return false
  if (segment.includes('\0')) return false
  if (segment === '.' || segment === '..') return false
  const reserved = new Set(['con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'com4', 'lpt1', 'lpt2', 'lpt3'])
  if (reserved.has(segment.toLowerCase())) return false
  // Windows forbidden characters — engines reject early even on POSIX hosts.
  if (/[<>:"|?*]/.test(segment)) return false
  return true
}

/** Every segment must pass `isSafeSegment` and path must stay within root. */
export function isSafeWorkspacePath(root: string, candidate: string): boolean {
  const normalized = normalizePath(candidate)
  if (normalized.startsWith('/')) {
    // An absolute candidate is only safe when it is already inside the root;
    // never reinterpret it as relative to the root.
    return isWithin(root, normalized) && segments(normalized).every(isSafeSegment)
  }
  if (normalized.includes('..')) return false
  if (!isWithin(root, joinPath(root, normalized))) return false
  return segments(normalized).every(isSafeSegment)
}

/* ------------------------------------------------------------------ */
/* Depth and display                                                   */
/* ------------------------------------------------------------------ */

export function depthOf(input: string): number {
  return segments(input).length
}

/** Pretty display: leading `~/` for home, middle-truncated if long. */
export function displayPath(input: string, home?: string, maxLength: number = 48): string {
  let display = normalizePath(input)
  if (home && isWithin(home, display) && display !== home) {
    display = `~${display.slice(home.length)}`
  }
  return display.length > maxLength ? `${display.slice(0, maxLength - 1)}…` : display
}
