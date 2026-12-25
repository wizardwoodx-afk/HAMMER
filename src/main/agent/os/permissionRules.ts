/**
 * Ordered permission rules: the person's own allow / ask / deny patterns,
 * resolved by specificity — never by the order they happen to sit in a list.
 *
 * The law (one place, pure, testable):
 *   - a rule matches when its tool matches (`*` or the exact tool name) AND
 *     its pattern glob-matches the call's subject (the shell command, the
 *     file path, or the tool name when neither exists);
 *   - among matches, a tool-specific rule beats a `*` rule;
 *   - then the longer pattern wins (more specific);
 *   - ties go to the later-authored rule.
 *
 * Rules only ever ADD scrutiny on top of the governance gate: `deny` blocks
 * outright, `ask` forces a human turn, and `allow` changes nothing — the
 * gate's own deny/steer verdicts and every ruin protection still apply.
 * A rule can never talk the app out of a protection it already had.
 */

export type PermissionRuleAction = 'allow' | 'ask' | 'deny'

export interface PermissionRule {
  id: string
  /** Tool name this rule governs, or `*` for every tool. */
  tool: string
  /** Glob pattern (`*` = any run of characters) matched against the subject. */
  pattern: string
  action: PermissionRuleAction
  createdAt: string
}

/** Glob → anchored RegExp. `*` is the only metacharacter; matching is
 *  case-insensitive (shell commands and Windows paths do not respect case). */
export function matchPattern(pattern: string, subject: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s\\S]*')
  return new RegExp(`^${source}$`, 'i').test(subject)
}

/**
 * Specificity order, most specific first in the returned comparison:
 * a negative result means `a` outranks `b`. Tool-specific beats catch-all;
 * the longer pattern wins; equal lengths compare by code unit so the order
 * is total and stable regardless of how the rules were typed in.
 */
export function compareRuleSpecificity(
  a: { tool: string; pattern: string },
  b: { tool: string; pattern: string }
): number {
  const aExact = a.tool === '*' ? 0 : 1
  const bExact = b.tool === '*' ? 0 : 1
  if (aExact !== bExact) return bExact - aExact
  if (a.pattern.length !== b.pattern.length) return b.pattern.length - a.pattern.length
  return a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : 0
}

/** The one winning rule for a call, or null when no rule matches. */
export function evaluatePermissionRules(
  rules: readonly PermissionRule[],
  tool: string,
  subject: string
): PermissionRule | null {
  let winner: PermissionRule | null = null
  let winnerIndex = -1
  rules.forEach((rule, index) => {
    if (rule.tool !== '*' && rule.tool !== tool) return
    if (!matchPattern(rule.pattern, subject)) return
    if (!winner) {
      winner = rule
      winnerIndex = index
      return
    }
    const cmp = compareRuleSpecificity(rule, winner)
    if (cmp < 0 || (cmp === 0 && index > winnerIndex)) {
      winner = rule
      winnerIndex = index
    }
  })
  return winner
}

/** What a rule matches against: the command being run, else the path being
 *  touched, else the tool's own name. Deterministic per tool shape. */
export function subjectForArgs(tool: string, args: Record<string, unknown>): string {
  for (const key of ['command', 'path', 'filePath', 'file', 'url']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return tool
}
