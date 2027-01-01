/**
 * Policy Gateway — a standalone, deterministic tool-call policy evaluator.
 *
 * The tool layer calls evaluate() and acts on the returned verdict; this
 * module never executes a tool itself. It is standalone on purpose: it does
 * not import any existing permission engine, so its semantics can be reasoned
 * about (and tested) in isolation.
 *
 * Semantics
 * ---------
 * - Rules are ORDERED. Evaluation walks them in order and the FIRST rule
 *   whose conditions all pass wins; later rules are not consulted.
 * - Conditions are structured data only (tool-name patterns, exact argument
 *   equality, regexes over individual arguments, regexes over the serialized
 *   arguments). There is no eval and no expression language.
 * - Fail-closed: evaluate() NEVER throws. Any internal error while evaluating
 *   (unserializable arguments, a throwing getter, a malformed input, …)
 *   returns a `deny` decision with reason `evaluator_error`. A broken
 *   evaluator must never become an `allow`.
 * - Default action: when no rule matches, `defaultAction` applies. The
 *   constructor default is `deny` — the safe production posture. Production
 *   callers should construct the gateway with explicit allow rules and leave
 *   the default at `deny`.
 *
 * !!! INIT RISK — UNGOVERNED CONFIGURATION !!!
 * Zero rules + `defaultAction: 'allow'` means every tool call is allowed:
 * nothing is governed, gated, or recorded as a policy decision beyond the
 * default. That combination is an ungoverned initialization and must never
 * be used in production. If a caller can construct the gateway, a caller
 * mistake here silently opens every tool. Prefer the `deny` default and add
 * explicit rules for the calls that should be allowed.
 *
 * Rule conditions (all must pass for a rule to match)
 * ---------------------------------------------------
 * - `tools`: tool-name patterns — exact name, a prefix ending in `*`
 *   (e.g. `file_*`), or `*` for any tool. Omitted means "any tool"; an empty
 *   list matches no tool. See toolNameMatches().
 * - `argEquals`: every entry must be present in the arguments and equal the
 *   expected string after String() coercion of the actual value, so numeric
 *   and boolean arguments compare by their string form. A missing argument
 *   never matches.
 * - `argMatches`: every entry must be present and String(argument) must match
 *   the regex source. A missing argument never matches.
 * - `blockedPatterns`: regex sources tested against JSON.stringify(args). If
 *   a gated rule (tool + argEquals + argMatches all pass) has a blocked
 *   pattern that hits, the verdict is immediately `deny` regardless of that
 *   rule's effect, and the decision reports the pattern in `blockedPattern`.
 *   Blocked patterns are a veto scoped to their rule, not a global pre-check.
 *
 * Decision reasons are stable codes: `rule_matched`, `blocked_pattern`,
 * `no_matching_rule`, `max_tool_calls_exceeded`, `evaluator_error`.
 *
 * Run accounting
 * --------------
 * evaluate(input, runId) consumes ONE tool-call slot for that run on every
 * call — allowed, denied, capped, or errored alike. When
 * `maxToolCallsPerRun` is set and a runId is given, the call that pushes the
 * run's count strictly over the maximum is denied with reason
 * `max_tool_calls_exceeded` before any rule is consulted. Counts are tracked
 * whenever a runId is given (even without a maximum) so toolCallsInRun() can
 * report them; resetRun() clears one run.
 *
 * Bill of materials
 * -----------------
 * Every decision carries `bomHash`: sha256 of the JSON of
 * { tool, verdict, ruleId, argsHash }, where argsHash is sha256 of a stable
 * (key-sorted) stringification of the arguments. The same tool, verdict,
 * rule, and arguments always produce the same bomHash.
 *
 * Configuration errors (invalid regexes, duplicate/empty ids, bad shapes)
 * throw PolicyGatewayError from the constructor / setRules() — never from
 * evaluate(). setRules() validates everything before replacing the rule set,
 * so a failed call leaves the previous rules in force.
 */
import { createHash } from 'node:crypto'
import { newId, nowIso } from '../util'

/* ── Types ─────────────────────────────────────────────────────────────────── */

export type PolicyVerdict = 'allow' | 'deny' | 'require_approval'

export interface PolicyRule {
  id: string
  name: string
  effect: PolicyVerdict
  /** Tool-name patterns: exact, prefix ending in `*`, or `*`. Omitted = any tool. */
  tools?: string[]
  /** Argument must be present and String(actual) === expected. */
  argEquals?: Record<string, string>
  /** Argument must be present and String(actual) must match the regex source. */
  argMatches?: Record<string, string>
  /**
   * Regex sources over JSON.stringify(args). A hit on a rule whose other
   * conditions pass vetoes the call to `deny` and is reported as
   * `blockedPattern` on the decision.
   */
  blockedPatterns?: string[]
  /** Carried onto the decision when this rule's verdict is require_approval. */
  approvers?: string[]
  description?: string
}

export interface ToolCallInput {
  tool: string
  args?: Record<string, unknown>
  agentId?: string
  risk?: string
  sideEffect?: string
}

export interface PolicyDecision {
  verdict: PolicyVerdict
  ruleId?: string
  ruleName?: string
  reason: string
  approvers?: string[]
  decisionId: string
  evaluatedAt: string
  bomHash: string
  blockedPattern?: string
}

export interface PolicyGatewayOptions {
  rules?: PolicyRule[]
  defaultAction?: PolicyVerdict
  maxToolCallsPerRun?: number
}

/* ── Typed errors ──────────────────────────────────────────────────────────── */

/** A Policy Gateway configuration error (bad rules, bad regex, bad options). */
export class PolicyGatewayError extends Error {
  override readonly name: string = 'PolicyGatewayError'
}

/* ── Pure helpers ──────────────────────────────────────────────────────────── */

const VERDICTS: ReadonlySet<string> = new Set(['allow', 'deny', 'require_approval'])

/**
 * Does a tool-name pattern match a tool name?
 *
 * Patterns are exact names, a prefix ending in `*` (the `*` alone is the
 * empty prefix and matches everything), or `*`. A `*` anywhere else is a
 * literal character, not a wildcard.
 */
export function toolNameMatches(pattern: string, tool: string): boolean {
  if (pattern.endsWith('*')) {
    return tool.startsWith(pattern.slice(0, -1))
  }
  return pattern === tool
}

/**
 * Return the first pattern that matches `text`, or null when none do.
 *
 * Patterns are regex sources. An invalid regex source is treated as a literal
 * substring instead of throwing — this helper is also used on its own, where
 * failing open to a substring check keeps a bad pattern from becoming a
 * silent never-match. (Inside the gateway, setRules() rejects invalid
 * regexes up front, so this fallback only matters to direct callers.)
 */
export function containsBlockedPattern(text: string, patterns: string[]): string | null {
  for (const pattern of patterns) {
    let matched: boolean
    try {
      matched = new RegExp(pattern).test(text)
    } catch {
      matched = text.includes(pattern)
    }
    if (matched) return pattern
  }
  return null
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Normalize a value for stable stringification; circular refs become a token. */
function normalizeForStableStringify(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return `bigint:${value.toString()}`
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
      return undefined
    }
    return value
  }
  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const normalized = normalizeForStableStringify(item, seen)
        return normalized === undefined ? null : normalized
      })
    }
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const normalized = normalizeForStableStringify(
        (value as Record<string, unknown>)[key],
        seen
      )
      if (normalized !== undefined) out[key] = normalized
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/** JSON.stringify with recursively sorted object keys (arrays keep order). */
function stableStringify(value: unknown): string {
  const normalized = normalizeForStableStringify(value, new Set())
  return JSON.stringify(normalized === undefined ? null : normalized)
}

/**
 * Internal: the decision bill-of-materials hash.
 * bomHash = sha256(JSON of { tool, verdict, ruleId, argsHash }), where
 * argsHash = sha256(stable stringify of args). Never throws: unserializable
 * arguments hash a fixed placeholder so an evaluator_error decision still
 * carries a deterministic bomHash.
 */
function decisionBOM(
  tool: string,
  verdict: PolicyVerdict,
  ruleId: string | undefined,
  args: Record<string, unknown>
): string {
  let argsHash: string
  try {
    argsHash = sha256Hex(stableStringify(args))
  } catch {
    argsHash = sha256Hex('[unserializable-args]')
  }
  return sha256Hex(JSON.stringify({ tool, verdict, ruleId, argsHash }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneRule(rule: PolicyRule): PolicyRule {
  const copy: PolicyRule = { id: rule.id, name: rule.name, effect: rule.effect }
  if (rule.tools !== undefined) copy.tools = [...rule.tools]
  if (rule.argEquals !== undefined) copy.argEquals = { ...rule.argEquals }
  if (rule.argMatches !== undefined) copy.argMatches = { ...rule.argMatches }
  if (rule.blockedPatterns !== undefined) copy.blockedPatterns = [...rule.blockedPatterns]
  if (rule.approvers !== undefined) copy.approvers = [...rule.approvers]
  if (rule.description !== undefined) copy.description = rule.description
  return copy
}

function assertCompiles(source: string, where: string): void {
  try {
    new RegExp(source)
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    throw new PolicyGatewayError(
      `Policy Gateway ${where} is not a valid regex source (${JSON.stringify(source)}): ${detail}`
    )
  }
}

function validateStringArray(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new PolicyGatewayError(`Policy Gateway ${where} must be an array of strings.`)
  }
  return value as string[]
}

function validateStringRecord(
  value: unknown,
  where: string
): Record<string, string> | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || Object.values(value).some((item) => typeof item !== 'string')) {
    throw new PolicyGatewayError(
      `Policy Gateway ${where} must be a record of string values.`
    )
  }
  return value as Record<string, string>
}

/**
 * Validate a whole rule set and return deep copies. Throws PolicyGatewayError
 * on the first problem; callers only swap their rule set after this returns,
 * so a failed validation leaves the previous rules untouched.
 */
function validateRules(rules: PolicyRule[]): PolicyRule[] {
  if (!Array.isArray(rules)) {
    throw new PolicyGatewayError('Policy Gateway rules must be an array.')
  }
  const seenIds = new Set<string>()
  const validated: PolicyRule[] = []
  for (let index = 0; index < rules.length; index += 1) {
    const raw: unknown = rules[index]
    const where = `rule at index ${index}`
    if (!isRecord(raw)) {
      throw new PolicyGatewayError(`Policy Gateway ${where} must be an object.`)
    }
    const rule = raw as unknown as PolicyRule
    if (typeof rule.id !== 'string' || rule.id.trim() === '') {
      throw new PolicyGatewayError(
        `Policy Gateway ${where} must have a nonempty string id.`
      )
    }
    const labeled = `rule "${rule.id}"`
    if (seenIds.has(rule.id)) {
      throw new PolicyGatewayError(`Policy Gateway rule ids must be unique (duplicate "${rule.id}").`)
    }
    seenIds.add(rule.id)
    if (rule.name !== undefined && typeof rule.name !== 'string') {
      throw new PolicyGatewayError(`Policy Gateway ${labeled} name must be a string.`)
    }
    if (!VERDICTS.has(rule.effect)) {
      throw new PolicyGatewayError(
        `Policy Gateway ${labeled} effect must be one of allow, deny, require_approval.`
      )
    }
    validateStringArray(rule.tools, `${labeled} tools`)
    if (rule.tools !== undefined && rule.tools.some((pattern) => pattern === '')) {
      throw new PolicyGatewayError(`Policy Gateway ${labeled} tools must not contain empty patterns.`)
    }
    validateStringRecord(rule.argEquals, `${labeled} argEquals`)
    const argMatches = validateStringRecord(rule.argMatches, `${labeled} argMatches`)
    if (argMatches !== undefined) {
      for (const [key, source] of Object.entries(argMatches)) {
        assertCompiles(source, `${labeled} argMatches["${key}"]`)
      }
    }
    const blockedPatterns = validateStringArray(
      rule.blockedPatterns,
      `${labeled} blockedPatterns`
    )
    if (blockedPatterns !== undefined) {
      for (const source of blockedPatterns) {
        assertCompiles(source, `${labeled} blockedPatterns`)
      }
    }
    validateStringArray(rule.approvers, `${labeled} approvers`)
    validated.push(cloneRule(rule))
  }
  return validated
}

/* ── Gateway ───────────────────────────────────────────────────────────────── */

export class PolicyGateway {
  readonly #defaultAction: PolicyVerdict
  readonly #maxToolCallsPerRun: number | undefined
  #rules: PolicyRule[]
  readonly #toolCallsByRun = new Map<string, number>()

  constructor(opts?: PolicyGatewayOptions) {
    const defaultAction = opts?.defaultAction ?? 'deny'
    if (!VERDICTS.has(defaultAction)) {
      throw new PolicyGatewayError(
        'Policy Gateway defaultAction must be one of allow, deny, require_approval.'
      )
    }
    if (
      opts?.maxToolCallsPerRun !== undefined &&
      (!Number.isSafeInteger(opts.maxToolCallsPerRun) || opts.maxToolCallsPerRun < 0)
    ) {
      throw new PolicyGatewayError(
        'Policy Gateway maxToolCallsPerRun must be a nonnegative integer.'
      )
    }
    this.#defaultAction = defaultAction
    this.#maxToolCallsPerRun = opts?.maxToolCallsPerRun
    this.#rules = opts?.rules !== undefined ? validateRules(opts.rules) : []
  }

  /**
   * Replace the rule set. Validates ids (unique, nonempty) and that every
   * regex compiles, throwing PolicyGatewayError on any problem; on failure
   * the previous rules remain in force.
   */
  setRules(rules: PolicyRule[]): void {
    this.#rules = validateRules(rules)
  }

  /** A deep copy of the current rules; mutating it cannot affect the gateway. */
  listRules(): PolicyRule[] {
    return this.#rules.map(cloneRule)
  }

  /** Tool-call slots consumed by a run so far via evaluate(). */
  toolCallsInRun(runId: string): number {
    return this.#toolCallsByRun.get(runId) ?? 0
  }

  /** Clear a run's tool-call accounting. */
  resetRun(runId: string): void {
    this.#toolCallsByRun.delete(runId)
  }

  /**
   * Evaluate one tool call. Never throws: any internal error fails closed to
   * a `deny` decision with reason `evaluator_error`.
   *
   * When runId is given, this call consumes one slot of that run's budget
   * (see the header: every evaluate() call consumes a slot, whatever the
   * verdict). If maxToolCallsPerRun is set and this call exceeds it, the
   * decision is `deny` with reason `max_tool_calls_exceeded`.
   */
  evaluate(input: ToolCallInput, runId?: string): PolicyDecision {
    const tool = safeToolName(input)
    // Consume the slot up front so even errored evaluations are accounted.
    let runCount: number | undefined
    if (runId) {
      runCount = (this.#toolCallsByRun.get(runId) ?? 0) + 1
      this.#toolCallsByRun.set(runId, runCount)
    }
    try {
      const args = normalizeArgs(input)
      if (
        this.#maxToolCallsPerRun !== undefined &&
        runCount !== undefined &&
        runCount > this.#maxToolCallsPerRun
      ) {
        return this.#decide(tool, args, {
          verdict: 'deny',
          reason: 'max_tool_calls_exceeded'
        })
      }
      for (const rule of this.#rules) {
        if (!this.#ruleGatesPass(rule, tool, args)) continue
        const blockedPattern = rule.blockedPatterns
          ? containsBlockedPattern(JSON.stringify(args), rule.blockedPatterns)
          : null
        if (blockedPattern !== null) {
          return this.#decide(tool, args, {
            verdict: 'deny',
            rule,
            reason: 'blocked_pattern',
            blockedPattern
          })
        }
        return this.#decide(tool, args, {
          verdict: rule.effect,
          rule,
          reason: 'rule_matched'
        })
      }
      return this.#decide(tool, args, {
        verdict: this.#defaultAction,
        reason: 'no_matching_rule'
      })
    } catch {
      // Fail closed. Building this decision is itself guarded (decisionBOM
      // never throws); if even that fails, fall back to a minimal literal.
      try {
        let safeArgs: Record<string, unknown> = {}
        try {
          safeArgs = normalizeArgs(input)
        } catch {
          safeArgs = {}
        }
        return this.#decide(tool, safeArgs, {
          verdict: 'deny',
          reason: 'evaluator_error'
        })
      } catch {
        return {
          verdict: 'deny',
          reason: 'evaluator_error',
          decisionId: 'policy_decision_unavailable',
          evaluatedAt: '1970-01-01T00:00:00.000Z',
          bomHash: sha256Hex('policy-gateway:evaluator_error')
        }
      }
    }
  }

  /**
   * Dry-run trace: walk the rules in order exactly as evaluate() would,
   * WITHOUT consuming a run slot and WITHOUT the per-run cap, and report
   * where the decision would come from. Stops at the deciding rule
   * (first-match semantics). Never throws: an internal error reports a
   * fail-closed 'deny' verdict with an empty trace.
   */
  trace(input: ToolCallInput): {
    tool: string
    entries: {
      ruleId: string
      ruleName?: string
      outcome: 'skipped' | 'matched' | 'blocked_pattern'
      effect?: PolicyVerdict
    }[]
    wouldVerdict: PolicyVerdict
    defaultAction: PolicyVerdict
  } {
    const tool = safeToolName(input)
    try {
      const args = normalizeArgs(input)
      const entries: {
        ruleId: string
        ruleName?: string
        outcome: 'skipped' | 'matched' | 'blocked_pattern'
        effect?: PolicyVerdict
      }[] = []
      for (const rule of this.#rules) {
        if (!this.#ruleGatesPass(rule, tool, args)) {
          entries.push({ ruleId: rule.id, ruleName: rule.name, outcome: 'skipped' })
          continue
        }
        const blockedPattern = rule.blockedPatterns
          ? containsBlockedPattern(JSON.stringify(args), rule.blockedPatterns)
          : null
        if (blockedPattern !== null) {
          entries.push({ ruleId: rule.id, ruleName: rule.name, outcome: 'blocked_pattern', effect: 'deny' })
          return { tool, entries, wouldVerdict: 'deny', defaultAction: this.#defaultAction }
        }
        entries.push({
          ruleId: rule.id,
          ruleName: rule.name,
          outcome: 'matched',
          effect: rule.effect
        })
        return { tool, entries, wouldVerdict: rule.effect, defaultAction: this.#defaultAction }
      }
      return { tool, entries, wouldVerdict: this.#defaultAction, defaultAction: this.#defaultAction }
    } catch {
      return { tool, entries: [], wouldVerdict: 'deny', defaultAction: this.#defaultAction }
    }
  }

  #ruleGatesPass(rule: PolicyRule, tool: string, args: Record<string, unknown>): boolean {
    if (
      rule.tools !== undefined &&
      !rule.tools.some((pattern) => toolNameMatches(pattern, tool))
    ) {
      return false
    }
    if (rule.argEquals !== undefined) {
      for (const [key, expected] of Object.entries(rule.argEquals)) {
        if (!Object.hasOwn(args, key) || args[key] === undefined) return false
        if (String(args[key]) !== expected) return false
      }
    }
    if (rule.argMatches !== undefined) {
      for (const [key, source] of Object.entries(rule.argMatches)) {
        if (!Object.hasOwn(args, key) || args[key] === undefined) return false
        if (!new RegExp(source).test(String(args[key]))) return false
      }
    }
    return true
  }

  #decide(
    tool: string,
    args: Record<string, unknown>,
    parts: {
      verdict: PolicyVerdict
      reason: string
      rule?: PolicyRule
      blockedPattern?: string
    }
  ): PolicyDecision {
    const decision: PolicyDecision = {
      verdict: parts.verdict,
      reason: parts.reason,
      decisionId: newId('policy_decision'),
      evaluatedAt: nowIso(),
      bomHash: decisionBOM(tool, parts.verdict, parts.rule?.id, args)
    }
    if (parts.rule !== undefined) {
      decision.ruleId = parts.rule.id
      decision.ruleName = parts.rule.name
      if (parts.verdict === 'require_approval' && parts.rule.approvers !== undefined) {
        decision.approvers = [...parts.rule.approvers]
      }
    }
    if (parts.blockedPattern !== undefined) {
      decision.blockedPattern = parts.blockedPattern
    }
    return decision
  }
}

/** Best-effort tool name for BOM hashing; a throwing getter yields ''. */
function safeToolName(input: ToolCallInput): string {
  try {
    return typeof input?.tool === 'string' ? input.tool : ''
  } catch {
    return ''
  }
}

function normalizeArgs(input: ToolCallInput): Record<string, unknown> {
  if (!isRecord(input) || typeof input.tool !== 'string' || input.tool === '') {
    throw new PolicyGatewayError('Policy Gateway evaluate requires a nonempty tool name.')
  }
  const args = input.args ?? {}
  if (!isRecord(args)) {
    throw new PolicyGatewayError('Policy Gateway evaluate args must be a record.')
  }
  return args
}
