/**
 * SelfImpulse — the hybrid local/cloud model router facade.
 *
 * `HybridRouter` composes the sovereign router's three engines into the
 * single decision point the inference pipeline calls:
 *
 * 1. **Policy** (`./policy`) — the privacy gates, the complexity scorer,
 *    budget headroom, model pins and the local-only switch produce a base
 *    lane/provider/model decision with a documented reason. Pure and
 *    synchronous.
 * 2. **Prefix cache** (`./prefix`) — the decision's model is looked up in
 *    the SHA-256 multi-level prefix cache; a hit flags the decision and
 *    discounts the cached token mass from the pre-flight cost estimate.
 * 3. **Circuit breakers** (`./circuit`) — the spend breakers the request
 *    names must all be closed for the cloud lane. An open (or
 *    probe-exhausted) breaker DEGRADES the decision to the local lane
 *    with an explicit reason rather than refusing the turn — the local
 *    lane spends no money, so the sovereign OS keeps working; the hard
 *    refusal remains available at dispatch time via
 *    `SpendBreakers.assertAllowed`.
 *
 * Pipeline order note: the spec's sketch reads "policy → prefix →
 * breakers", but prefix keys are per-model, so the facade runs the breaker
 * veto between policy and prefix — the prefix lookup must happen on the
 * model that actually serves the request. Every step still happens
 * exactly once per decision.
 *
 * Cost estimate on a cache hit (documented assumption, shared with the
 * prefix cache): cached tokens bill at 10% of list
 * (`PREFIX_CACHE_HIT_COST_FRACTION`), so
 *
 * ```text
 * estCost = (freshTokens × inRate + cachedTokens × 0.1 × inRate
 *            + outputTokens × outRate) / 1e6   rounded to whole micros
 * ```
 *
 * with `outputTokens = min(assumedOutputTokens, modelCeiling)`. On a miss
 * the formula degenerates to the policy's unadjusted estimate.
 *
 * `onInferenceComplete` closes the loop: real receipts feed the prefix
 * cache's blended per-token rates and the spend breakers (which may trip),
 * and `status()` renders the whole router for the renderer console.
 */

import { join as joinPath } from 'node:path'
import { SelfImpulseError, type BreakerState, type PrefixCacheStats, type RouteDecision } from '@shared/sovereign'
import type { AtomicJsonFile } from '../sovereign-support'
import {
  DEFAULT_BREAKER_CAPS,
  SpendBreakers,
  createBreakersFile,
  type BreakerBook,
  type BreakerCaps,
  type BreakerScope
} from './circuit'
import {
  DEFAULT_ROUTER_POLICY,
  computeBudgetHeadroom,
  decide as policyDecide,
  estimateCostMicros,
  estimateTokens,
  validatePolicy,
  type PolicyDecisionContext,
  type PrivacyClass,
  type RouterModelOffering,
  type RouterPolicy
} from './policy'
import {
  PREFIX_CACHE_HIT_COST_FRACTION,
  PrefixCache,
  tokenizePrompt,
  type PrefixCacheOptions
} from './prefix'

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/**
 * The injected model catalog port: available models with prices per
 * provider, both lanes. The composition root wires this to the real
 * providers module; the router never imports provider code itself, so the
 * policy layer stays testable against any catalog.
 */
export interface ModelCatalogPort {
  /** Every routable offering right now (a synchronous snapshot). */
  listOfferings(): readonly RouterModelOffering[]
}

/**
 * Adapt a static array of offerings into a {@link ModelCatalogPort} —
 * the wiring helper for composition roots whose catalog is a frozen list
 * (the curated `MODEL_CATALOG` of the providers module is exactly that).
 */
export function staticCatalog(
  offerings: readonly RouterModelOffering[]
): ModelCatalogPort {
  if (!Array.isArray(offerings)) {
    throw new SelfImpulseError('INVALID_INPUT', 'offerings must be an array')
  }
  const frozen = Object.freeze([...offerings])
  return {
    listOfferings(): readonly RouterModelOffering[] {
      return frozen
    }
  }
}

// ---------------------------------------------------------------------------
// Request / completion records
// ---------------------------------------------------------------------------

/** Everything one routing decision needs. */
export interface RouteRequest {
  /** The prompt being routed (never the full transcript — the new turn). */
  prompt: string
  /** Privacy class of the payload. */
  privacy: PrivacyClass
  /** Injected usage: committed spend vs cap, for the headroom gate. */
  budget: { spentMicros: number; capMicros: number }
  /** Breaker scopes the send bills to; all must be closed for the cloud lane. */
  scopes?: ReadonlyArray<{ scope: BreakerScope; ref: string }>
  /** Tool names the turn requires (a complexity signal). */
  toolsRequired?: readonly string[]
}

/** One completed inference receipt, fed back by the engine. */
export interface InferenceCompleteRecord {
  /** The prompt that ran (seeds the prefix cache for later turns). */
  prompt: string
  provider: string
  model: string
  /** Total cost in micros from the receipt. */
  costMicros: number
  /** Breaker scopes the spend books onto. */
  scopes: ReadonlyArray<{ scope: BreakerScope; ref: string }>
}

/** The router status view for the renderer console. */
export interface RouterStatus {
  /** The effective policy document. */
  policy: RouterPolicy
  /** All persisted spend breakers, window-rolled to now. */
  breakers: BreakerState[]
  /** Prefix cache statistics. */
  prefixStats: PrefixCacheStats
  /** True when the router runs in local-only mode (cloud disabled by policy). */
  localLane: boolean
}

// ---------------------------------------------------------------------------
// HybridRouter
// ---------------------------------------------------------------------------

/** Construction options for {@link HybridRouter}. */
export interface HybridRouterOptions {
  catalog: ModelCatalogPort
  policy: RouterPolicy
  breakers: SpendBreakers
  prefix: PrefixCache
  /** Injectable clock (epoch ms); defaults to `Date.now`. */
  clock?: () => number
}

/**
 * The hybrid local/cloud router facade. One `decide` call runs the full
 * pipeline (policy → breaker veto → prefix lookup → cost adjustment) and
 * returns a wire-shaped `RouteDecision`; `onInferenceComplete` feeds real
 * receipts back into the breakers and the prefix cache.
 */
export class HybridRouter {
  readonly #catalog: ModelCatalogPort
  #policy: RouterPolicy
  readonly #breakers: SpendBreakers
  readonly #prefix: PrefixCache
  readonly #clock: () => number

  constructor(opts: HybridRouterOptions) {
    if (typeof opts !== 'object' || opts === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'HybridRouter requires options')
    }
    if (typeof opts.catalog?.listOfferings !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'HybridRouter requires a ModelCatalog port')
    }
    if (!(opts.breakers instanceof SpendBreakers)) {
      throw new SelfImpulseError('INVALID_INPUT', 'HybridRouter requires SpendBreakers')
    }
    if (!(opts.prefix instanceof PrefixCache)) {
      throw new SelfImpulseError('INVALID_INPUT', 'HybridRouter requires a PrefixCache')
    }
    this.#catalog = opts.catalog
    this.#policy = validatePolicy(opts.policy)
    this.#breakers = opts.breakers
    this.#prefix = opts.prefix
    if (opts.clock !== undefined && typeof opts.clock !== 'function') {
      throw new SelfImpulseError('INVALID_INPUT', 'clock must be a function')
    }
    this.#clock = opts.clock ?? Date.now
  }

  /** The effective policy document (a deep copy — callers cannot alias it). */
  policy(): RouterPolicy {
    return clonePolicy(this.#policy)
  }

  /**
   * Replace the effective policy (validated first; an invalid document
   * leaves the current policy untouched). The composition root drives
   * runtime policy changes through this — the router instance survives.
   */
  setPolicy(policy: RouterPolicy): void {
    this.#policy = validatePolicy(policy)
  }

  /**
   * Route one request through the full pipeline.
   *
   * 1. Headroom from the injected usage (`computeBudgetHeadroom`).
   * 2. The policy decision (privacy → budget → complexity precedence,
   *    pins, local-only mode — see `./policy`).
   * 3. The breaker veto: if any named scope's breaker would refuse the
   *    next send, the cloud lane degrades to the local lane (and if no
   *    local offering exists, `PROVIDER_UNAVAILABLE` carries the breaker
   *    context). Breakers cannot force a lane for data the policy already
   *    gated local — they only veto spend.
   * 4. The prefix lookup on the surviving model; on a hit the cached token
   *    mass is discounted to 10% of list in the final estimate.
   *
   * The returned `at` is stamped from the injected clock; the reason string
   * always names the winning rule.
   */
  async decide(req: RouteRequest): Promise<RouteDecision> {
    this.#assertRequest(req)
    const offerings = this.#readCatalog()
    const headroom = computeBudgetHeadroom(req.budget.spentMicros, req.budget.capMicros)
    const ctx: PolicyDecisionContext = {
      privacy: req.privacy,
      availableModels: offerings,
      budgetHeadroomMicros: headroom,
      policy: this.#policy,
      toolsRequired: req.toolsRequired
    }
    let decision = policyDecide(req.prompt, ctx)

    // Breaker veto — only ever against the cloud lane (local spends 0).
    if (decision.lane === 'cloud') {
      const refusal = await this.#firstRefusingScope(req.scopes ?? [])
      if (refusal !== null) {
        decision = await this.#degradeToLocal(
          req,
          offerings,
          refusal,
          decision
        )
      }
    }

    // Prefix lookup on the final model; adjust the estimate on a hit.
    const hit = this.#prefix.lookup(decision.model, req.prompt)
    const estInputTokens = estimateTokens(req.prompt, this.#policy.cost)
    const offering = this.#offeringFor(offerings, decision.provider, decision.model)
    const outputTokens = Math.min(
      this.#policy.cost.assumedOutputTokens,
      Math.max(0, offering.maxOutputTokens)
    )
    const estCost =
      hit === null
        ? estimateCostMicros(offering, estInputTokens, outputTokens)
        : cachedAdjustedCostMicros(offering, estInputTokens, hit.tokensSaved, outputTokens)

    const final: RouteDecision = {
      ...decision,
      at: new Date(this.#clock()).toISOString(),
      prefixCacheHit: hit !== null,
      estCostMicros: estCost
    }
    return final
  }

  /**
   * Feed one completed inference receipt back into the router:
   *
   * - the prefix cache seeds from the prompt's normalized tokens and the
   *   receipt's real cost (its blended per-token rate prices future hits);
   * - every named breaker books the spend (zero-cost local receipts book
   *   nothing — there is no spend to police, and the write would only
   *   churn persistence).
   */
  async onInferenceComplete(rec: InferenceCompleteRecord): Promise<void> {
    if (typeof rec !== 'object' || rec === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'completion record must be an object')
    }
    if (typeof rec.prompt !== 'string' || rec.prompt.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'completion prompt must be a non-empty string')
    }
    for (const [name, value] of [
      ['provider', rec.provider],
      ['model', rec.model]
    ] as const) {
      if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
        throw new SelfImpulseError('INVALID_INPUT', `completion ${name} must be 1..128 chars`)
      }
    }
    if (!Number.isInteger(rec.costMicros) || rec.costMicros < 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'completion costMicros must be a non-negative integer')
    }
    if (!Array.isArray(rec.scopes)) {
      throw new SelfImpulseError('INVALID_INPUT', 'completion scopes must be an array')
    }
    for (const scope of rec.scopes) {
      if (
        typeof scope !== 'object' ||
        scope === null ||
        (scope.scope !== 'workflow' && scope.scope !== 'agent' && scope.scope !== 'daily') ||
        typeof scope.ref !== 'string' ||
        scope.ref.length === 0 ||
        scope.ref.length > 160
      ) {
        throw new SelfImpulseError('INVALID_INPUT', 'completion scopes contain an invalid entry')
      }
    }

    this.#prefix.record(rec.model, tokenizePrompt(rec.prompt), rec.costMicros)
    if (rec.costMicros > 0) {
      for (const scope of rec.scopes) {
        await this.#breakers.record(scope.scope, scope.ref, rec.costMicros)
      }
    }
  }

  /**
   * The full status view: the effective policy, every persisted breaker,
   * the prefix cache statistics, and whether the router currently runs
   * in local-only mode (`policy.cloudEnabled === false`).
   */
  async status(): Promise<RouterStatus> {
    return {
      policy: clonePolicy(this.#policy),
      breakers: await this.#breakers.list(),
      prefixStats: this.#prefix.stats(),
      localLane: !this.#policy.cloudEnabled
    }
  }

  /** The spend breakers this facade routes through (for dispatch-time gating). */
  spendBreakers(): SpendBreakers {
    return this.#breakers
  }

  /** The prefix cache this facade routes through (for cache administration). */
  prefixCache(): PrefixCache {
    return this.#prefix
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** Validate the routing request shape. */
  #assertRequest(req: RouteRequest): void {
    if (typeof req !== 'object' || req === null) {
      throw new SelfImpulseError('INVALID_INPUT', 'route request must be an object')
    }
    if (typeof req.prompt !== 'string' || req.prompt.length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'route request prompt must be a non-empty string')
    }
    if (
      req.privacy !== 'public' &&
      req.privacy !== 'internal' &&
      req.privacy !== 'confidential' &&
      req.privacy !== 'restricted'
    ) {
      throw new SelfImpulseError('INVALID_INPUT', `unknown privacy class '${String(req.privacy)}'`)
    }
    if (
      typeof req.budget !== 'object' ||
      req.budget === null ||
      !Number.isInteger(req.budget.spentMicros) ||
      req.budget.spentMicros < 0 ||
      !Number.isInteger(req.budget.capMicros) ||
      req.budget.capMicros < 0
    ) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'route request budget needs non-negative integer spentMicros and capMicros'
      )
    }
    const scopes = req.scopes ?? []
    if (!Array.isArray(scopes)) {
      throw new SelfImpulseError('INVALID_INPUT', 'route request scopes must be an array')
    }
    for (const scope of scopes) {
      if (
        typeof scope !== 'object' ||
        scope === null ||
        (scope.scope !== 'workflow' && scope.scope !== 'agent' && scope.scope !== 'daily') ||
        typeof scope.ref !== 'string' ||
        scope.ref.length === 0 ||
        scope.ref.length > 160
      ) {
        throw new SelfImpulseError('INVALID_INPUT', 'route request scopes contain an invalid entry')
      }
    }
    if (req.toolsRequired !== undefined && !Array.isArray(req.toolsRequired)) {
      throw new SelfImpulseError('INVALID_INPUT', 'toolsRequired must be an array of tool names')
    }
  }

  /** Read and structurally validate the catalog snapshot. */
  #readCatalog(): readonly RouterModelOffering[] {
    const offerings = this.#catalog.listOfferings()
    if (!Array.isArray(offerings) || offerings.length === 0) {
      throw new SelfImpulseError(
        'PROVIDER_UNAVAILABLE',
        'the injected model catalog has no offerings'
      )
    }
    for (const offering of offerings) {
      if (typeof offering !== 'object' || offering === null) {
        throw new SelfImpulseError('INVALID_INPUT', 'catalog offering must be an object')
      }
    }
    return offerings
  }

  /** The first named scope whose breaker would refuse the next send. */
  async #firstRefusingScope(
    scopes: ReadonlyArray<{ scope: BreakerScope; ref: string }>
  ): Promise<{ scope: BreakerScope; ref: string } | null> {
    for (const entry of scopes) {
      if (await this.#breakers.willRefuse(entry.scope, entry.ref)) return entry
    }
    return null
  }

  /**
   * Degrade a cloud decision to the local lane. Re-runs the policy against
   * the local-only offerings (privacy pins and complexity still apply),
   * then stamps the reason with the refusing breaker. When no local
   * offering exists the call throws `PROVIDER_UNAVAILABLE` with the
   * breaker context — the router cannot route spend a breaker refuses and
   * has nothing free to fall back to.
   */
  async #degradeToLocal(
    req: RouteRequest,
    offerings: readonly RouterModelOffering[],
    refusing: { scope: BreakerScope; ref: string },
    cloudDecision: RouteDecision
  ): Promise<RouteDecision> {
    const localOnly = offerings.filter((o) => o.lane === 'local')
    if (localOnly.length === 0) {
      throw new SelfImpulseError(
        'PROVIDER_UNAVAILABLE',
        `cloud lane refused by the spend breaker on ${refusing.scope}:${refusing.ref} and no local offering exists`,
        {
          details: {
            breakerScope: refusing.scope,
            breakerRef: refusing.ref,
            cloudModel: cloudDecision.model,
            cloudProvider: cloudDecision.provider
          }
        }
      )
    }
    const degraded = policyDecide(req.prompt, {
      privacy: req.privacy,
      availableModels: localOnly,
      budgetHeadroomMicros: computeBudgetHeadroom(
        req.budget.spentMicros,
        req.budget.capMicros
      ),
      policy: { ...this.#policy, cloudEnabled: false },
      toolsRequired: req.toolsRequired
    })
    return {
      ...degraded,
      reason: `cloud refused by spend breaker (${refusing.scope}:${refusing.ref}) — local lane`
    }
  }

  /** Find the offering matching the decision's provider+model. */
  #offeringFor(
    offerings: readonly RouterModelOffering[],
    provider: string,
    model: string
  ): RouterModelOffering {
    const found = offerings.find((o) => o.provider === provider && o.model === model)
    if (found === undefined) {
      throw new SelfImpulseError(
        'INTERNAL',
        `decided model ${provider}/${model} is not in the catalog snapshot`
      )
    }
    return found
  }
}

/**
 * The cache-adjusted pre-flight estimate: fresh tokens at list, cached
 * tokens at `PREFIX_CACHE_HIT_COST_FRACTION` of list, output at list —
 * micros per million tokens, rounded to whole micros.
 */
export function cachedAdjustedCostMicros(
  offering: RouterModelOffering,
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number
): number {
  if (!Number.isInteger(cachedTokens) || cachedTokens < 0 || cachedTokens > inputTokens) {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'cachedTokens must be an integer between 0 and inputTokens'
    )
  }
  const effectiveOutput = Math.min(outputTokens, Math.max(0, offering.maxOutputTokens))
  const freshTokens = inputTokens - cachedTokens
  const inputMicros =
    ((freshTokens + cachedTokens * PREFIX_CACHE_HIT_COST_FRACTION) *
      offering.inputCostMicrosPerMTok) /
    1_000_000
  const outputMicros = (effectiveOutput * offering.outputCostMicrosPerMTok) / 1_000_000
  return Math.round(inputMicros + outputMicros)
}

/** Deep-copy a policy document (JSON-safe data, so a JSON round-trip is exact). */
function clonePolicy(policy: RouterPolicy): RouterPolicy {
  return JSON.parse(JSON.stringify(policy)) as RouterPolicy
}

// ---------------------------------------------------------------------------
// Service assembly
// ---------------------------------------------------------------------------

/** Options for {@link createRouterServices}. */
export interface RouterServicesOptions {
  /** The injected model catalog (the caller wires the real providers module). */
  catalog: ModelCatalogPort
  /** Routing policy; defaults to the production `DEFAULT_ROUTER_POLICY`. */
  policy?: RouterPolicy
  /** Spend breaker caps; defaults to `DEFAULT_BREAKER_CAPS`. */
  caps?: Readonly<BreakerCaps>
  /** Prefix cache tuning; defaults to 256 entries / 30-minute TTL. */
  prefix?: PrefixCacheOptions
  /** Injectable clock (epoch ms); defaults to `Date.now`. */
  clock?: () => number
}

/** Everything `createRouterServices` wires together. */
export interface RouterServices {
  router: HybridRouter
  policy: RouterPolicy
  breakers: SpendBreakers
  prefix: PrefixCache
  breakersFile: AtomicJsonFile<BreakerBook>
}

/**
 * Assemble the sovereign router services under `storeDir`:
 * the persisted breaker book (`<storeDir>/router-breakers.json`), the
 * spend breakers over it, the in-memory prefix cache, and the
 * `HybridRouter` facade tying them to the injected catalog. The store
 * directory is created on first write by the storage layer.
 */
export function createRouterServices(
  storeDir: string,
  options: RouterServicesOptions
): RouterServices {
  if (typeof storeDir !== 'string' || storeDir.length === 0 || storeDir.includes('\0')) {
    throw new SelfImpulseError('INVALID_INPUT', 'storeDir must be a non-empty path')
  }
  if (typeof options !== 'object' || options === null || typeof options.catalog?.listOfferings !== 'function') {
    throw new SelfImpulseError(
      'INVALID_INPUT',
      'createRouterServices requires a ModelCatalog port in options'
    )
  }
  const policy = options.policy ?? DEFAULT_ROUTER_POLICY
  validatePolicy(policy)
  const breakersFile = createBreakersFile(joinPath(storeDir, 'router-breakers.json'))
  const breakers = new SpendBreakers({
    state: breakersFile,
    caps: options.caps ?? { ...DEFAULT_BREAKER_CAPS },
    clock: options.clock
  })
  const prefix = new PrefixCache({ ...options.prefix, clock: options.clock })
  const router = new HybridRouter({
    catalog: options.catalog,
    policy,
    breakers,
    prefix,
    clock: options.clock
  })
  return { router, policy, breakers, prefix, breakersFile }
}
