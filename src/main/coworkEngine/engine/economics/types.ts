/**
 * Context Economics Governor contracts (Spec §5.5 U5 + §4.1 C1 budgeting).
 *
 * Context engineering is a discipline: ~100:1
 * input-to-output token ratio and a ~10x price gap between cached and
 * uncached input tokens. This module makes those numbers first-class,
 * ENFORCED metrics:
 *
 * - budget bands per run (note at 50%, degrade at 75% and 90%, exceed at
 *   100% — each band fires exactly once per run);
 * - a graceful degradation ladder (L1: cheap tasks to small models; L2:
 *   fast planning only; L3: pause + notify — NEVER a silent death);
 * - cache-hit-rate accounting with an SLO (≥ 0.8 on eval-class runs);
 * - the run economics score: (cache hit rate, USD per completed check).
 *
 * Everything is driven through injected ports: the gateway (routing table +
 * budget caps), the budget store (token/cost ledger), the planning-depth
 * port and the actions port (pause/notify — implemented by the runtime).
 */

import type { HostTime } from "../host/types";
import type { BudgetStore } from "../storage/ports";
import type { BudgetEntryRecord, IGateway, ModelTask, RoutingRule } from "../shared/gateway";
import type { PlanningDepth } from "../shared/plan";
import type { DegradedRoutingRule } from "./degradation";

// ---------------------------------------------------------------------------
// Event emission callbacks (payload shapes EXACTLY as the event catalog)
// ---------------------------------------------------------------------------

/** Payload of `economics.budget_exceeded`. */
export interface BudgetExceededPayload {
  spentUsd: number;
  maxCostUsd: number;
  spentTokens: number;
  maxTokens: number;
}

/** Payload of `economics.degraded` (`from`/`to` optional per the catalog). */
export interface DegradedPayload {
  action: string;
  from?: string;
  to?: string;
  reason: string;
}

/** Payload of `economics.cache_ratio`. */
export interface CacheRatioPayload {
  cached: number;
  total: number;
  ratio: number;
}

/**
 * Callbacks the runtime wires to the run's event ledger. Payloads match the
 * catalog schemas exactly, so `EventLedger.append` never rejects them.
 */
export interface EconomicsEvents {
  /** Called once per run when the 100% band trips. */
  onBudgetExceeded?(payload: BudgetExceededPayload): void;
  /** Called for every degradation ladder step (L1, L2, L3). */
  onDegraded?(payload: DegradedPayload): void;
  /** Called when the cache ratio moves ≥ 0.05 since the last emission. */
  onCacheRatio?(payload: CacheRatioPayload): void;
}

// ---------------------------------------------------------------------------
// Runtime action ports
// ---------------------------------------------------------------------------

/**
 * World-side actions the governor needs at the 100% band. Implemented by
 * the runtime orchestrator: pausing is a run-state transition plus scheduler
 * drain; notifying is the user-facing channel (UI toast / notification).
 * Spec §4.1: a run that hits its cap pauses WITH a user-facing explanation —
 * never silently.
 */
export interface EconomicsActions {
  /** Pause the run (idempotent; the reason lands in `run.paused`). */
  pauseRun(runId: string, reason: string): void;
  /** Surface an actionable message to the user for this run. */
  notifyUser(runId: string, message: string): void;
}

/**
 * Planning-depth port: L2 degradation forces "fast" planning (one-call plans
 * only — no draft/critique/revise passes) for the rest of the run. The
 * runtime wires this to the planner's depth selector.
 */
export interface PlanningDepthPort {
  setPlanningDepth(depth: PlanningDepth): void;
}

// ---------------------------------------------------------------------------
// Degradation ladder
// ---------------------------------------------------------------------------

/** Ladder levels: 0 = none, 1 = 75% band, 2 = 90% band, 3 = 100% band. */
export type DegradationLevel = 0 | 1 | 2 | 3;

/**
 * One rung of the degradation ladder. The governor builds these (via
 * `buildDegradationStep` in `degradation.ts`) and applies them with an
 * exhaustive switch — the union IS the ladder.
 */
export type DegradationStep =
  | {
      level: 1;
      kind: "route_small_only";
      /** Tasks forced to the small model class at this rung. */
      tasks: readonly ModelTask[];
      reason: string;
    }
  | {
      level: 2;
      kind: "planning_fast_depth";
      reason: string;
    }
  | {
      level: 3;
      kind: "pause_and_notify";
      reason: string;
      /** The actionable user message (Spec §4.1: never silent). */
      message: string;
    };

/** Budget band names, ordered by severity. */
export type BudgetBand = "ok" | "noted" | "degraded_l1" | "degraded_l2" | "exceeded";

// ---------------------------------------------------------------------------
// Cache accounting contracts
// ---------------------------------------------------------------------------

/** Per-task cache accounting slice. */
export interface TaskCacheStats {
  /** Cached input tokens. */
  cached: number;
  /** Total input tokens. */
  total: number;
  /** Calls contributing to this slice. */
  calls: number;
}

/** Cache summary over a set of budget entries. */
export interface CacheSummary {
  cached: number;
  total: number;
  /** cached/total in [0,1], rounded to 4 decimals; 0 when total is 0. */
  ratio: number;
  calls: number;
  /** Per-model-task breakdown, keys sorted (deterministic). */
  byTask: Record<string, TaskCacheStats>;
}

/** SLO check result for a cache ratio against a target. */
export interface SloCheck {
  met: boolean;
  /** ratio − target, rounded to 4 decimals (positive = headroom). */
  delta: number;
  target: number;
}

/** The U5 economics score component: USD (and tokens) per completed check. */
export interface CostPerCheckResult {
  runId: string;
  checksPassed: number;
  /** Total spend of the run's entries, USD (rounded to 6 decimals). */
  costUsd: number;
  /** `null` when zero checks passed — all spend, no completed checks. */
  usdPerCheck: number | null;
  /** Input+output tokens per completed check (`null` when none passed). */
  tokensPerCheck: number | null;
  inputTokens: number;
  outputTokens: number;
}

/** One time bucket of spend (the cost-dashboard series point). */
export interface CostBucket {
  /** Bucket start, epoch ms and ISO (UTC). */
  startMs: number;
  startAt: string;
  /** Bucket end (exclusive), epoch ms and ISO (UTC). */
  endMs: number;
  endAt: string;
  calls: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** cached/total input tokens within the bucket (0 when no input). */
  cacheRatio: number;
}

/** Per-model-task spend slice (dashboard breakdown). */
export interface TaskSpend {
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  calls: number;
  /** cached/total input tokens for the task (0 when no input). */
  cacheRatio: number;
}

/** Cache-ratio trend over equal chronological windows (warmup detection). */
export interface CacheTrend {
  /** Ratio per window, oldest first (0 for windows with no input tokens). */
  windows: Array<{ ratio: number; calls: number }>;
  firstRatio: number;
  lastRatio: number;
  /** True when the last window's ratio ≥ the first's (cache warmed up). */
  improved: boolean;
}

// ---------------------------------------------------------------------------
// Governor contracts
// ---------------------------------------------------------------------------

/** One action the governor took during a tick (audit + dashboards). */
export interface GovernorAction {
  kind:
    | "cache_ratio_emitted"
    | "cache_slo_below_target"
    | "band_noted"
    | "degraded_l1"
    | "degraded_l2"
    | "budget_exceeded"
    | "paused"
    | "notified";
  detail: string;
}

/** Spend-rate projection toward the cost cap (dashboard + early warning). */
export interface BudgetProjection {
  /** Observed spend rate over the entry window (USD/minute, 4 decimals). */
  rateUsdPerMin: number;
  /** Projected ms to the cost cap at that rate; null at/over cap or when the window is too short to measure a rate. */
  etaMs: number | null;
  /** Remaining cost ratio (0..1, 4 decimals). */
  remainingCostRatio: number;
}

/** Result of one `tick` — everything the runtime and dashboards need. */
export interface GovernorTickResult {
  runId: string;
  /** Clock time of the tick (ISO). */
  at: string;
  /** False when no budget is configured for the run (no bands can fire). */
  budgeted: boolean;
  spentUsd: number;
  maxCostUsd: number;
  spentTokens: number;
  maxTokens: number;
  /** spentUsd/maxCostUsd (0 when unbudgeted). */
  costRatio: number;
  /** spentTokens/maxTokens (0 when unbudgeted). */
  tokenRatio: number;
  /** max(costRatio, tokenRatio) — the band input. */
  usageRatio: number;
  /** Highest band reached so far for this run (monotone per run). */
  band: BudgetBand;
  /** Cache snapshot; null when the run made no input-token calls yet. */
  cache: { cached: number; total: number; ratio: number } | null;
  /** Spend-rate projection; null when unbudgeted or unmeasurable. */
  projection: BudgetProjection | null;
  /** Actions taken THIS tick (empty when nothing changed). */
  actions: GovernorAction[];
}

/** The U5 run economics score: (cache hit rate, cost per completed check). */
export interface EconomicsScore {
  runId: string;
  /** Cache hit rate over the run's entries (0..1). */
  cacheHitRate: number;
  /** Cache SLO check against the target (default 0.8). */
  cacheSlo: SloCheck;
  /** USD per completed check (`usdPerCheck: null` when no checks passed). */
  costPerCheck: CostPerCheckResult;
  /** Number of model calls accounted. */
  calls: number;
}

// ---------------------------------------------------------------------------
// Injected dependencies + facade
// ---------------------------------------------------------------------------

/**
 * Everything the Economics Governor needs, injected by the composition root.
 * `actions` and `planningDepth` default to loud no-ops in the factory
 * (createEconomics.ts) — the runtime MUST override them or L2/L3 degrade to
 * dashboard-only signals.
 */
export interface EconomicsDeps {
  /** Token/cost ledger — the source of truth for spend and cache ratios. */
  budget: BudgetStore;
  /** Gateway port — budget caps plus the routing table the ladder rewrites. */
  gateway: IGateway;
  /** Injectable clock; never `Date.now()` inside the engine. */
  clock: HostTime;
  /** Optional ledger-emission callbacks. */
  events?: EconomicsEvents;
  /** Optional runtime actions (pause/notify). */
  actions?: EconomicsActions;
  /** Optional planning-depth port (L2 rung). */
  planningDepth?: PlanningDepthPort;
}

/**
 * The economics facade returned by `createEconomics` — the governor plus the
 * pure accounting helpers, so consumers need one object.
 */
export interface Economics {
  /** The stateful governor (bands, ladder, per-run tracking). */
  readonly governor: EconomicsGovernorLike;
  /** Governor tick delegate (bands + ladder + cache-ratio emission). */
  tick(runId: string): Promise<GovernorTickResult>;
  /** U5 economics score for a run. */
  scoreRun(runId: string, checksPassed: number): Promise<EconomicsScore>;
  /** Cache summary over budget entries (pure; see cacheAccounting.ts). */
  summarizeCache(entries: readonly BudgetEntryRecord[]): CacheSummary;
  /** SLO check (pure). */
  checkSLO(ratio: number, target?: number): SloCheck;
  /** Run-level SLO check over entries (pure). */
  checkRunSLO(entries: readonly BudgetEntryRecord[], target?: number): SloCheck;
  /** USD per completed check (pure). */
  costPerCheck(runId: string, checksPassed: number, entries: readonly BudgetEntryRecord[]): CostPerCheckResult;
  /** Time-bucketed spend series (pure). */
  costSeries(entries: readonly BudgetEntryRecord[], bucketMs: number): CostBucket[];
  /** Degradation-ladder routing rewrite (pure; see degradation.ts). */
  degradedRouting(rules: readonly RoutingRule[], level: 1 | 2): DegradedRoutingRule[];
  /** Per-task spend breakdown (pure; see cacheAccounting.ts). */
  spendByTask(entries: readonly BudgetEntryRecord[]): Record<string, TaskSpend>;
  /** Human-readable tick report for the trace console (pure). */
  explainTick(result: GovernorTickResult): string;
}

/**
 * Structural interface for the governor (implemented by `EconomicsGovernor`
 * in governor.ts; declared here so `Economics` does not import the class
 * file circularly).
 */
export interface EconomicsGovernorLike {
  /** Called by the runtime after each model call / step batch. */
  tick(runId: string): Promise<GovernorTickResult>;
  /** Batch tick over several runs, input order preserved (deterministic). */
  tickMany(runIds: readonly string[]): Promise<GovernorTickResult[]>;
  /** U5 economics score for a run. */
  scoreRun(runId: string, checksPassed: number): Promise<EconomicsScore>;
  /** Highest band reached for a run so far. */
  currentBand(runId: string): BudgetBand;
  /** Forget a run's band/cache tracking state (tests, run GC). */
  reset(runId: string): void;
  /** Dashboard snapshot of tracked runs (deterministic order). */
  snapshot(): Array<{
    runId: string;
    band: BudgetBand;
    level: DegradationLevel;
    lastCacheRatioEmitted: number | null;
  }>;
}
