/**
 * SelfImpulse — the sovereign router module public API.
 *
 * The hybrid local/cloud model router with SHA-256 multi-level prefix
 * caching and runaway-spend circuit breakers. Public surface:
 *
 * - `HybridRouter` — the decision facade: policy (privacy gates,
 *   complexity scorer, budget headroom, pins, local-only mode) →
 *   spend-breaker veto → prefix-cache-adjusted estimate, one
 *   wire-shaped `RouteDecision` out. `onInferenceComplete` feeds real
 *   receipts back into the breakers and the cache.
 * - `createRouterServices(storeDir, options)` — the composition factory:
 *   persisted breaker book, breakers, prefix cache and facade, wired to
 *   the injected model catalog port.
 * - `ModelCatalogPort` / `staticCatalog` — the catalog seam (the caller
 *   wires the real providers module here).
 * - Policy engine (`./policy`) — `decide`, `scoreComplexity`,
 *   `computeBudgetHeadroom`, `privacyAllowsCloud`, `RouterPolicy`,
 *   `DEFAULT_ROUTER_POLICY` and the tunable weight/band constants.
 * - Prefix cache (`./prefix`) — `PrefixCache`, `tokenizePrompt`,
 *   `hashPrefix`, `prefixCacheKey`, `PREFIX_CACHE_HIT_COST_FRACTION` and
 *   the LRU/TTL defaults.
 * - Circuit breakers (`./circuit`) — `SpendBreakers` (record /
 *   assertAllowed / reset / completeWorkflow / setCap / state / list),
 *   `BreakerRecord`, `BreakerBook`, `createBreakersFile` and the UTC
 *   window helpers.
 *
 * Module dependency contract (enforced by the architecture): the router
 * imports only `@shared/contracts` and `@main/storage`. It never imports
 * provider code — the catalog arrives through `ModelCatalogPort`, which
 * is why the policy layer stays fully testable against any catalog.
 *
 * Deviation note (recorded here so it ships with the module): the
 * original task sketch named a `BREAKER_OPEN` error code, but the shared
 * error taxonomy in `@shared/contracts/errors.ts` is a closed set that
 * does not include it, and that file is outside this module's ownership.
 * Spend-breaker refusals therefore carry `BUDGET_EXCEEDED` — the
 * user-actionable spend-family code — with the breaker's scope, ref,
 * cap and committed spend in `details`, and `breakerScope`/`breakerRef`
 * keys for machine reading. Everything else follows the sketch.
 */

export {
  HybridRouter,
  staticCatalog,
  cachedAdjustedCostMicros,
  createRouterServices
} from './router'
export type {
  ModelCatalogPort,
  RouteRequest,
  InferenceCompleteRecord,
  RouterStatus,
  RouterServices,
  RouterServicesOptions
} from './router'

export {
  DEFAULT_ROUTER_POLICY,
  DEFAULT_COMPLEXITY_WEIGHTS,
  DEFAULT_LENGTH_BANDS,
  DEFAULT_COST_ASSUMPTIONS,
  REASONING_VERBS,
  REASONING_VERB_SATURATION,
  QUESTION_SATURATION,
  TOOL_SATURATION,
  computeBudgetHeadroom,
  decide,
  estimateCostMicros,
  estimateTokens,
  privacyAllowsCloud,
  scoreComplexity,
  complexitySignals,
  validatePolicy
} from './policy'
export type {
  ComplexityBreakdown,
  ComplexityFactors,
  ComplexitySignals,
  ComplexityWeights,
  CostAssumptions,
  LengthBand,
  ModelPin,
  ModelLane,
  PolicyDecisionContext,
  PrivacyClass,
  RouterModelOffering,
  RouterPolicy
} from './policy'

export {
  DEFAULT_PREFIX_MAX_ENTRIES,
  DEFAULT_PREFIX_TTL_MS,
  PREFIX_CACHE_HIT_COST_FRACTION,
  PREFIX_LEVELS,
  PrefixCache,
  hashPrefix,
  levelLabel,
  levelTokenCount,
  prefixCacheKey,
  tokenizePrompt
} from './prefix'
export type {
  PrefixCacheEntry,
  PrefixCacheOptions,
  PrefixLookupResult
} from './prefix'

export {
  DAY_MS,
  DEFAULT_BREAKER_CAPS,
  MANUAL_RESET_SENTINEL,
  SpendBreakers,
  breakerKey,
  createBreakersFile,
  emptyBreakerBook,
  nextUtcMidnight,
  rollIfExpired,
  startOfUtcDay,
  toBreakerState,
  validateBreakerBook,
  zBreakerBook,
  zBreakerRecord
} from './circuit'
export type {
  BreakerBook,
  BreakerCaps,
  BreakerRecord,
  BreakerScope,
  BreakerStatus,
  SpendBreakersOptions
} from './circuit'
