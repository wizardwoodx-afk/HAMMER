/**
 * Economics module barrel — the Context Economics Governor (Spec §5.5 U5).
 *
 * Public surface (explicit named exports only, CONVENTIONS §8):
 * - Factory: {@link createEconomics} → {@link Economics} facade.
 * - Governor: {@link EconomicsGovernor} (tick, scoreRun, bands, ladder),
 *   band thresholds, {@link buildBudgetExceededMessage}.
 * - Cache/cost accounting: {@link summarize}, {@link mergeSummaries},
 *   {@link checkSLO}, {@link checkRunSLO}, {@link costPerCheck},
 *   {@link costSeries}, {@link cacheTrend}.
 * - Degradation ladder: {@link degradedRouting}, {@link buildDegradationStep},
 *   {@link degradedTasksForLevel}, {@link describeDegradationLevel},
 *   {@link DEGRADED_TASKS_L1}, {@link DEGRADED_TASKS_L2}.
 * - No-op defaults (loud): {@link NOOP_ECONOMICS_ACTIONS},
 *   {@link NOOP_PLANNING_DEPTH}.
 * - All contract types from `./types`.
 */

export { createEconomics, NOOP_ECONOMICS_ACTIONS, NOOP_PLANNING_DEPTH } from "./createEconomics";

export { EconomicsGovernor, projectBudget, explainTick } from "./governor";
export {
  BAND_NOTE_RATIO,
  BAND_L1_RATIO,
  BAND_L2_RATIO,
  BAND_EXCEEDED_RATIO,
  CACHE_RATIO_EMIT_DELTA,
  MIN_CALLS_FOR_CACHE_SLO,
} from "./governor";

export {
  summarize,
  mergeSummaries,
  checkSLO,
  checkRunSLO,
  costPerCheck,
  costSeries,
  cacheTrend,
  spendByTask,
  CACHE_SLO_TARGET,
  MAX_SERIES_BUCKETS,
} from "./cacheAccounting";

export {
  degradedRouting,
  degradedTasksForLevel,
  buildDegradationStep,
  buildBudgetExceededMessage,
  describeDegradationLevel,
  DEGRADED_TASKS_L1,
  DEGRADED_TASKS_L2,
  DEGRADED_TASKS_BY_LEVEL,
} from "./degradation";
export type { DegradedRoutingRule, DegradationContext } from "./degradation";

export type {
  BudgetExceededPayload,
  DegradedPayload,
  CacheRatioPayload,
  EconomicsEvents,
  EconomicsActions,
  PlanningDepthPort,
  DegradationLevel,
  DegradationStep,
  BudgetBand,
  TaskCacheStats,
  CacheSummary,
  SloCheck,
  CostPerCheckResult,
  CostBucket,
  TaskSpend,
  CacheTrend,
  GovernorAction,
  BudgetProjection,
  GovernorTickResult,
  EconomicsScore,
  EconomicsDeps,
  Economics,
  EconomicsGovernorLike,
} from "./types";
