// ============================================================================
// VFS PATH ALGEBRA — POSIX-style virtual mount path utilities
// ----------------------------------------------------------------------------
// Every user-facing VFS path is absolute inside its workspace mount ('/' is
// the workspace root). This module implements the pure path algebra used by
// every other VFS subsystem: normalization, traversal detection, segment
// decomposition, containment checks and natural (numeric-aware) ordering.
//
// The functions here are deliberately pure and dependency-free. Functions
// that can reject malformed input do so by throwing the internal
// PathFormatError; engine boundaries convert that into Result values via
// assertSafePath (never let it escape a module boundary).
// ============================================================================

import { err, ok, type Result, Errors, domainError } from './types';

/** The absolute root of every workspace mount. */
export const WORKSPACE_ROOT = '/';

/** Hard cap on both raw and normalized path length. */
export const MAX_PATH_LENGTH = 1024;

/** Maximum number of path segments (defensive bound; derived from length). */
export const MAX_PATH_SEGMENTS = 128;

/** Classification of why a path was rejected by normalizePath. */
export type PathIssue = 'invalid' | 'traversal' | 'too_long';

/**
 * Internal, thrown-only error describing a malformed virtual path. It is
 * always caught inside the VFS layer (see assertSafePath and tryNormalizePath)
 * and converted into a typed DomainError before crossing a module boundary.
 */
export class PathFormatError extends Error {
  readonly issue: PathIssue;

  constructor(issue: PathIssue, message: string) {
    super(message);
    this.name = 'PathFormatError';
    this.issue = issue;
  }
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/**
 * Normalize a virtual mount path: resolve '.' and '..' segments, collapse
 * duplicate slashes, and guarantee the result is absolute.
 *
 * Throws PathFormatError when the input is not a string starting with '/',
 * contains a NUL byte, exceeds MAX_PATH_LENGTH, or contains a '..' segment
 * that would escape above the workspace root.
 */
export function normalizePath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new PathFormatError('invalid', 'Path must be a non-empty string.');
  }
  if (input.includes('\0')) {
    throw new PathFormatError('invalid', 'Path contains a forbidden NUL byte.');
  }
  if (!input.startsWith(WORKSPACE_ROOT)) {
    throw new PathFormatError('invalid', `Path '${input}' must start with '${WORKSPACE_ROOT}'.`);
  }
  if (input.length > MAX_PATH_LENGTH) {
    throw new PathFormatError('too_long', `Path exceeds the ${MAX_PATH_LENGTH}-character limit (${input.length} chars).`);
  }
  const stack: string[] = [];
  for (const segment of input.split('/')) {
    if (segment.length === 0 || segment === '.') continue;
    if (segment === '..') {
      if (stack.length === 0) {
        throw new PathFormatError('traversal', `Path '${input}' escapes the workspace root via '..'.`);
      }
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  if (stack.length > MAX_PATH_SEGMENTS) {
    throw new PathFormatError('too_long', `Path resolves to more than ${MAX_PATH_SEGMENTS} segments.`);
  }
  const normalized = stack.length === 0 ? WORKSPACE_ROOT : `${WORKSPACE_ROOT}${stack.join('/')}`;
  if (normalized.length > MAX_PATH_LENGTH) {
    throw new PathFormatError('too_long', `Normalized path exceeds the ${MAX_PATH_LENGTH}-character limit.`);
  }
  return normalized;
}

/** Non-throwing variant of normalizePath: returns null for malformed input. */
export function tryNormalizePath(input: string): string | null {
  try {
    return normalizePath(input);
  } catch {
    return null;
  }
}

/**
 * Validate and normalize a user-supplied path, producing a typed Result.
 * Malformed paths map to INVALID_INPUT; '..' escapes above the workspace
 * root map to PATH_TRAVERSAL.
 */
export function assertSafePath(input: string): Result<string> {
  try {
    return ok(normalizePath(input));
  } catch (thrown) {
    if (thrown instanceof PathFormatError) {
      if (thrown.issue === 'traversal') {
        return err(
          domainError('PATH_TRAVERSAL', thrown.message, { details: { path: input.slice(0, 256) } }),
        );
      }
      if (thrown.issue === 'too_long') {
        return err(Errors.invalidInput(thrown.message, 'path'));
      }
      return err(Errors.invalidInput(thrown.message, 'path'));
    }
    return err(Errors.internal(thrown instanceof Error ? thrown.message : String(thrown)));
  }
}

// ---------------------------------------------------------------------------
// Composition & decomposition
// ---------------------------------------------------------------------------

/**
 * Join a base path with a relative or absolute second component and
 * normalize the result. An absolute `b` wins (POSIX-style), matching the
 * behavior of path.resolve. Throws PathFormatError via normalizePath.
 */
export function joinPath(a: string, b: string): string {
  if (b.startsWith(WORKSPACE_ROOT)) return normalizePath(b);
  return normalizePath(`${a}/${b}`);
}

/** Parent directory of a normalized path. dirname('/') === '/'. */
export function dirname(p: string): string {
  let s = p;
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (s === WORKSPACE_ROOT) return WORKSPACE_ROOT;
  const idx = s.lastIndexOf('/');
  if (idx <= 0) return WORKSPACE_ROOT;
  return s.slice(0, idx);
}

/** Final path segment. basename('/') === '/' for the workspace root. */
export function basename(p: string): string {
  let s = p;
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (s === WORKSPACE_ROOT) return WORKSPACE_ROOT;
  return s.slice(s.lastIndexOf('/') + 1);
}

/**
 * Last (shortest) extension of the final segment, lowercased, including the
 * dot. Multi-dot names yield only the final extension: extname of
 * 'archive.tar.gz' is '.gz' (use fullExtensions for the compound form).
 * Leading-dot files ('.env') have no extension.
 */
export function extname(p: string): string {
  const name = basename(p);
  if (name === WORKSPACE_ROOT || name === '.') return '';
  const scan = name.startsWith('.') ? name.slice(1) : name;
  const lastDot = scan.lastIndexOf('.');
  if (lastDot === -1) return '';
  return scan.slice(lastDot).toLowerCase();
}

/**
 * Full compound extension of the final segment, lowercased: fullExtensions
 * of 'archive.tar.gz' is '.tar.gz'; '.env.example' yields '.env.example'.
 * Returns '' when the name has no extension.
 */
export function fullExtensions(p: string): string {
  const name = basename(p);
  if (name === WORKSPACE_ROOT || name === '.') return '';
  const scan = name.startsWith('.') ? name.slice(1) : name;
  const firstDot = scan.indexOf('.');
  if (firstDot === -1) return '';
  return scan.slice(firstDot).toLowerCase();
}

/**
 * Whether `child` is equal to or nested inside `parent` on the virtual
 * mount. The root ('/') contains every absolute path.
 */
export function isWithin(parent: string, child: string): boolean {
  if (parent === child) return true;
  if (parent === WORKSPACE_ROOT) return child.startsWith(WORKSPACE_ROOT);
  const prefix = parent.endsWith(WORKSPACE_ROOT) ? parent : `${parent}/`;
  return child.startsWith(prefix);
}

/** Path segments below the root: segments('/data/a.csv') === ['data','a.csv']. */
export function segments(p: string): string[] {
  if (p === WORKSPACE_ROOT) return [];
  return p.split('/').filter((s) => s.length > 0);
}

/** Depth below the root: depth('/') === 0, depth('/a/b') === 2. */
export function depth(p: string): number {
  return segments(p).length;
}

// ---------------------------------------------------------------------------
// Natural ordering (numeric-aware, used for directory listings)
// ---------------------------------------------------------------------------

function isDigitCode(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

/**
 * Natural (human) ordering comparator for names: digit runs compare by
 * numeric value so 'file2' sorts before 'file10'; non-digit runs compare
 * case-insensitively. Returns -1 / 0 / 1.
 */
export function naturalCompare(a: string, b: string): number {
  let ia = 0;
  let ib = 0;
  while (ia < a.length && ib < b.length) {
    const da = isDigitCode(a.charCodeAt(ia));
    const dbv = isDigitCode(b.charCodeAt(ib));
    if (da && dbv) {
      let ja = ia;
      while (ja < a.length && isDigitCode(a.charCodeAt(ja))) ja += 1;
      let jb = ib;
      while (jb < b.length && isDigitCode(b.charCodeAt(jb))) jb += 1;
      const na = a.slice(ia, ja).replace(/^0+/, '') || '0';
      const nb = b.slice(ib, jb).replace(/^0+/, '') || '0';
      if (na.length !== nb.length) return na.length < nb.length ? -1 : 1;
      if (na !== nb) return na < nb ? -1 : 1;
      ia = ja;
      ib = jb;
    } else {
      const la = a.slice(ia, ia + 1).toLowerCase();
      const lb = b.slice(ib, ib + 1).toLowerCase();
      if (la !== lb) return la < lb ? -1 : 1;
      ia += 1;
      ib += 1;
    }
  }
  const remainA = a.length - ia;
  const remainB = b.length - ib;
  if (remainA === remainB) return 0;
  return remainA < remainB ? -1 : 1;
}
