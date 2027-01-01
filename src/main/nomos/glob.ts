/**
 * Glob matching for policy patterns.
 *
 * WHY THIS EXISTS. Policy patterns are the one place a person writes a rule in
 * a few characters and expects it to mean exactly what it looks like: the
 * Custom role's tool allow/deny lists, and the resource scopes inside
 * capability tokens. The old matcher here understood only `*`, compiled the
 * pattern through `new RegExp` (so a pattern was also a regex fragment until it
 * was escaped just right), and was case-insensitive everywhere. This one is a
 * deliberate, linear walk over the pattern instead:
 *
 *   `*`  any run of characters, including none
 *   `?`  exactly one character
 *
 * Everything else is literal, backslash included (Windows resource paths are
 * full of them, so `\` can never mean "escape"). There is no regex underneath,
 * so no pattern can smuggle in a group, an anchor or catastrophic backtracking;
 * the worst case is the classic star-backtracking walk, bounded here by the
 * length caps below.
 *
 * MATCHING IS THE EASY HALF; FAILING CLOSED IS THE OTHER. An empty pattern
 * matches nothing (a rule that names nothing must not silently become `*`), a
 * pattern over the length cap matches nothing, and a non-string value matches
 * nothing. Callers that use a pattern as an ALLOW list therefore deny by
 * default, and callers that use one as a DENY list still get an exact literal
 * for every ordinary name.
 */

/** Longest pattern accepted. A pattern is a rule a person wrote; 4 KiB is far
 *  beyond any real one and keeps the backtracking walk bounded. */
export const GLOB_MAX_PATTERN = 4096

/** Longest value matched against. Tool names and resources are short; the cap
 *  keeps a hostile argument from turning a match into a denial-of-service. */
export const GLOB_MAX_VALUE = 64 * 1024

export interface GlobOptions {
  /** Case-sensitive matching. Defaults to false, matching the historical
   *  behaviour of tool-name policies (which compare lowercase names anyway).
   *  Resource scopes in capability tokens pass true: URLs and paths are
   *  case-sensitive by nature. */
  caseSensitive?: boolean
}

function fold(value: string, caseSensitive: boolean): string {
  return caseSensitive ? value : value.toLowerCase()
}

/**
 * Does `value` match the glob `pattern`? Never throws, never touches a regex.
 * `*` matches any run, `?` matches one character, everything else is literal.
 */
export function globMatch(pattern: string, value: string, options: GlobOptions = {}): boolean {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false
  if (pattern.length === 0 || pattern.length > GLOB_MAX_PATTERN) return false
  if (value.length > GLOB_MAX_VALUE) return false

  const caseSensitive = options.caseSensitive === true
  const p = fold(pattern, caseSensitive)
  const v = fold(value, caseSensitive)

  let pi = 0
  let vi = 0
  /* Where the last `*` was, and how much of the value it has swallowed so far.
   * On a mismatch we give the star one more character and retry from the
   * pattern just after it. This is the standard greedy walk; `?` and literals
   * after a star are re-tried against each new starting point. */
  let starAt = -1
  let starConsumed = 0

  while (vi < v.length) {
    const pc = pi < p.length ? p[pi] : undefined
    if (pc === '*') {
      starAt = pi
      starConsumed = vi
      pi += 1
      continue
    }
    if (pc === '?' || (pc !== undefined && pc === v[vi])) {
      pi += 1
      vi += 1
      continue
    }
    if (starAt >= 0) {
      starConsumed += 1
      vi = starConsumed
      pi = starAt + 1
      continue
    }
    return false
  }

  /* Trailing stars may match nothing at all. */
  while (pi < p.length && p[pi] === '*') pi += 1
  return pi === p.length
}

/** True when any non-blank pattern matches. The allow/deny list helper: a
 *  blank entry is not a rule and can never match everything by accident. */
export function globAny(
  patterns: readonly string[],
  value: string,
  options: GlobOptions = {}
): boolean {
  return patterns.some((pattern) => pattern.trim().length > 0 && globMatch(pattern.trim(), value, options))
}
