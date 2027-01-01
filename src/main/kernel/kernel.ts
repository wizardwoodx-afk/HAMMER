/**
 * SelfImpulse — the SovereignKernel.
 *
 * The deterministic policy kernel every tool call passes through before
 * anything executes. One `intercept` is a three-stage decision with a full
 * audit trail:
 *
 * 1. **Rings** — the structural check (`@main/kernel/rings`): a subject in
 *    ring N may only invoke surfaces whose required ring is ≤ N. A ring
 *    denial is structural: no policy, human override or budget state can
 *    loosen it.
 * 2. **Policy set** — the Cedar-like DSL (`@main/kernel/policy`): ordered
 *    rules, first match wins, deny-by-default (no match → block). Hot
 *    evaluations are served through a compiled-rule cache keyed by
 *    `(tool, rule id)`: the parser runs once per `setPolicySource`, and the
 *    per-tool candidate flag (from static `context.tool == "…"` analysis)
 *    is computed once and reused, so repeated calls skip both parsing and
 *    non-candidate rule evaluation entirely.
 * 3. **Autonomy escalation** — the SRE error-budget ladder: as the
 *    remaining error budget burns down (>60% → no change, 20–60% → allow
 *    becomes ask, <20% → allow becomes block and ask becomes block), and
 *    per-coworker human overrides (recorded as `EscalationEvent`s) tighten
 *    or loosen by one or two notches. Only policy verdicts move; ring
 *    denials never loosen.
 *
 * Every decision produces a `PolicyTrace` (persisted in a bounded ring via
 * `AtomicJsonFile`) carrying the matched rule, the verdict, and
 * `evalMicros` — the kernel's sub-millisecond claim, measured with
 * `perf_hooks.performance.now()` and aggregated into p50/p99 over a ring
 * buffer, exposed through `stats()`.
 *
 * Node builtins only.
 */

import { performance } from 'node:perf_hooks'
import { join } from 'node:path'
import { AtomicJsonFile } from '../sovereign-support'
import {
  SelfImpulseError, zEscalationEvent, zPolicyTrace, type EscalationEvent, type EscalationId, type PolicyTrace, type PolicyTraceId, type Ring } from '@shared/sovereign'
import { isId, newId } from '../sovereign-support/contracts'
import {
  checkRingAccess,
  ringNumber,
  DEFAULT_RING_POLICIES,
  type RingRequest
} from './rings'
import {
  compilePolicySet,
  evaluate,
  extractToolConstraint,
  type CompiledPolicySet,
  type PolicyEvalContext,
  type PolicyEffect,
  type ToolConstraint
} from './policy'

/** The error-budget port the escalation ladder reads. */
export interface ErrorBudgetPort {
  /** Remaining error budget in percent, 0..100. */
  remainingPercent(): number
}

/** A budget port that always reports a full budget (fresh installations). */
export function fullErrorBudget(): ErrorBudgetPort {
  return {
    remainingPercent: (): number => 100
  }
}

/** The verdicts a kernel decision can carry. */
export type KernelVerdict = PolicyEffect

/** The request shape of one kernel interception. */
export interface InterceptRequest {
  /** The surface / tool being gated (`fs.write.workspace`, `net.fetch`, …). */
  tool: string
  /** The call's arguments (path / domain are extracted for ring checks). */
  args: unknown
  /** Who is asking; `null` for the human principal. */
  coworkerId: string | null
  /** The ring the subject is pinned to. */
  ring: Ring
  /** Optional org data referenced by policies (`subject.department`). */
  department?: string | null
}

/** The decision half of the interception product. */
export interface KernelDecision {
  verdict: KernelVerdict
  /** Human-readable reason naming the rule (or ring) that decided. */
  reason: string
}

/** The full interception product: the decision plus its audit trace. */
export interface InterceptResult {
  decision: KernelDecision
  trace: PolicyTrace
}

/** Aggregated kernel statistics. */
export interface KernelStats {
  /** Total interceptions served. */
  evals: number
  /** Median evaluation time over the ring buffer (microseconds). */
  p50Micros: number
  /** 99th percentile evaluation time (microseconds). */
  p99Micros: number
  /** Compiled-rule cache hits. */
  cacheHits: number
  /** Compiled-rule cache misses. */
  cacheMisses: number
}

/** How many recent evaluation timings feed the percentiles. */
const TIMING_RING = 512

/** How many traces the persisted ring keeps. */
export const TRACE_RING_BOUND = 200

/** How many escalation events the persisted ring keeps. */
export const ESCALATION_RING_BOUND = 100

/** Budget thresholds of the escalation ladder (percent remaining). */
export const BUDGET_TIGHTEN_ASK = 60
export const BUDGET_TIGHTEN_BLOCK = 20

/** One escalation notch: allow → ask. Two: allow → block / ask → block. */
export type EscalationLevel = -2 | -1 | 0 | 1 | 2

/** The escalation ladder derived from the remaining error budget. */
export function budgetLevel(remainingPercent: number): 0 | 1 | 2 {
  // NaN must fail closed (block) — an unreadable budget is no budget.
  // (Infinity is a *full* budget, not an unreadable one.)
  if (Number.isNaN(remainingPercent)) return 2
  const clamped = Math.min(Math.max(remainingPercent, 0), 100)
  if (clamped <= BUDGET_TIGHTEN_BLOCK) return 2
  if (clamped <= BUDGET_TIGHTEN_ASK) return 1
  return 0
}

/** Tightens (level > 0) or loosens (level < 0) a policy verdict. */
export function applyEscalationLevel(verdict: KernelVerdict, level: EscalationLevel): KernelVerdict {
  if (level >= 2) return 'block'
  if (level === 1) return verdict === 'allow' ? 'ask' : verdict
  if (level === 0) return verdict
  if (level === -1) return verdict === 'block' ? 'ask' : verdict
  return verdict === 'block' || verdict === 'ask' ? 'allow' : verdict
}

/** The notch delta implied by a from → to pair. */
export function escalationDelta(from: KernelVerdict, to: KernelVerdict): EscalationLevel {
  if (from === to) return 0
  if (from === 'allow' && to === 'ask') return 1
  if (from === 'allow' && to === 'block') return 2
  if (from === 'ask' && to === 'block') return 1
  if (from === 'block' && to === 'ask') return -1
  if (from === 'ask' && to === 'allow') return -1
  return -2
}

/** One candidate flag per (tool, rule) in the compiled-rule cache. */
interface CompiledRule {
  policy: CompiledPolicySet['policies'][number]
  constraint: ToolConstraint
}

/**
 * The kernel. Construct with a store directory (for the persisted trace and
 * escalation rings), an optional policy source (the built-in conservative
 * baseline applies otherwise) and the error-budget port (a full budget
 * applies otherwise).
 */
export class SovereignKernel {
  readonly #traces: AtomicJsonFile<PolicyTrace[]>
  readonly #escalations: AtomicJsonFile<EscalationEvent[]>
  readonly #budget: ErrorBudgetPort
  readonly #now: () => Date
  #policySet: CompiledPolicySet
  #rules: CompiledRule[]
  /** The compiled-rule cache: `${tool}\u0000${rule}` → candidate. */
  readonly #candidateCache: Map<string, boolean> = new Map()
  readonly #overrides: Map<string, EscalationLevel> = new Map()
  readonly #timings: number[] = []
  #evals = 0
  #cacheHits = 0
  #cacheMisses = 0

  constructor(opts: {
    storeDir: string
    policySource?: string
    errorBudget?: ErrorBudgetPort
    now?: () => Date
  }) {
    if (typeof opts?.storeDir !== 'string' || opts.storeDir.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'kernel: storeDir must be a non-empty path')
    }
    this.#traces = new AtomicJsonFile<PolicyTrace[]>(
      join(opts.storeDir, 'kernel-traces.json'),
      (raw: unknown): PolicyTrace[] => {
        const parsed = zPolicyTrace.array().safeParse(raw)
        if (!parsed.success) {
          throw new SelfImpulseError('INVALID_INPUT', `kernel trace ring failed validation: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 400)}`)
        }
        return parsed.data
      },
      (): PolicyTrace[] => []
    )
    this.#escalations = new AtomicJsonFile<EscalationEvent[]>(
      join(opts.storeDir, 'kernel-escalations.json'),
      (raw: unknown): EscalationEvent[] => {
        const parsed = zEscalationEvent.array().safeParse(raw)
        if (!parsed.success) {
          throw new SelfImpulseError('INVALID_INPUT', `kernel escalation ring failed validation: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 400)}`)
        }
        return parsed.data
      },
      (): EscalationEvent[] => []
    )
    this.#budget = opts.errorBudget ?? fullErrorBudget()
    this.#now = opts.now ?? ((): Date => new Date())
    this.#policySet = compilePolicySet(opts.policySource ?? DEFAULT_KERNEL_POLICY_SOURCE)
    this.#rules = compileRules(this.#policySet)
  }

  /** Replaces the policy set (recompiles and clears the rule cache). */
  setPolicySource(src: string): void {
    const next = compilePolicySet(src)
    this.#policySet = next
    this.#rules = compileRules(next)
    this.#candidateCache.clear()
    // Cache-derived stats restart with the cleared cache.
    this.#cacheHits = 0
    this.#cacheMisses = 0
  }

  /** The active policy source text (for the console). */
  policySource(): string {
    return this.#policySet.source
  }

  /**
   * Intercepts one tool call: rings → policy → escalation ladder, timed,
   * traced and persisted. Never throws for policy questions — every outcome
   * is a decision (deny-closed), though malformed requests are input errors.
   */
  async intercept(req: InterceptRequest): Promise<InterceptResult> {
    const start = performance.now()
    if (typeof req?.tool !== 'string' || req.tool.length < 1 || req.tool.length > 128) {
      throw new SelfImpulseError('INVALID_INPUT', 'kernel: tool must be a string of 1..128 characters')
    }
    if (req.ring !== 'ring0' && req.ring !== 'ring1' && req.ring !== 'ring2' && req.ring !== 'ring3') {
      throw new SelfImpulseError('INVALID_INPUT', `kernel: '${String(req.ring)}' is not a ring`)
    }
    if (req.coworkerId !== null && !isId(req.coworkerId, 'cwk')) {
      throw new SelfImpulseError('INVALID_INPUT', 'kernel: coworkerId must be a cwk_ id or null')
    }
    const ringRequest: RingRequest = extractRingRequest(req.args)
    const ringResult = checkRingAccess(req.ring, req.tool, ringRequest, DEFAULT_RING_POLICIES)
    let verdict: KernelVerdict
    let matchedRule: string
    let reason: string
    if (!ringResult.allowed) {
      verdict = 'block'
      matchedRule = `ring:${req.tool}@${ringResult.requiredRing}`
      reason = ringResult.reason
    } else {
      const ctx: PolicyEvalContext = {
        context: {
          tool: req.tool,
          ring: ringNumber(req.ring),
          args: req.args === null || typeof req.args !== 'object' || Array.isArray(req.args)
            ? {}
            : (req.args as Record<string, unknown>)
        },
        subject: {
          ...(req.coworkerId === null ? {} : { coworker: req.coworkerId }),
          ...(typeof req.department === 'string' && req.department.length > 0
            ? { department: req.department }
            : {})
        },
        resource: { kind: req.tool.includes('.') ? (req.tool.split('.')[0] as string) : req.tool }
      }
      const match = this.#evaluatePolicies(req.tool, ctx)
      if (match === null) {
        verdict = 'block'
        matchedRule = 'default-deny'
        reason = `no policy matched tool '${req.tool}' — the kernel denies by default`
      } else {
        verdict = match.effect
        matchedRule = `policy:${match.rule.name}@${match.rule.line}`
        reason = `matched policy '${match.rule.name}' (line ${match.rule.line}) → ${match.effect}`
      }
    }
    // Stage 3 — the escalation ladder (policy verdicts only).
    const level = this.#effectiveLevel(req.coworkerId)
    if (level !== 0 && verdict !== 'block') {
      const tightened = applyEscalationLevel(verdict, level)
      if (tightened !== verdict) {
        matchedRule = `${matchedRule}+escalation:l${level}`
        reason = `${reason}; escalation level ${level} tightened ${verdict} → ${tightened}`
        verdict = tightened
      }
    }
    const evalMicros = Math.max(0, Math.round((performance.now() - start) * 1000))
    this.#evals++
    this.#timings.push(evalMicros)
    if (this.#timings.length > TIMING_RING) this.#timings.shift()
    const trace: PolicyTrace = {
      id: newId<PolicyTraceId>('ptr'),
      at: this.#now().toISOString(),
      surface: req.tool,
      coworkerId: req.coworkerId,
      ring: req.ring,
      verdict,
      matchedRule: matchedRule.slice(0, 256),
      evalMicros,
      args: sanitizeArgs(req.args)
    }
    await this.#persistTrace(trace)
    return { decision: { verdict, reason }, trace }
  }

  /**
   * Records a human override as an escalation event and pins the
   * coworker's override notch (applied on top of the budget ladder, never
   * loosening ring denials).
   */
  async recordHumanOverride(input: {
    coworkerId: string
    direction: 'tightened' | 'loosened'
    from: KernelVerdict
    to: KernelVerdict
    reason: string
  }): Promise<EscalationEvent> {
    if (!isId(input.coworkerId, 'cwk')) {
      throw new SelfImpulseError('INVALID_INPUT', 'kernel: coworkerId must be a cwk_ id')
    }
    if (input.direction !== 'tightened' && input.direction !== 'loosened') {
      throw new SelfImpulseError('INVALID_INPUT', 'kernel: direction must be tightened | loosened')
    }
    if (typeof input.reason !== 'string' || input.reason.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'kernel: an override needs a reason')
    }
    const delta = escalationDelta(input.from, input.to)
    if (delta > 0 && input.direction !== 'tightened') {
      throw new SelfImpulseError('INVALID_INPUT', `kernel: ${input.from} → ${input.to} is a tightening, not a loosening`)
    }
    if (delta < 0 && input.direction !== 'loosened') {
      throw new SelfImpulseError('INVALID_INPUT', `kernel: ${input.from} → ${input.to} is a loosening, not a tightening`)
    }
    if (delta === 0) {
      throw new SelfImpulseError('INVALID_INPUT', `kernel: ${input.from} → ${input.to} is a no-op`)
    }
    const level = delta as EscalationLevel
    this.#overrides.set(input.coworkerId, level)
    const remaining = clampPercent(this.#budget.remainingPercent())
    const event: EscalationEvent = {
      id: newId<EscalationId>('esc'),
      at: this.#now().toISOString(),
      coworkerId: input.coworkerId,
      direction: input.direction,
      from: input.from,
      to: input.to,
      reason: input.reason.slice(0, 256),
      budgetRemainingPercent: remaining
    }
    await this.#escalations.mutate((ring: EscalationEvent[]): EscalationEvent[] => {
      const next = [...ring, event]
      if (next.length > ESCALATION_RING_BOUND) next.splice(0, next.length - ESCALATION_RING_BOUND)
      return next
    })
    return event
  }

  /** The persisted escalation ring (oldest first). */
  async listEscalations(): Promise<EscalationEvent[]> {
    return [...(await this.#escalations.read())]
  }

  /** The persisted trace ring (oldest first). */
  async recentTraces(): Promise<PolicyTrace[]> {
    return [...(await this.#traces.read())]
  }

  /** Aggregated evaluation statistics. */
  stats(): KernelStats {
    return {
      evals: this.#evals,
      p50Micros: percentile(this.#timings, 50),
      p99Micros: percentile(this.#timings, 99),
      cacheHits: this.#cacheHits,
      cacheMisses: this.#cacheMisses
    }
  }

  // -- internals ----------------------------------------------------------

  /** The effective escalation level for a subject (budget + override). */
  #effectiveLevel(coworkerId: string | null): EscalationLevel {
    const base = budgetLevel(clampPercent(this.#budget.remainingPercent()))
    if (coworkerId === null) return base as EscalationLevel
    const override = this.#overrides.get(coworkerId) ?? 0
    return clampLevel(base + override)
  }

  /**
   * Evaluates the ordered rule list against the context, consulting the
   * `(tool, rule)` compiled cache so hot evaluations skip non-candidate
   * rules entirely.
   */
  #evaluatePolicies(tool: string, ctx: PolicyEvalContext): { effect: PolicyEffect; rule: CompiledPolicySet['policies'][number] } | null {
    for (const rule of this.#rules) {
      const cacheKey = `${tool}\u0000${rule.policy.name}`
      let candidate = this.#candidateCache.get(cacheKey)
      if (candidate === undefined) {
        this.#cacheMisses++
        candidate =
          rule.constraint.kind === 'any' ||
          (rule.constraint.kind === 'tools' && rule.constraint.tools.includes(tool))
        this.#candidateCache.set(cacheKey, candidate)
      } else {
        this.#cacheHits++
      }
      if (!candidate) continue
      if (evaluate(rule.policy.when, ctx)) {
        return { effect: rule.policy.effect, rule: rule.policy }
      }
    }
    return null
  }

  /** Persists one trace into the bounded ring. */
  async #persistTrace(trace: PolicyTrace): Promise<void> {
    await this.#traces.mutate((ring: PolicyTrace[]): PolicyTrace[] => {
      const next = [...ring, trace]
      if (next.length > TRACE_RING_BOUND) next.splice(0, next.length - TRACE_RING_BOUND)
      return next
    })
  }
}

/** Precomputes the per-rule tool constraints (the cache's raw material). */
function compileRules(set: CompiledPolicySet): CompiledRule[] {
  return set.policies.map((policy) => ({
    policy,
    constraint: extractToolConstraint(policy.when)
  }))
}

/**
 * The built-in conservative baseline every installation boots with.
 *
 * Note: the DSL's identifiers admit `[A-Za-z_][A-Za-z0-9_]*` only — policy
 * names use underscores, never hyphens, or the set would not compile.
 */
export const DEFAULT_KERNEL_POLICY_SOURCE: string = [
  'policy privileged_shell_is_blocked',
  '  when context.tool in ["shell.exec", "shell.spawn", "fs.write.system", "secret.read"]',
  '  { block }',
  '',
  'policy untrusted_browsing_asks',
  '  when context.tool in ["browser.open", "browser.navigate"]',
  '  { ask }',
  '',
  'policy untrusted_parsing_asks',
  '  when context.tool in ["mail.parse", "file.parse.untrusted", "mcp.untrusted.call"]',
  '  { ask }',
  '',
  'policy external_comms_ask',
  '  when context.tool in ["net.fetch", "mail.send", "chat.send", "calendar.write"]',
  '  { ask }',
  '',
  'policy gui_automation_asks',
  '  when context.tool in ["a11y.click", "a11y.type", "clipboard.write"]',
  '  { ask }',
  '',
  'policy workspace_writes_ask',
  '  when context.tool == "fs.write.workspace"',
  '  { ask }',
  '',
  'policy workspace_tools_allowed',
  '  when context.ring <= 1',
  '  { allow }'
].join('\n')

/** Clamps a percent into 0..100. An unreadable budget (NaN) clamps to 0 so the
 *  escalation ladder fails closed; ±Infinity keeps its obvious meaning. */
function clampPercent(p: number): number {
  if (typeof p !== 'number' || Number.isNaN(p)) return 0
  if (!Number.isFinite(p)) return p > 0 ? 100 : 0
  return Math.min(Math.max(p, 0), 100)
}

/** Clamps an escalation level into the -2..2 ladder. */
function clampLevel(level: number): EscalationLevel {
  if (level <= -2) return -2
  if (level === -1) return -1
  if (level === 0) return 0
  if (level === 1) return 1
  return 2
}

/** Nearest-rank percentile of a sample (0 when empty). */
function percentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const rank = Math.min(Math.max(Math.ceil((p / 100) * sorted.length), 1), sorted.length)
  return sorted[rank - 1] as number
}

/**
 * Extracts the ring request operands from free-form tool arguments: a
 * string `path`/`file` (plus optional `mode`) and a string `domain`/`host`.
 * Anything else is ignored — the ring check is operand-aware, not
 * argument-schema-aware.
 */
function extractRingRequest(args: unknown): RingRequest {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return {}
  const record = args as Record<string, unknown>
  const request: RingRequest = {}
  const pathCandidate = typeof record.path === 'string' ? record.path : typeof record.file === 'string' ? record.file : undefined
  if (pathCandidate !== undefined && pathCandidate.length > 0) {
    request.fsPath = pathCandidate
    if (record.mode === 'rw') request.mode = 'rw'
  }
  const domainCandidate =
    typeof record.domain === 'string' ? record.domain : typeof record.host === 'string' ? record.host : undefined
  if (domainCandidate !== undefined && domainCandidate.length > 0) {
    request.domain = domainCandidate
  }
  return request
}

/** Maximum depth / breadth of the JSON-safe argument snapshot in traces. */
const TRACE_ARG_MAX_DEPTH = 6
const TRACE_ARG_MAX_ITEMS = 50
const TRACE_ARG_MAX_STRING = 256
const TRACE_ARG_MAX_BYTES = 8192

/**
 * Produces the bounded, JSON-safe argument snapshot a trace can carry:
 * depth-capped, item-capped, string-capped, and replaced by a marker when
 * the payload as a whole exceeds the byte budget. Non-JSON values become
 * their type names so nothing about the call leaks through unvalidated.
 */
export function sanitizeArgs(args: unknown, depth = 0, budget = { bytes: 0 }): unknown {
  const snapshot = walk(args, depth, budget)
  if (budget.bytes > TRACE_ARG_MAX_BYTES) {
    return { truncated: true, reason: 'arguments exceeded the trace byte budget' }
  }
  return snapshot
}

function walk(value: unknown, depth: number, budget: { bytes: number }): unknown {
  if (value === null) {
    budget.bytes += 4
    return null
  }
  switch (typeof value) {
    case 'string': {
      const capped = value.length > TRACE_ARG_MAX_STRING ? `${value.slice(0, TRACE_ARG_MAX_STRING)}…` : value
      // The budget counts the ORIGINAL length: oversized inputs must trip
      // the guard even though the stored copy is capped.
      budget.bytes += value.length
      return capped
    }
    case 'number': {
      if (!Number.isFinite(value)) {
        budget.bytes += 3
        return 'number'
      }
      budget.bytes += 16
      return value
    }
    case 'boolean':
      budget.bytes += 5
      return value
    case 'object': {
      if (depth >= TRACE_ARG_MAX_DEPTH) {
        budget.bytes += 12
        return '[depth-limit]'
      }
      if (Array.isArray(value)) {
        const items: unknown[] = []
        for (let i = 0; i < Math.min(value.length, TRACE_ARG_MAX_ITEMS); i++) {
          items.push(walk(value[i], depth + 1, budget))
        }
        budget.bytes += 8
        return items
      }
      const out: Record<string, unknown> = {}
      const keys = Object.keys(value as Record<string, unknown>).slice(0, TRACE_ARG_MAX_ITEMS)
      for (const key of keys) {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue
        out[key] = walk((value as Record<string, unknown>)[key], depth + 1, budget)
      }
      budget.bytes += 8
      return out
    }
    default:
      return typeof value
  }
}
