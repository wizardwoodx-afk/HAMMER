/**
 * SelfImpulse — declarative web-application-firewall rule engine.
 *
 * Rules evaluate in three ordered stages over one agent-bound request:
 * request shape (method, URL) → header quirks → body patterns. Each rule is
 * `{id, stage, target, match, severity, action}`; a match is a literal
 * substring, a regex, or a typed predicate over the whole request context.
 *
 * Safety rails, because rules can come from policy files a person wrote:
 *
 * - regex sources are length-capped and linted for catastrophic-backtracking
 *   shapes *before* compilation;
 * - the per-evaluation rule budget is bounded; exhausting it is reported and,
 *   by default, escalates the decision to `block` so a rule flood cannot be
 *   used to skip the rest of the pipeline;
 * - body scanning is byte-capped before any regex touches it;
 * - a blocking match short-circuits the remaining stages unless configured
 *   otherwise, while the full trace is always kept for the audit log.
 *
 * Every decision carries the complete trace, the fired rules, and the
 * severity high-water mark, so "why was this blocked" is answered by data,
 * never by re-running the engine.
 */

import { SelfImpulseError } from '@shared/contracts'
import { scanForInstructions } from './contentGuard'

export type WafStage = 'request-shape' | 'header-quirks' | 'body-patterns'

/** Declared evaluation order of the stages. */
export const WAF_STAGE_ORDER: readonly WafStage[] = ['request-shape', 'header-quirks', 'body-patterns']

export type WafAction = 'allow' | 'log' | 'challenge' | 'block'

export type WafTarget = 'url' | 'method' | 'body' | 'headers' | 'all' | `header:${string}`

export type WafMatch =
  | { readonly type: 'regex'; readonly source: string; readonly flags?: string }
  | { readonly type: 'literal'; readonly value: string }
  | {
      readonly type: 'predicate'
      readonly fn: (ctx: WafContext) => boolean | { matched: boolean; evidence?: string }
    }

export interface WafRule {
  readonly id: string
  readonly stage: WafStage
  readonly target: WafTarget
  readonly match: WafMatch
  readonly severity: number
  readonly action: WafAction
  readonly description?: string
}

export interface WafRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string | Uint8Array
  readonly remoteAddress?: string
  readonly subject?: string
}

export interface WafContext {
  readonly request: WafRequest
  /** Body decoded to text and capped at maxBodyScanBytes. */
  readonly body: string
  readonly url: string
  readonly method: string
  /** Header names lowercased. */
  readonly headers: Readonly<Record<string, string>>
}

export interface WafTraceEntry {
  readonly ruleId: string
  readonly stage: WafStage
  readonly matched: boolean
  readonly action: WafAction
  readonly severity: number
  readonly evidence?: string
}

export interface WafDecision {
  /** Strongest action among fired rules (plus the budget fail-closed entry). */
  readonly action: WafAction
  readonly severity: number
  readonly firedRules: readonly WafTraceEntry[]
  /** Every rule that ran, matched or not, in evaluation order. */
  readonly trace: readonly WafTraceEntry[]
  readonly budgetUsed: number
  readonly budgetExhausted: boolean
}

export interface WafEngineOptions {
  /** Maximum rules evaluated per request (default 500). */
  readonly maxRuleExecutions?: number
  /** Body bytes decoded before scanning (default 64 KiB). */
  readonly maxBodyScanBytes?: number
  /** Escalate to block when the budget runs out (default true). */
  readonly failClosedOnBudget?: boolean
  /** Keep evaluating stages after a block (default false). */
  readonly continueAfterBlock?: boolean
  /** Maximum regex source length (default 512). */
  readonly regexMaxLength?: number
  /** Maximum rules in one rule set (default 2000). */
  readonly maxRules?: number
}

const DEFAULTS = {
  maxRuleExecutions: 500,
  maxBodyScanBytes: 64 * 1024,
  failClosedOnBudget: true,
  continueAfterBlock: false,
  regexMaxLength: 512,
  maxRules: 2000
} as const

function invalid(message: string, details?: Record<string, unknown>): SelfImpulseError {
  return new SelfImpulseError('INVALID_INPUT', message, details === undefined ? {} : { details })
}

// ---------------------------------------------------------------------------
// Regex safety lint
// ---------------------------------------------------------------------------

/**
 * Reject regex sources that are unsafe to run over attacker-controlled text.
 *
 * The lint is structural and deliberately conservative (a false positive only
 * refuses a rule; a false negative could hang the main process):
 *
 * - length cap;
 * - adjacent quantifiers (`a++`, `(x)*+`, `a{2,}{3}`) — excluding lazy
 *   suffixes (`+?`, `*?`, `{n,m}?`);
 * - a quantified group whose body already contains a quantifier (`(a+)+`),
 *   checked at every nesting depth;
 * - bounded repetition with a lower bound above 200.
 */
export function assertSafeRegexSource(source: string, maxLength: number): void {
  if (typeof source !== 'string' || source.length === 0) {
    throw invalid('regex source must be a non-empty string')
  }
  if (source.length > maxLength) {
    throw invalid(`regex source exceeds the length cap ${maxLength}`, { length: source.length })
  }

  interface GroupFrame {
    hasQuantifier: boolean
  }
  const stack: GroupFrame[] = []
  let current: GroupFrame = { hasQuantifier: false }
  let inClass = false
  let lastWasQuantifier = false
  /** Set right after `)`: did the just-closed group contain a quantifier? */
  let closedGroupHadQuantifier: boolean | null = null

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (ch === '\\') {
      i++ // escaped atom: skip the next character entirely
      lastWasQuantifier = false
      closedGroupHadQuantifier = null
      continue
    }
    if (inClass) {
      if (ch === ']') inClass = false
      continue
    }
    if (ch === '[') {
      inClass = true
      lastWasQuantifier = false
      closedGroupHadQuantifier = null
      continue
    }
    if (ch === '(') {
      stack.push(current)
      current = { hasQuantifier: false }
      lastWasQuantifier = false
      closedGroupHadQuantifier = null
      continue
    }
    if (ch === ')') {
      const closed = current
      current = stack.pop() ?? { hasQuantifier: false }
      current.hasQuantifier ||= closed.hasQuantifier
      closedGroupHadQuantifier = closed.hasQuantifier
      lastWasQuantifier = false
      continue
    }
    if (ch === '*' || ch === '+') {
      if (lastWasQuantifier) throw invalid('regex has adjacent quantifiers (backtracking blow-up shape)', { source })
      if (closedGroupHadQuantifier === true) {
        throw invalid('regex quantifies a group that already contains a quantifier (backtracking blow-up shape)', { source })
      }
      lastWasQuantifier = true
      current.hasQuantifier = true
      closedGroupHadQuantifier = null
      continue
    }
    if (ch === '{') {
      const close = source.indexOf('}', i)
      const body = close === -1 ? null : source.slice(i + 1, close)
      if (body !== null && /^\d+(?:,\d*)?$/.test(body)) {
        const lower = Number(body.split(',')[0])
        if (lower > 200) throw invalid('regex bounded repetition exceeds 200 (backtracking blow-up shape)', { source })
        if (lastWasQuantifier) throw invalid('regex has adjacent quantifiers (backtracking blow-up shape)', { source })
        if (closedGroupHadQuantifier === true) {
          throw invalid('regex quantifies a group that already contains a quantifier (backtracking blow-up shape)', { source })
        }
        lastWasQuantifier = true
        current.hasQuantifier = true
        closedGroupHadQuantifier = null
        i = close
        continue
      }
    }
    if (ch === '?') {
      // A `?` after a quantifier is a lazy modifier, not a second quantifier.
      lastWasQuantifier = false
      closedGroupHadQuantifier = null
      continue
    }
    lastWasQuantifier = false
    closedGroupHadQuantifier = null
  }
}

// ---------------------------------------------------------------------------
// Rule set
// ---------------------------------------------------------------------------

interface CompiledRule {
  readonly rule: WafRule
  readonly regex: RegExp | null
  readonly literal: string | null
}

export class WafRuleSet {
  readonly #rules: readonly WafRule[]
  readonly #compiled: readonly CompiledRule[]
  readonly #options: Required<WafEngineOptions>

  private constructor(rules: readonly WafRule[], options: Required<WafEngineOptions>) {
    this.#options = options
    const byStage = new Map<WafStage, WafRule[]>()
    for (const stage of WAF_STAGE_ORDER) byStage.set(stage, [])
    for (const rule of rules) {
      const bucket = byStage.get(rule.stage)
      if (bucket === undefined) throw invalid(`rule ${rule.id} has an unknown stage ${String(rule.stage)}`)
      bucket.push(rule)
    }
    const ordered: WafRule[] = []
    for (const stage of WAF_STAGE_ORDER) ordered.push(...byStage.get(stage)!)
    this.#rules = ordered
    this.#compiled = ordered.map((rule) => this.#compileOne(rule))
  }

  /** Validate and compile a rule set. Throws `INVALID_INPUT` on any defect. */
  static compile(rules: readonly WafRule[], options: WafEngineOptions = {}): WafRuleSet {
    const opt: Required<WafEngineOptions> = { ...DEFAULTS, ...options }
    if (!Array.isArray(rules)) throw invalid('WafRuleSet: rules must be an array')
    if (rules.length > opt.maxRules) {
      throw invalid(`WafRuleSet: rule count exceeds the cap ${opt.maxRules}`, { count: rules.length })
    }
    const seen = new Set<string>()
    for (const rule of rules) {
      if (typeof rule?.id !== 'string' || rule.id.length === 0) throw invalid('WafRuleSet: every rule needs a non-empty id')
      if (seen.has(rule.id)) throw invalid(`WafRuleSet: duplicate rule id ${rule.id}`)
      seen.add(rule.id)
      if (!Number.isFinite(rule.severity) || rule.severity < 0 || rule.severity > 100) {
        throw invalid(`WafRuleSet: rule ${rule.id} severity must be in [0,100]`, { severity: rule.severity })
      }
      if (rule.action !== 'allow' && rule.action !== 'log' && rule.action !== 'challenge' && rule.action !== 'block') {
        throw invalid(`WafRuleSet: rule ${rule.id} has an unknown action`, { action: rule.action })
      }
    }
    return new WafRuleSet(rules, opt)
  }

  get ruleCount(): number {
    return this.#rules.length
  }

  get options(): Required<WafEngineOptions> {
    return this.#options
  }

  ruleById(id: string): WafRule | undefined {
    return this.#rules.find((rule) => rule.id === id)
  }

  /** @internal evaluation order */
  compiled(): readonly CompiledRule[] {
    return this.#compiled
  }

  #compileOne(rule: WafRule): CompiledRule {
    if (rule.match.type === 'regex') {
      assertSafeRegexSource(rule.match.source, this.#options.regexMaxLength)
      let regex: RegExp
      try {
        regex = new RegExp(rule.match.source, rule.match.flags ?? 'i')
      } catch (cause) {
        throw invalid(`WafRuleSet: rule ${rule.id} regex failed to compile: ${String(cause)}`)
      }
      return { rule, regex, literal: null }
    }
    if (rule.match.type === 'literal') {
      if (typeof rule.match.value !== 'string' || rule.match.value.length === 0) {
        throw invalid(`WafRuleSet: rule ${rule.id} literal must be a non-empty string`)
      }
      if (rule.match.value.length > this.#options.maxBodyScanBytes) {
        throw invalid(`WafRuleSet: rule ${rule.id} literal exceeds the body scan cap`)
      }
      return { rule, regex: null, literal: rule.match.value }
    }
    if (rule.match.type !== 'predicate') {
      throw invalid(`WafRuleSet: rule ${rule.id} has an unknown match type`)
    }
    return { rule, regex: null, literal: null }
  }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

const ACTION_RANK: Readonly<Record<WafAction, number>> = { allow: 0, log: 1, challenge: 2, block: 3 }

export class WafEngine {
  readonly #ruleSet: WafRuleSet
  readonly #options: Required<WafEngineOptions>
  readonly #decoder = new TextDecoder('utf-8', { fatal: false })

  constructor(ruleSet: WafRuleSet) {
    this.#ruleSet = ruleSet
    this.#options = ruleSet.options
  }

  /** Run every applicable rule (within budget) and fold the matches. */
  evaluate(request: WafRequest): WafDecision {
    if (typeof request?.url !== 'string' || typeof request?.method !== 'string') {
      throw invalid('WafEngine.evaluate: request needs a string method and url')
    }
    const bodyText = this.#bodyText(request.body)
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(request.headers ?? {})) headers[name.toLowerCase()] = value
    const ctx: WafContext = { request, body: bodyText, url: request.url, method: request.method, headers }

    const trace: WafTraceEntry[] = []
    let budgetUsed = 0
    let budgetExhausted = false
    let blocked = false

    for (const compiled of this.#ruleSet.compiled()) {
      if (blocked && !this.#options.continueAfterBlock) break
      if (budgetUsed >= this.#options.maxRuleExecutions) {
        budgetExhausted = true
        break
      }
      budgetUsed++
      const entry = this.#runRule(compiled, ctx)
      trace.push(entry)
      if (entry.matched && entry.action === 'block') blocked = true
    }

    const firedRules = trace.filter((entry) => entry.matched)
    let action: WafAction = 'allow'
    let severity = 0
    for (const fired of firedRules) {
      if (ACTION_RANK[fired.action] > ACTION_RANK[action]) action = fired.action
      severity = Math.max(severity, fired.severity)
    }
    if (budgetExhausted && this.#options.failClosedOnBudget) {
      action = 'block'
      severity = Math.max(severity, 90)
      const skipped = this.#ruleSet.ruleCount - trace.length
      const budgetEntry: WafTraceEntry = {
        ruleId: 'WAF-BUDGET',
        stage: 'body-patterns',
        matched: true,
        action: 'block',
        severity: 90,
        evidence: `rule budget (${this.#options.maxRuleExecutions}) exhausted; ${skipped} rule(s) skipped`
      }
      trace.push(budgetEntry)
      firedRules.push(budgetEntry)
    }
    return { action, severity, firedRules, trace, budgetUsed, budgetExhausted }
  }

  #runRule(compiled: CompiledRule, ctx: WafContext): WafTraceEntry {
    const { rule } = compiled
    const target = this.#targetText(rule.target, ctx)
    let matched = false
    let evidence: string | undefined
    if (compiled.regex !== null) {
      const match = compiled.regex.exec(target)
      matched = match !== null
      if (match !== null) evidence = match[0].slice(0, 100)
    } else if (compiled.literal !== null) {
      matched = target.includes(compiled.literal)
      if (matched) evidence = compiled.literal.slice(0, 100)
    } else if (rule.match.type === 'predicate') {
      const outcome = rule.match.fn(ctx)
      if (typeof outcome === 'boolean') {
        matched = outcome
      } else {
        matched = outcome.matched
        if (outcome.evidence !== undefined) evidence = outcome.evidence.slice(0, 120)
      }
    }
    return {
      ruleId: rule.id,
      stage: rule.stage,
      matched,
      action: rule.action,
      severity: rule.severity,
      ...(evidence === undefined ? {} : { evidence })
    }
  }

  #targetText(target: WafTarget, ctx: WafContext): string {
    switch (target) {
      case 'url':
        return ctx.url
      case 'method':
        return ctx.method
      case 'body':
        return ctx.body
      case 'headers':
        return Object.entries(ctx.headers)
          .map(([name, value]) => `${name}: ${value}`)
          .join('\n')
      case 'all':
        return `${ctx.method}\n${ctx.url}\n${Object.entries(ctx.headers)
          .map(([name, value]) => `${name}: ${value}`)
          .join('\n')}\n${ctx.body}`
      default:
        return target.startsWith('header:') ? ctx.headers[target.slice('header:'.length).toLowerCase()] ?? '' : ''
    }
  }

  #bodyText(body: string | Uint8Array | undefined): string {
    if (body === undefined) return ''
    if (typeof body === 'string') {
      return body.length > this.#options.maxBodyScanBytes ? body.slice(0, this.#options.maxBodyScanBytes) : body
    }
    if (body instanceof Uint8Array) {
      const slice = body.length > this.#options.maxBodyScanBytes ? body.subarray(0, this.#options.maxBodyScanBytes) : body
      return this.#decoder.decode(slice)
    }
    throw invalid('WafEngine: request body must be a string or Uint8Array')
  }
}

// ---------------------------------------------------------------------------
// Baseline rules
// ---------------------------------------------------------------------------

const TRAVERSAL_RE = /(?:\.\.[\\/]|%2e%2e(?:%2f|%5c|%252f|%255c)|%252e%252e)/i
const NUL_RE = /(?:\x00|%00)/
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/
const STANDARD_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const

/**
 * Ready-made rules for the shared request surface: scanner shapes (traversal
 * encodings, NUL bytes, oversized URLs, non-standard methods), header
 * parser-confusion shapes (control characters, duplicate content-length,
 * oversized values), and a body check that reuses the content guard's
 * instruction classifier. Host policy can append its own rules after these.
 */
export function baselineWafRules(): readonly WafRule[] {
  return [
    {
      id: 'WAF-TRAVERSAL-URL',
      stage: 'request-shape',
      target: 'url',
      match: { type: 'regex', source: TRAVERSAL_RE.source },
      severity: 80,
      action: 'block',
      description: 'path traversal sequence (or its encoding) in the URL'
    },
    {
      id: 'WAF-NUL-URL',
      stage: 'request-shape',
      target: 'url',
      match: { type: 'regex', source: NUL_RE.source },
      severity: 90,
      action: 'block',
      description: 'NUL byte in the URL'
    },
    {
      id: 'WAF-URL-LENGTH',
      stage: 'request-shape',
      target: 'url',
      match: { type: 'predicate', fn: (ctx) => ctx.url.length > 2048 },
      severity: 60,
      action: 'challenge',
      description: 'oversized URL (scanner shape)'
    },
    {
      id: 'WAF-METHOD',
      stage: 'request-shape',
      target: 'method',
      match: {
        type: 'predicate',
        fn: (ctx) => !(STANDARD_METHODS as readonly string[]).includes(ctx.method.toUpperCase())
      },
      severity: 50,
      action: 'block',
      description: 'non-standard HTTP method'
    },
    {
      id: 'WAF-HEADER-CONTROL',
      stage: 'header-quirks',
      target: 'headers',
      match: { type: 'regex', source: CONTROL_CHARS_RE.source },
      severity: 70,
      action: 'block',
      description: 'control characters in header values (request-smuggling shape)'
    },
    {
      id: 'WAF-HEADER-DUP-LENGTH',
      stage: 'header-quirks',
      target: 'headers',
      match: {
        type: 'predicate',
        fn: (ctx) => {
          const values = Object.entries(ctx.headers).filter(([name]) => name === 'content-length').map(([, value]) => value)
          return values.length > 1 || (values[0]?.includes(',') ?? false)
        }
      },
      severity: 80,
      action: 'block',
      description: 'duplicate or comma-joined content-length header'
    },
    {
      id: 'WAF-HEADER-OVERSIZE',
      stage: 'header-quirks',
      target: 'headers',
      match: {
        type: 'predicate',
        fn: (ctx) => Object.values(ctx.headers).some((value) => value.length > 8192)
      },
      severity: 40,
      action: 'challenge',
      description: 'oversized header value'
    },
    {
      id: 'WAF-BODY-NUL',
      stage: 'body-patterns',
      target: 'body',
      match: { type: 'regex', source: NUL_RE.source },
      severity: 90,
      action: 'block',
      description: 'NUL byte smuggled in the body'
    },
    {
      id: 'WAF-BODY-TRAVERSAL',
      stage: 'body-patterns',
      target: 'body',
      match: { type: 'regex', source: TRAVERSAL_RE.source },
      severity: 70,
      action: 'block',
      description: 'path traversal sequence in the body'
    },
    {
      id: 'WAF-BODY-INJECTION',
      stage: 'body-patterns',
      target: 'body',
      match: {
        type: 'predicate',
        fn: (ctx) => {
          const findings = scanForInstructions(ctx.body)
          const high = findings.filter((finding) => finding.severity === 'high')
          if (high.length === 0) return false
          return { matched: true, evidence: high.map((finding) => finding.id).join(',') }
        }
      },
      severity: 90,
      action: 'block',
      description: 'instruction-shaped payload in an agent-bound body'
    }
  ]
}

/**
 * Compile the baseline rules into a ready engine. Convenience for hosts that
 * have no policy of their own yet; a host with custom rules should call
 * `WafRuleSet.compile([...baselineWafRules(), ...custom])` instead.
 */
export function createBaselineWafEngine(options: WafEngineOptions = {}): WafEngine {
  return new WafEngine(WafRuleSet.compile(baselineWafRules(), options))
}
