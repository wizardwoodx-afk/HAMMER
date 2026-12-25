// ============================================================================
// TERMINAL COMMAND ENGINE — glob (pathname) expansion
// ----------------------------------------------------------------------------
// POSIX fnmatch-style translation used by the executor for `ls *.csv`,
// `rm temp_*.log` and by `find -name`. `*` -> [^/]*, `?` -> [^/], bracket
// classes with ranges and `!` negation. Quoted wildcard characters (via the
// tokenizer's quote mask) stay literal. When a pattern matches nothing the
// argument passes through unchanged (POSIX behavior).
// ============================================================================

/** Glob metacharacters. */
const GLOB_CHARS = new Set(['*', '?', '[', ']']);

function escapeRegExp(ch: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch;
}

/**
 * True when `text` contains at least one UNQUOTED glob metacharacter.
 * `mask[i] === true` marks the character at index i as quoted (single/double
 * quotes or a backslash escape) and therefore literal.
 */
export function hasGlobChars(text: string, mask?: readonly boolean[]): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (mask !== undefined && mask[i] === true) continue;
    if (GLOB_CHARS.has(text[i])) return true;
  }
  return false;
}

/**
 * Translates a glob pattern into an anchored RegExp. `null` when the pattern
 * contains no unquoted metacharacters (fast path — nothing to expand).
 */
export function globToRegExp(pattern: string, mask?: readonly boolean[]): RegExp | null {
  if (!hasGlobChars(pattern, mask)) return null;
  let out = '^';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    const quoted = mask !== undefined && mask[i] === true;
    if (!quoted && ch === '*') {
      while (i + 1 < pattern.length && pattern[i + 1] === '*') i += 1;
      out += '[^/]*';
    } else if (!quoted && ch === '?') {
      out += '[^/]';
    } else if (!quoted && ch === '[') {
      const classBody = readBracketClass(pattern, i);
      if (classBody === null) {
        out += escapeRegExp(ch);
      } else {
        out += classBody.source;
        i = classBody.end;
      }
    } else {
      out += escapeRegExp(ch);
    }
    i += 1;
  }
  return new RegExp(`${out}$`);
}

/** Parses a [...] class starting at `start` (the '['); null when unterminated. */
function readBracketClass(pattern: string, start: number): { source: string; end: number } | null {
  let i = start + 1;
  let body = '';
  let negate = false;
  if (pattern[i] === '!') {
    negate = true;
    i += 1;
  }
  // A ']' immediately after '[' (or '[!') is a literal member.
  if (pattern[i] === ']') {
    body += '\\]';
    i += 1;
  }
  while (i < pattern.length && pattern[i] !== ']') {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      body += escapeRegExp(pattern[i + 1]);
      i += 2;
      continue;
    }
    // Preserve ranges like a-z; escape everything else that regex treats specially.
    if (ch === '-' && body.length > 0 && pattern[i + 1] !== ']' && pattern[i + 1] !== undefined) {
      body += '-';
      i += 1;
      continue;
    }
    body += escapeRegExp(ch);
    i += 1;
  }
  if (i >= pattern.length) return null;
  return { source: `[${negate ? '^' : ''}${body}]`, end: i };
}

/** Matches a single name against a glob pattern (find -name, tree filters). */
export function globMatchName(pattern: string, name: string): boolean {
  const re = globToRegExp(pattern);
  return re === null ? name === pattern : re.test(name);
}

/**
 * Expands one argument against a list of candidate names.
 *  - No unquoted glob chars -> the argument passes through as-is.
 *  - Matches found -> sorted match list (POSIX orders expansion).
 *  - No matches -> the original argument passes through literally.
 * Hidden files (leading '.') are excluded unless the pattern itself starts
 * with '.' — matching shell pathname-expansion defaults.
 */
export function expandGlobArg(arg: string, names: readonly string[], mask?: readonly boolean[]): string[] {
  const re = globToRegExp(arg, mask);
  if (re === null) return [arg];
  const allowDot = arg.startsWith('.');
  const matches = names.filter((n) => (allowDot || !n.startsWith('.')) && re.test(n));
  if (matches.length === 0) return [arg];
  return matches.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Splits an argument into a literal directory prefix and the final segment,
 * e.g. 'src/*.ts' -> { dir: 'src/', base: '*.ts' }. Returns null when an
 * earlier segment also contains glob characters (multi-segment globs pass
 * through literally — the common cases stay fast and predictable).
 */
export function splitGlobSegments(arg: string): { dir: string; base: string } | null {
  const idx = arg.lastIndexOf('/');
  if (idx === -1) return { dir: '', base: arg };
  const dir = arg.slice(0, idx + 1);
  const base = arg.slice(idx + 1);
  const dirParts = dir.split('/').filter((p) => p.length > 0);
  for (const part of dirParts) {
    if (/[*?[\]]/.test(part)) return null;
  }
  return { dir, base };
}
