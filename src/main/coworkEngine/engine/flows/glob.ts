// Glob matcher for event-type patterns and host allowlists.

/**
 * A tiny wildcard language: `*` matches zero or more characters except `.`,
 * `**` matches zero or more characters including `.`, and `?` matches exactly
 * one character. Matching uses bounded dynamic programming rather than regex
 * compilation, so a pattern from an untrusted draft cannot become a
 * catastrophic-backtracking expression.
 */

/** Hard cap on pattern length. */
export const MAX_GLOB_LENGTH = 200;
/** Hard cap on matched value length. */
export const MAX_GLOB_VALUE_LENGTH = 400;

/** Validated glob with a canonical source. */
export interface CompiledGlob {
  readonly source: string;
  readonly literal: boolean;
  readonly hasDeep: boolean;
}

/** Compile a glob; throws on empty or oversized input. */
export function compileGlob(pattern: string): CompiledGlob {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new Error('empty glob pattern');
  }
  if (pattern.length > MAX_GLOB_LENGTH) {
    throw new Error(`glob pattern exceeds ${MAX_GLOB_LENGTH} characters`);
  }
  const collapsed = pattern.replace(/\*{3,}/g, '**');
  return {
    source: collapsed,
    literal: !collapsed.includes('*') && !collapsed.includes('?'),
    hasDeep: collapsed.includes('**'),
  };
}

type GlobToken =
  | { readonly t: 'lit'; readonly c: string }
  | { readonly t: 'one' }
  | { readonly t: 'seg' }
  | { readonly t: 'deep' };

function tokenize(pattern: string): readonly GlobToken[] {
  const tokens: GlobToken[] = [];
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        tokens.push({ t: 'deep' });
        i += 2;
      } else {
        tokens.push({ t: 'seg' });
        i += 1;
      }
      continue;
    }
    if (c === '?') {
      tokens.push({ t: 'one' });
      i += 1;
      continue;
    }
    tokens.push({ t: 'lit', c });
    i += 1;
  }
  return tokens;
}

/** Match a value against a compiled glob with rolling-row DP. */
export function globMatches(glob: CompiledGlob, value: string): boolean {
  if (glob.literal) return glob.source === value;
  if (value.length > MAX_GLOB_VALUE_LENGTH) return false;
  const tokens = tokenize(glob.source);
  const n = value.length;
  const next = new Array<boolean>(n + 1).fill(false);
  next[n] = true;
  const cur = new Array<boolean>(n + 1).fill(false);
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    cur[n] = token?.t === 'seg' || token?.t === 'deep' ? (next[n] ?? false) : false;
    for (let j = n - 1; j >= 0; j -= 1) {
      switch (token?.t) {
        case 'lit':
          cur[j] = value[j] === token.c && (next[j + 1] ?? false);
          break;
        case 'one':
          cur[j] = next[j + 1] ?? false;
          break;
        case 'seg':
          cur[j] = (next[j] ?? false) || (value[j] !== '.' && (cur[j + 1] ?? false));
          break;
        case 'deep':
          cur[j] = (next[j] ?? false) || (cur[j + 1] ?? false);
          break;
        default:
          cur[j] = false;
      }
    }
    for (let j = 0; j <= n; j += 1) next[j] = cur[j] ?? false;
  }
  return next[0] ?? false;
}

/** Production matcher; malformed patterns simply do not match. */
export function matchesEventPattern(pattern: string, eventType: string): boolean {
  try {
    return globMatches(compileGlob(pattern), eventType);
  } catch {
    return false;
  }
}

/** Validate a pattern without matching; an issue message or null. */
export function globIssue(pattern: string): string | null {
  try {
    compileGlob(pattern);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'invalid glob pattern';
  }
}

/** Host-glob helper for egress allowlists. */
export function hostMatchesGlob(pattern: string, host: string): boolean {
  try {
    return globMatches(compileGlob(pattern.toLowerCase()), host.toLowerCase());
  } catch {
    return false;
  }
}
