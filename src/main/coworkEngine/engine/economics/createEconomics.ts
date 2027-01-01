/**
 * Economics factory — composition entry point for the Context Economics
 * Governor (Spec §5.5 U5).
 *
 * ⚠️ DEFAULT ACTIONS ARE NO-OPS ⚠️
 *
 * When `deps.actions` is not provided, the L3 rung (budget exhausted) still
 * emits `economics.budget_exceeded` + `economics.degraded` events and still
 * reports the pause/notify actions in the tick result — but NOTHING pauses
 * the run and NOBODY is notified. That is acceptable only in headless tests
 * and dashboards. The runtime orchestrator MUST inject real actions:
 *
 * ```ts
 * createEconomics({
 *   ...deps,
 *   actions: {
 *     pauseRun: (runId, reason) => orchestrator.pause(runId, reason),
 *     notifyUser: (runId, message) => channels.push(runId, message),
 *   },
 *   planningDepth: { setPlanningDepth: (d) => planner.forceDepth(d) },
 * });
 * ```
 *
 * Spec §4.1 is explicit: a run that hits its cap pauses with a user-facing
 * explanation — never silently. The no-op default exists so the module is
 * usable in isolation; it is NOT the production posture.
 */

import { ValidationError } from "../shared/errors";
import type {
  CacheSummary,
  CostBucket,
  CostPerCheckResult,
  Economics,
  EconomicsDeps,
  EconomicsScore,
  GovernorTickResult,
  SloCheck,
  TaskSpend,
} from "./types";
import { EconomicsGovernor, explainTick } from "./governor";
import { checkRunSLO, checkSLO, costPerCheck, costSeries, spendByTask, summarize } from "./cacheAccounting";
import { degradedRouting } from "./degradation";
import type { DegradedRoutingRule } from "./degradation";
import type { BudgetEntryRecord, RoutingRule } from "../shared/gateway";

/**
 * The loud no-op action set installed when the runtime does not inject one
 * (see the file header — tests and dashboards only, never production).
 */
export const NOOP_ECONOMICS_ACTIONS = {
  pauseRun(runId: string): void {
    // Intentional no-op: headless/dashboard composition. The tick result
    // still records the pause so the omission is VISIBLE, not silent.
    void runId;
  },
  notifyUser(runId: string, message: string): void {
    // Intentional no-op: see above. The message lands in the tick result's
    // actions list ("notified") for dashboards to surface.
    void runId;
    void message;
  },
} as const;

/**
 * The no-op planning-depth port installed when the runtime does not inject
 * one — L2 then degrades routing only (no fast-planning forcing).
 */
export const NOOP_PLANNING_DEPTH = {
  setPlanningDepth(depth: "fast" | "deep"): void {
    // Intentional no-op: headless composition without a planner.
    void depth;
  },
} as const;

/**
 * Create the Economics facade: the stateful {@link EconomicsGovernor} plus
 * the pure accounting helpers (`summarize`, `checkSLO`, `costPerCheck`,
 * `costSeries`, `degradedRouting`) behind one object.
 *
 * @param deps - Injected ports. `budget`, `gateway` and `clock` are
 *        required; `events`, `actions` and `planningDepth` are optional —
 *        absent actions/planning-depth degrade L2/L3 to event+dashboard
 *        signals (documented above).
 * @returns The wired {@link Economics} facade.
 * @throws {ValidationError} When a required dependency is missing.
 * @example
 * ```ts
 * const economics = createEconomics({ budget, gateway, clock, events, actions });
 * const result = await economics.tick(runId);
 * if (result.band === "exceeded") orchestrator.drain();
 * ```
 */
export function createEconomics(deps: EconomicsDeps): Economics {
  if (!deps) {
    throw new ValidationError("economics.deps", "economics deps are required");
  }
  if (!deps.budget) {
    throw new ValidationError("economics.deps", "economics deps require a budget store (BudgetStore)");
  }
  if (!deps.gateway) {
    throw new ValidationError("economics.deps", "economics deps require a gateway (IGateway)");
  }
  if (!deps.clock) {
    throw new ValidationError("economics.deps", "economics deps require a clock (HostTime)");
  }

  const governor = new EconomicsGovernor({
    ...deps,
    actions: deps.actions ?? NOOP_ECONOMICS_ACTIONS,
    planningDepth: deps.planningDepth ?? NOOP_PLANNING_DEPTH,
  });

  return {
    governor,
    tick: (runId: string): Promise<GovernorTickResult> => governor.tick(runId),
    scoreRun: (runId: string, checksPassed: number): Promise<EconomicsScore> =>
      governor.scoreRun(runId, checksPassed),
    summarizeCache: (entries: readonly BudgetEntryRecord[]): CacheSummary => summarize(entries),
    checkSLO: (ratio: number, target?: number): SloCheck => checkSLO(ratio, target),
    checkRunSLO: (entries: readonly BudgetEntryRecord[], target?: number): SloCheck =>
      checkRunSLO(entries, target),
    costPerCheck: (
      runId: string,
      checksPassed: number,
      entries: readonly BudgetEntryRecord[],
    ): CostPerCheckResult => costPerCheck(runId, checksPassed, entries),
    costSeries: (entries: readonly BudgetEntryRecord[], bucketMs: number): CostBucket[] =>
      costSeries(entries, bucketMs),
    degradedRouting: (rules: readonly RoutingRule[], level: 1 | 2): DegradedRoutingRule[] =>
      degradedRouting(rules, level),
    spendByTask: (entries: readonly BudgetEntryRecord[]): Record<string, TaskSpend> => spendByTask(entries),
    explainTick: (result: GovernorTickResult): string => explainTick(result),
  };
}
