// ============================================================================
// TERMINAL COMMAND ENGINE — VFS path utilities
// ----------------------------------------------------------------------------
// Lexical path normalization mirroring POSIX dirname/basename semantics for
// the workspace-absolute VFS namespace ('/' is the mount root). All helpers
// are pure string functions; existence checks stay with statNode.
// ============================================================================

/** Splits a path into segments, dropping empty and '.' components. */
function toSegments(path: string): string[] {
  return path.split('/').filter((seg) => seg.length > 0 && seg !== '.');
}

/**
 * Normalizes an absolute path: collapses '//', resolves '.' and '..' lexically
 * and strips trailing slashes. '..' at the root clamps to '/' (POSIX cd /..).
 */
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const seg of toSegments(path)) {
    if (seg === '..') {
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return `/${out.join('/')}`;
}

/**
 * Resolves `p` against `cwd`. Absolute arguments are normalized as-is;
 * relative arguments are joined onto cwd first. The result is always a
 * workspace-absolute path with no '..' left in it.
 */
export function resolvePath(cwd: string, p: string): string {
  const base = p.startsWith('/') ? p : `${cwd}/${p}`;
  return normalizePath(base);
}

/** Parent directory of an absolute path ('/' is its own parent). */
export function dirname(path: string): string {
  const norm = normalizePath(path);
  if (norm === '/') return '/';
  const idx = norm.lastIndexOf('/');
  return idx <= 0 ? '/' : norm.slice(0, idx);
}

/** Final path component ('' for the root). */
export function basename(path: string): string {
  const norm = normalizePath(path);
  if (norm === '/') return '';
  return norm.slice(norm.lastIndexOf('/') + 1);
}

/** Joins a directory and a name, handling the root special case. */
export function joinPath(dir: string, name: string): string {
  const norm = normalizePath(dir);
  return norm === '/' ? `/${name}` : `${norm}/${name}`;
}

/**
 * Replaces the `srcRoot` prefix of `p` with `dstRoot` (both absolute).
 * Used by cp -r to map source subtrees onto the destination.
 */
export function rebasePath(p: string, srcRoot: string, dstRoot: string): string {
  const src = normalizePath(srcRoot);
  const rel = normalizePath(p).slice(src.length);
  return normalizePath(`${normalizePath(dstRoot)}${rel}`);
}

/** True when the path refers to the workspace mount root itself. */
export function isRoot(path: string): boolean {
  return normalizePath(path) === '/';
}

/**
 * Renders a display path for command output. `startGiven` is the path exactly
 * as the user typed it ('.', 'src', '/src'); `startAbs` is its resolved
 * absolute form; `absolute` is any path within that subtree. find/tree/du use
 * this to keep output shaped like the input argument.
 */
export function displayPath(startGiven: string, startAbs: string, absolute: string): string {
  const start = normalizePath(startAbs);
  const target = normalizePath(absolute);
  const label = startGiven.replace(/\/+$/, '') || '/';
  if (target === start) return label === '/' ? '/' : label;
  const rel = target.slice(start.length);
  return label === '/' ? `/${rel.replace(/^\//, '')}` : `${label}${rel.startsWith('/') ? '' : '/'}${rel}`;
}
