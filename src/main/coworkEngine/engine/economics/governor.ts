/**
 * The Economics Governor — the enforcement half of U5 (Spec §5.5).
 *
 * The runtime calls {@link EconomicsGovernor.tick} after each model call /
 * step batch. One tick does three things, in order:
 *
 * 1. **Totals** — spend and tokens from the budget store (storage is the
 *    source of truth; the gateway's budget summary only supplies the CAPS).
 * 2. **Cache accounting** — cached/total input tokens over the run's
 *    entries; an `economics.cache_ratio` event fires whenever the ratio
 *    moved ≥ 0.05 since the last emission (per run, first reading always
 *    emits).
 * 3. **Budget bands** — max(costRatio, tokenRatio) against the ladder:
 *    ≥ 50% → note; ≥ 75% → L1 degradation; ≥ 90% → L2; ≥ 100% → exceeded:
 *    `economics.budget_exceeded` + pause + user notification. Every band is
 *    tracked per run and fires EXACTLY ONCE (a run that oscillates around a
 *    threshold never flaps the ladder).
 *
 * The degradation ladder (each rung emits `economics.degraded` with
 * action/from/to/reason):
 * - **L1** — rewrite the routing table so summarize/extract/grade/reflect
 *   serve from the small model class only (`degradedRouting(rules, 1)`).
 * - **L2** — additionally force `plan` small AND set planning depth to
 *   "fast" through the injected `PlanningDepthPort` (the planner reads the
 *   degraded marker and skips its critique pass).
 * - **L3** — pause the run and notify the user with an actionable message
 *   (Spec §4.1: NEVER a silent death).
 *
 * WHY A TICK INSTEAD OF PRE-CALL HOOKS ONLY: the gateway already blocks
 * calls at the cap (Spec §4.1); the governor's job is the GRADIENT before
 * the cap — walking the cost/quality frontier down early enough that most
 * runs never hit the wall at all.
 */

import { assertNever } from "../shared/errors";
import { ValidationError } from "../shared/errors";
import type {
  BudgetBand,
  BudgetProjection,
  DegradationLevel,
  DegradationStep,
  EconomicsDeps,
  EconomicsScore,
  EconomicsGovernorLike,
  GovernorAction,
  GovernorTickResult,
} from "./types";
import { CACHE_SLO_TARGET, checkSLO, costPerCheck, summarize } from "./cacheAccounting";
import type { BudgetEntryRecord } from "../shared/gateway";
import type { DegradationContext } from "./degradation";
import {
  buildDegradationStep,
  degradedRouting,
  describeDegradationLevel,
} from "./degradation";

// ---------------------------------------------------------------------------
// Band thresholds (documented contract — Spec §5.5 "graceful degradation")
// ---------------------------------------------------------------------------

/** Band 0: informational note (no event, surfaced via tick results). */
export const BAND_NOTE_RATIO = 0.5;
/** Band 1: first degradation — cheap tasks routed small. */
export const BAND_L1_RATIO = 0.75;
/** Band 2: second degradation — fast planning, plan task small. */
export const BAND_L2_RATIO = 0.9;
/** Band 3: budget exceeded — pause + notify. */
export const BAND_EXCEEDED_RATIO = 1.0;
/** Cache-ratio emission delta (emit when |ratio − last| ≥ this). */
export const CACHE_RATIO_EMIT_DELTA = 0.05;
/** Float tolerance for the 100% band (spent may land a hair under the cap). */
const RATIO_EPSILON = 1e-9;
/** Min calls before the cache SLO is judged mid-run (cold cache is expected before this). */
export const MIN_CALLS_FOR_CACHE_SLO = 5;

/** Per-run tracking state — the "fires once" bookkeeping. */
interface RunGovernorState {
  noted: boolean;
  l1Applied: boolean;
  l2Applied: boolean;
  exceeded: boolean;
  cacheSloWarned: boolean;
  level: DegradationLevel;
  lastCacheRatioEmitted: number | null;
}

/** Fresh state for an unseen run. */
function freshRunState(): RunGovernorState {
  return {
    noted: false,
    l1Applied: false,
    l2Applied: false,
    exceeded: false,
    cacheSloWarned: false,
    level: 0,
    lastCacheRatioEmitted: null,
  };
}

// ---------------------------------------------------------------------------
// The governor
// ---------------------------------------------------------------------------

/**
 * Stateful, per-run band tracker + degradation executor. One instance per
 * composition root; per-run state lives in an internal map (see
 * {@link EconomicsGovernor.reset} for cleanup).
 */
export class EconomicsGovernor implements EconomicsGovernorLike {
  private readonly deps: EconomicsDeps;
  private readonly runs = new Map<string, RunGovernorState>();

  /** @param deps - Injected ports; `actions`/`planningDepth` may be absent (degrade to dashboard-only). */
  constructor(deps: EconomicsDeps) {
    if (!deps) throw new ValidationError("economics.deps", "economics deps are required");
    if (!deps.budget) throw new ValidationError("economics.deps", "economics deps require a budget store (BudgetStore)");
    if (!deps.gateway) throw new ValidationError("economics.deps", "economics deps require a gateway (IGateway)");
    if (!deps.clock) throw new ValidationError("economics.deps", "economics deps require a clock (HostTime)");
    this.deps = deps;
  }

  // -- The tick ---------------------------------------------------------------

  /**
   * Observe a run's economics and walk the ladder if a band tripped.
   *
   * Order of effects within one tick (all idempotent per run):
   * cache-ratio event → band note → L1 → L2 → L3 (a small budget can trip
   * several bands in one tick; each still fires exactly once).
   *
   * @param runId - The run being governed.
   * @returns Everything the runtime and dashboards need (spend, ratios,
   *          band, cache snapshot, actions taken THIS tick).
   * @throws {ValidationError} When `runId` is empty.
   */
  async tick(runId: string): Promise<GovernorTickResult> {
    if (!runId || !runId.trim()) {
      throw new ValidationError("economics.tick_run", "runId must be a non-empty string");
    }
    const state = this.stateFor(runId);
    const actions: GovernorAction[] = [];

    // 1+2. Ledger facts: totals from storage, cache ratio from entries.
    const [entries, totals] = await Promise.all([
      this.deps.budget.entriesByRun(runId),
      this.deps.budget.totals(runId),
    ]);
    const cache = summarize(entries);
    if (cache.total > 0) {
      const last = state.lastCacheRatioEmitted;
      if (last === null || Math.abs(cache.ratio - last) >= CACHE_RATIO_EMIT_DELTA) {
        state.lastCacheRatioEmitted = cache.ratio;
        this.deps.events?.onCacheRatio?.({
          cached: cache.cached,
          total: cache.total,
          ratio: cache.ratio,
        });
        actions.push({
          kind: "cache_ratio_emitted",
          detail: `cache ratio ${cache.ratio} (cached ${cache.cached}/${cache.total} input tokens)`,
        });
      }
    }

    const spentUsd = sanitizeSum(totals.costUsd);
    const spentTokens = sanitizeSum(totals.inputTokens) + sanitizeSum(totals.outputTokens);
    const caps = this.deps.gateway.budget(runId);
    if (!caps) {
      // No budget configured — nothing can trip. Still report the spend so
      // dashboards work for unbudgeted runs.
      return {
        runId,
        at: this.deps.clock.nowIso(),
        budgeted: false,
        spentUsd,
        maxCostUsd: 0,
        spentTokens,
        maxTokens: 0,
        costRatio: 0,
        tokenRatio: 0,
        usageRatio: 0,
        band: this.bandOf(state),
        cache: cache.total > 0 ? { cached: cache.cached, total: cache.total, ratio: cache.ratio } : null,
        projection: null,
        actions,
      };
    }

    // 3. Bands. Ratios are computed from STORAGE totals (the source of
    // truth) against the gateway's caps.
    const costRatio = caps.maxCostUsd > 0 ? spentUsd / caps.maxCostUsd : 0;
    const tokenRatio = caps.maxTokens > 0 ? spentTokens / caps.maxTokens : 0;
    const usageRatio = Math.max(costRatio, tokenRatio);
    const ctx: DegradationContext = {
      runId,
      spentUsd,
      maxCostUsd: caps.maxCostUsd,
      spentTokens,
      maxTokens: caps.maxTokens,
      usageRatio,
    };

    if (usageRatio >= BAND_NOTE_RATIO && !state.noted) {
      state.noted = true;
      actions.push({
        kind: "band_noted",
        detail: `budget 50% consumed (usage ratio ${round4(usageRatio)}) — degradation thresholds armed`,
      });
    }
    if (usageRatio >= BAND_L1_RATIO && !state.l1Applied) {
      state.l1Applied = true;
      state.level = 1;
      this.applyStep(buildDegradationStep(1, ctx), ctx, actions);
    }
    if (usageRatio >= BAND_L2_RATIO && !state.l2Applied) {
      state.l2Applied = true;
      state.level = 2;
      this.applyStep(buildDegradationStep(2, ctx), ctx, actions);
    }
    if (usageRatio >= BAND_EXCEEDED_RATIO - RATIO_EPSILON && !state.exceeded) {
      state.exceeded = true;
      state.level = 3;
      this.applyStep(buildDegradationStep(3, ctx), ctx, actions);
    }

    // 4. Mid-run cache SLO warning (once per run; NOT a ladder event — the
    // ladder is budget-only by contract; SLO regressions surface through
    // scoreRun and the meta loop, Spec §5.5).
    if (
      !state.cacheSloWarned &&
      cache.calls >= MIN_CALLS_FOR_CACHE_SLO &&
      cache.total > 0 &&
      cache.ratio < CACHE_SLO_TARGET
    ) {
      state.cacheSloWarned = true;
      const slo = checkSLO(cache.ratio);
      actions.push({
        kind: "cache_slo_below_target",
        detail: `cache hit rate ${cache.ratio} is below the ${CACHE_SLO_TARGET} SLO (delta ${slo.delta}) after ${cache.calls} calls — check prompt-prefix stability (Spec §5.5)`,
      });
    }

    return {
      runId,
      at: this.deps.clock.nowIso(),
      budgeted: true,
      spentUsd,
      maxCostUsd: caps.maxCostUsd,
      spentTokens,
      maxTokens: caps.maxTokens,
      costRatio: round4(costRatio),
      tokenRatio: round4(tokenRatio),
      usageRatio: round4(usageRatio),
      band: this.bandOf(state),
      cache: cache.total > 0 ? { cached: cache.cached, total: cache.total, ratio: cache.ratio } : null,
      projection: projectBudget(entries, spentUsd, caps.maxCostUsd),
      actions,
    };
  }

  /** Batch tick: runs are ticked sequentially in input order (deterministic). */
  async tickMany(runIds: readonly string[]): Promise<GovernorTickResult[]> {
    const results: GovernorTickResult[] = [];
    for (const runId of runIds) {
      results.push(await this.tick(runId));
    }
    return results;
  }

  // -- The ladder application ---------------------------------------------------

  /**
   * Apply one ladder step — the exhaustive switch over the
   * {@link DegradationStep} union (adding a rung without handling it here is
   * a compile error, per CONVENTIONS §2).
   */
  private applyStep(step: DegradationStep, ctx: DegradationContext, actions: GovernorAction[]): void {
    switch (step.kind) {
      case "route_small_only": {
        // WHY setRouting (a global table): the shared gateway port exposes
        // exactly one routing table; the runtime scopes routing per
        // workspace, so a degraded table degrades that workspace's runs —
        // which is the intended blast radius of a budget band.
        const current = this.deps.gateway.routing();
        this.deps.gateway.setRouting(degradedRouting(current, 1));
        this.deps.events?.onDegraded?.({
          action: "route_tasks_to_small",
          from: "default routing",
          to: `small-only: ${step.tasks.join(", ")}`,
          reason: step.reason,
        });
        actions.push({ kind: "degraded_l1", detail: step.reason });
        break;
      }
      case "planning_fast_depth": {
        const current = this.deps.gateway.routing();
        this.deps.gateway.setRouting(degradedRouting(current, 2));
        this.deps.planningDepth?.setPlanningDepth("fast");
        this.deps.events?.onDegraded?.({
          action: "planning_fast_depth",
          from: "auto",
          to: "fast (plan forced small, critique pass disabled)",
          reason: step.reason,
        });
        actions.push({ kind: "degraded_l2", detail: step.reason });
        break;
      }
      case "pause_and_notify": {
        // Order matters: the budget event is the durable record, the
        // degraded event names the ladder rung, then the world-side actions.
        this.deps.events?.onBudgetExceeded?.({
          spentUsd: ctx.spentUsd,
          maxCostUsd: ctx.maxCostUsd,
          spentTokens: ctx.spentTokens,
          maxTokens: ctx.maxTokens,
        });
        this.deps.events?.onDegraded?.({
          action: "pause_run",
          from: "executing",
          to: "paused",
          reason: step.reason,
        });
        actions.push({ kind: "budget_exceeded", detail: step.reason });
        this.deps.actions?.pauseRun?.(ctx.runId, step.reason);
        actions.push({ kind: "paused", detail: step.reason });
        this.deps.actions?.notifyUser?.(ctx.runId, step.message);
        actions.push({ kind: "notified", detail: step.message });
        break;
      }
      default:
        assertNever(step, `Unhandled degradation step ${String(step)}`);
    }
  }

  // -- The economics score --------------------------------------------------------

  /**
   * Compute a run's U5 economics score: (cache hit rate, USD per completed
   * check) plus the cache SLO check. Regression in either component is what
   * triggers the meta loop (Spec §5.5) — this method is the number it reads.
   *
   * @param runId - The run being scored.
   * @param checksPassed - Passed acceptance checks (inner horizon count).
   * @returns The score (never throws on empty ledgers — zeros/nulls).
   */
  async scoreRun(runId: string, checksPassed: number): Promise<EconomicsScore> {
    if (!runId || !runId.trim()) {
      throw new ValidationError("economics.score_run", "runId must be a non-empty string");
    }
    if (!Number.isInteger(checksPassed) || checksPassed < 0) {
      throw new ValidationError("economics.score_checks", `checksPassed must be a non-negative integer, got ${checksPassed}`);
    }
    const entries = await this.deps.budget.entriesByRun(runId);
    const cache = summarize(entries);
    return {
      runId,
      cacheHitRate: cache.ratio,
      cacheSlo: checkSLO(cache.ratio),
      costPerCheck: costPerCheck(runId, checksPassed, entries),
      calls: cache.calls,
    };
  }

  // -- Introspection ---------------------------------------------------------------

  /**
   * Highest band reached for a run so far (monotone — bands never un-fire).
   *
   * @param runId - The run.
   * @returns The band name; `"ok"` for unknown runs.
   */
  currentBand(runId: string): BudgetBand {
    return this.bandOf(this.runs.get(runId) ?? freshRunState());
  }

  /**
   * Ladder status for a run: level plus its human-readable description.
   *
   * @param runId - The run.
   */
  degradationStatus(runId: string): { level: DegradationLevel; band: BudgetBand; description: string } {
    const state = this.runs.get(runId) ?? freshRunState();
    return {
      level: state.level,
      band: this.bandOf(state),
      description: describeDegradationLevel(state.level),
    };
  }

  /** Forget a run's tracking state (run GC, tests, budget resets). */
  reset(runId: string): void {
    this.runs.delete(runId);
  }

  /**
   * Dashboard snapshot of tracked runs, sorted by runId (deterministic).
   */
  snapshot(): Array<{ runId: string; band: BudgetBand; level: DegradationLevel; lastCacheRatioEmitted: number | null }> {
    return [...this.runs.keys()]
      .sort()
      .map((runId) => {
        const state = this.runs.get(runId)!;
        return {
          runId,
          band: this.bandOf(state),
          level: state.level,
          lastCacheRatioEmitted: state.lastCacheRatioEmitted,
        };
      });
  }

  // -- Internals ---------------------------------------------------------------------

  /** State accessor (creates tracking state on first sight of a run). */
  private stateFor(runId: string): RunGovernorState {
    const existing = this.runs.get(runId);
    if (existing) return existing;
    const fresh = freshRunState();
    this.runs.set(runId, fresh);
    return fresh;
  }

  /** Band name from state flags (severity order). */
  private bandOf(state: RunGovernorState): BudgetBand {
    if (state.exceeded) return "exceeded";
    if (state.l2Applied) return "degraded_l2";
    if (state.l1Applied) return "degraded_l1";
    if (state.noted) return "noted";
    return "ok";
  }
}

/** Round to 4 decimals (payload-stable ratios). */
function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Defensive sum: corrupt NaN/negative ledger fields read as 0. */
function sanitizeSum(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

// ---------------------------------------------------------------------------
// Projection + human-readable tick report (module-level, pure)
// ---------------------------------------------------------------------------

/**
 * Project the run's spend toward its cost cap from the observed entry rate.
 *
 * Method: rate = total cost / minutes between the first and last budget
 * entry; ETA = remaining USD / rate. A single entry (no elapsed window)
 * yields `null` — one call cannot define a rate, and pretending otherwise
 * would put garbage ETAs on dashboards.
 *
 * @param entries - The run's budget entries.
 * @param spentUsd - Current total spend (from storage totals).
 * @param maxCostUsd - The run's cost cap.
 * @returns The projection, or null when unmeasurable / at / over cap.
 */
export function projectBudget(
  entries: readonly BudgetEntryRecord[],
  spentUsd: number,
  maxCostUsd: number,
): BudgetProjection | null {
  if (maxCostUsd <= 0 || entries.length === 0) return null;
  const remainingCostRatio = Math.max(0, Math.min(1, 1 - spentUsd / maxCostUsd));
  if (remainingCostRatio <= 0) {
    return { rateUsdPerMin: 0, etaMs: null, remainingCostRatio: 0 };
  }
  let firstTs: number | null = null;
  let lastTs: number | null = null;
  let costUsd = 0;
  for (const entry of entries) {
    const ts = Date.parse(entry.at);
    if (!Number.isFinite(ts)) continue; // SAFETY: malformed timestamp — skip
    if (firstTs === null || ts < firstTs) firstTs = ts;
    if (lastTs === null || ts > lastTs) lastTs = ts;
    costUsd += Number.isFinite(entry.costUsd) && entry.costUsd > 0 ? entry.costUsd : 0;
  }
  if (firstTs === null || lastTs === null || lastTs <= firstTs || costUsd <= 0) {
    return { rateUsdPerMin: 0, etaMs: null, remainingCostRatio: round4(remainingCostRatio) };
  }
  const rateUsdPerMin = costUsd / ((lastTs - firstTs) / 60_000);
  if (rateUsdPerMin <= 0) {
    return { rateUsdPerMin: 0, etaMs: null, remainingCostRatio: round4(remainingCostRatio) };
  }
  const remainingUsd = Math.max(0, maxCostUsd - spentUsd);
  const etaMs = Math.round((remainingUsd / rateUsdPerMin) * 60_000);
  return {
    rateUsdPerMin: round4(rateUsdPerMin),
    etaMs,
    remainingCostRatio: round4(remainingCostRatio),
  };
}

/**
 * Render a tick result as a human-readable one-screen report for the Trace
 * Console's economics tab (Spec §4.3: actionable diagnostics). Deterministic
 * — safe to embed in events and tests.
 *
 * @param result - A tick result from {@link EconomicsGovernor.tick}.
 * @returns The multi-line report.
 */
export function explainTick(result: GovernorTickResult): string {
  const lines: string[] = [
    `economics @ ${result.at} — run ${result.runId}`,
    `band: ${result.band}${result.budgeted ? "" : " (no budget configured)"}`,
  ];
  if (result.budgeted) {
    lines.push(
      `spend: $${result.spentUsd.toFixed(4)} of $${result.maxCostUsd.toFixed(2)} (${Math.round(result.costRatio * 100)}%)`,
      `tokens: ${result.spentTokens} of ${result.maxTokens} (${Math.round(result.tokenRatio * 100)}%)`,
      `usage ratio: ${result.usageRatio} (band input)`,
    );
  } else {
    lines.push(`spend: $${result.spentUsd.toFixed(4)}; tokens: ${result.spentTokens} (caps unknown)`);
  }
  if (result.cache) {
    lines.push(`cache: ${result.cache.cached}/${result.cache.total} input tokens cached (ratio ${result.cache.ratio})`);
  }
  if (result.projection) {
    const eta =
      result.projection.etaMs === null
        ? "not measurable yet"
        : `${Math.round(result.projection.etaMs / 60_000)} min at $${result.projection.rateUsdPerMin}/min`;
    lines.push(`projection: ${eta} to cap (${Math.round(result.projection.remainingCostRatio * 100)}% of cost budget left)`);
  }
  if (result.actions.length > 0) {
    lines.push("actions this tick:");
    for (const action of result.actions) lines.push(`  - [${action.kind}] ${action.detail}`);
  } else {
    lines.push("actions this tick: none (all bands already fired or below thresholds)");
  }
  return lines.join("\n");
}
