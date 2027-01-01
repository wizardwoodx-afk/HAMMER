/**
 * Ordered hook dispatch for the plugin kernel.
 *
 * Two event classes exist, and the difference is the security model:
 *
 * - Observer events (`plugin:*`, `tool:after-execute`) are notifications.
 *   Every live handler runs; a throwing handler is reported and the next one
 *   still runs, because one broken observer must not take the kernel down.
 *
 * - Secured events (`policy:decide`, `tool:before-execute`) decide something.
 *   They are dispatched only through `decidePolicy()` / `decideTool()`, never
 *   through `emit()`. Verdicts fold monotonically (allow < escalate < deny),
 *   so a handler registered later can tighten a decision but never loosen
 *   one. A handler that throws counts as a denial: a policy that cannot
 *   answer must not answer "yes".
 *
 * Ordering is part of that guarantee: handlers sort by `(order, registration
 * sequence)`, and the reserved bands below `HookOrder.Default` accept only
 * plugin ids the host listed in `policyAuthorities`. A manifest claiming
 * `security.policy` in `provides` still cannot register there on its own.
 */
import { PluginKernelError, errorMessage } from './errors'
import {
  HookOrder,
  type Disposer,
  type KernelEventMap,
  type KernelLogger,
  type PolicyDecision,
  type PolicyFinding,
  type PolicyRequest,
  type PolicyVerdict,
  type ToolCall,
  type ToolDecision,
  type ToolDecisionAdjustment,
  type ToolResultView
} from './types'

/** How the bus records a handler. `pluginId` names the owner in findings and
 *  decides which order bands it may use. */
export interface HookRegistration {
  readonly order?: number
  readonly pluginId?: string
}

export interface HookBusOptions {
  readonly logger: KernelLogger
  readonly policyAuthorities: ReadonlySet<string>
}

interface HookEntry {
  readonly event: keyof KernelEventMap
  readonly pluginId: string
  readonly handler: KernelEventMap[keyof KernelEventMap]
  readonly order: number
  readonly sequence: number
  removed: boolean
}

/** Severity is monotonic: a later finding may raise it, never lower it. */
const VERDICT_SEVERITY: Record<PolicyVerdict, number> = {
  allow: 0,
  escalate: 1,
  deny: 2
}

/** Events that produce a decision and therefore bypass `emit()`. */
const SECURED_EVENTS: ReadonlySet<keyof KernelEventMap> = new Set([
  'policy:decide',
  'tool:before-execute'
])

export function foldPolicyVerdicts(findings: readonly PolicyFinding[]): PolicyDecision {
  let verdict: PolicyVerdict = 'allow'
  for (const finding of findings) {
    if (VERDICT_SEVERITY[finding.verdict] > VERDICT_SEVERITY[verdict]) verdict = finding.verdict
  }
  return { verdict, findings }
}

export class HookBus {
  private readonly hooks = new Map<keyof KernelEventMap, HookEntry[]>()
  private nextSequence = 0

  constructor(private readonly options: HookBusOptions) {}

  /**
   * Register a handler. Returns an idempotent disposer.
   *
   * Throws `PluginKernelError('hook-authority')` when a non-kernel owner tries
   * to use a reserved band without host-granted policy authority.
   */
  on<K extends keyof KernelEventMap>(
    event: K,
    handler: KernelEventMap[K],
    registration: HookRegistration = {}
  ): Disposer {
    const pluginId = registration.pluginId ?? 'kernel'
    const order = registration.order ?? HookOrder.Default
    if (order < HookOrder.Default && pluginId !== 'kernel' && !this.options.policyAuthorities.has(pluginId)) {
      throw new PluginKernelError(
        'hook-authority',
        `plugin "${pluginId}" may not register a hook in a reserved band (order ${order}); only the host can grant policy authority`,
        { plugin: pluginId, event, order }
      )
    }

    const entry: HookEntry = {
      event,
      pluginId,
      handler,
      order,
      sequence: this.nextSequence++,
      removed: false
    }
    const entries = this.hooks.get(event) ?? []
    entries.push(entry)
    entries.sort((a, b) => a.order - b.order || a.sequence - b.sequence)
    this.hooks.set(event, entries)

    return () => {
      if (entry.removed) return
      entry.removed = true
      const live = this.hooks.get(event)
      if (!live) return
      const index = live.indexOf(entry)
      if (index >= 0) live.splice(index, 1)
      if (!live.length) this.hooks.delete(event)
    }
  }

  /** Live handler count, for one event or the whole bus. */
  listenerCount(event?: keyof KernelEventMap): number {
    if (event) return this.hooks.get(event)?.length ?? 0
    let total = 0
    for (const entries of this.hooks.values()) total += entries.length
    return total
  }

  /** Drop every handler. Used when the kernel itself is disposed. */
  clear(): void {
    for (const entries of this.hooks.values()) {
      for (const entry of entries) entry.removed = true
    }
    this.hooks.clear()
  }

  /**
   * Dispatch an observer event synchronously.
   *
   * Refuses secured events so a caller cannot run a decision's handlers while
   * discarding the decision.
   */
  emit<K extends keyof KernelEventMap>(event: K, ...args: Parameters<KernelEventMap[K]>): void {
    if (SECURED_EVENTS.has(event)) {
      throw new PluginKernelError(
        'secured-event',
        `event "${String(event)}" decides something; dispatch it through decidePolicy() or decideTool()`,
        { event }
      )
    }
    for (const entry of this.snapshot(event)) {
      if (entry.removed) continue
      try {
        const handler = entry.handler as (...args: unknown[]) => unknown
        handler(...args)
      } catch (error) {
        this.reportFailure(event, entry, error)
      }
    }
  }

  /**
   * Fold `policy:decide` handlers into one decision.
   *
   * Reserved-band handlers run first. Verdicts only get stricter, so an
   * observer returning 'allow' after a policy denial changes nothing. A
   * throwing handler contributes a denial.
   */
  decidePolicy(request: PolicyRequest): PolicyDecision {
    return this.evaluatePolicy(this.frozen(request))
  }

  /**
   * The tool gate: policy decides first, then `tool:before-execute` handlers
   * may add restrictions.
   *
   * A handler never runs when policy denied the call, and its adjustment is
   * merged with `&&`/`||`, so it cannot turn a denial into an allowance or
   * clear an escalation. A handler that vetoes stops the remaining handlers;
   * a handler that throws is a denial.
   */
  decideTool(request: PolicyRequest): ToolDecision {
    const frozen = this.frozen(request)
    const policy = this.evaluatePolicy(frozen)
    let decision: ToolDecision = {
      allowed: policy.verdict !== 'deny',
      escalate: policy.verdict === 'escalate',
      reasons: policy.findings.map(
        (finding) => `${finding.pluginId}: ${finding.verdict}${finding.reason ? ` (${finding.reason})` : ''}`
      )
    }
    if (!decision.allowed) return decision

    for (const entry of this.snapshot('tool:before-execute')) {
      if (entry.removed) continue
      try {
        const handler = entry.handler as (
          request: PolicyRequest,
          decision: ToolDecision
        ) => ToolDecisionAdjustment | void
        const adjustment = handler(frozen, decision)
        if (!adjustment) continue
        decision = {
          allowed: decision.allowed && adjustment.allow !== false,
          escalate: decision.escalate || adjustment.escalate === true,
          reasons: adjustment.reason
            ? [...decision.reasons, `${entry.pluginId}: ${adjustment.reason}`]
            : decision.reasons
        }
        if (!decision.allowed) break
      } catch (error) {
        this.reportFailure('tool:before-execute', entry, error)
        decision = {
          allowed: false,
          escalate: true,
          reasons: [...decision.reasons, `${entry.pluginId}: hook failed (${errorMessage(error)})`]
        }
        break
      }
    }
    return decision
  }

  /** Notify observers of a finished tool call with a frozen result copy. */
  notifyToolResult(call: ToolCall, result: ToolResultView): void {
    this.emit('tool:after-execute', this.frozen(call), Object.freeze({ ...result }))
  }

  private evaluatePolicy(request: PolicyRequest): PolicyDecision {
    const findings: PolicyFinding[] = []
    for (const entry of this.snapshot('policy:decide')) {
      if (entry.removed) continue
      try {
        const handler = entry.handler as (request: PolicyRequest) => PolicyVerdict | void
        const verdict = handler(request)
        if (verdict === 'allow' || verdict === 'escalate' || verdict === 'deny') {
          findings.push({ pluginId: entry.pluginId, verdict })
        }
      } catch (error) {
        // Fail closed: a policy hook that cannot answer is a denial.
        findings.push({ pluginId: entry.pluginId, verdict: 'deny', reason: errorMessage(error) })
        this.reportFailure('policy:decide', entry, error)
      }
    }
    return foldPolicyVerdicts(findings)
  }

  /** Copy the handler list so a handler that registers or disposes another
   *  handler mid-dispatch cannot corrupt the iteration; removed entries are
   *  skipped as they are reached. */
  private snapshot(event: keyof KernelEventMap): HookEntry[] {
    return [...(this.hooks.get(event) ?? [])]
  }

  /** Shallow-freeze a dispatch payload so one handler cannot mutate what the
   *  next handler or the caller sees. The cast only narrows mutability. */
  private frozen<T extends { readonly args: Readonly<Record<string, unknown>> }>(value: T): T {
    return Object.freeze({ ...value, args: Object.freeze({ ...value.args }) }) as T
  }

  private reportFailure(event: keyof KernelEventMap, entry: HookEntry, error: unknown): void {
    this.options.logger.error(
      `hook "${String(event)}" from "${entry.pluginId}" failed: ${errorMessage(error)}`,
      error
    )
  }
}
