/**
 * The cost dashboard service (Spec §4.3 C3 + §5.5 U5 economics).
 *
 * Pure folds over `BudgetEntryRecord[]` (the gateway's usage ledger):
 * - {@link DashboardService.runBreakdown} — one run's spend by task and
 *   model, cache ratio, token summary;
 * - {@link DashboardService.workspaceSeries} — time-bucketed spend with
 *   cumulative totals for the workspace chart;
 * - {@link DashboardService.economicsScore} — the run health verdict the
 *   Economics Governor's meta loop reacts to.
 *
 * Determinism: buckets divide the observed time range evenly (NOT wall-clock
 * buckets) so the same entries always produce the same chart regardless of
 * when it is rendered; all USD values round to 6 decimals; groupings sort by
 * descending spend with name tie-breaks.
 */

import type { BudgetEntryRecord } from "../shared/gateway";

// ---------------------------------------------------------------------------
// Verdict thresholds (documented SLOs)
// ---------------------------------------------------------------------------

/** Cache hit-rate at or above which the run counts as cache-healthy. */
export const CACHE_RATIO_THRESHOLD = 0.8;

/** Cost per passed check (USD) at or above which the run is expensive. */
export const COST_PER_CHECK_THRESHOLD_USD = 0.05;

/** Default number of buckets in a workspace series. */
export const DEFAULT_BUCKET_COUNT = 12;

// ---------------------------------------------------------------------------
// Result shapes
// ---------------------------------------------------------------------------

/** Spend grouped by model task (`plan`, `reason`, ...). */
export interface TaskSpend {
  task: string;
  usd: number;
  calls: number;
}

/** Spend grouped by concrete model id. */
export interface ModelSpend {
  model: string;
  usd: number;
  calls: number;
}

/** Token totals for a set of entries. */
export interface TokensSummary {
  input: number;
  output: number;
  cached: number;
  total: number;
}

/** Full breakdown of one run's spend. */
export interface RunBreakdown {
  runId: string;
  totalUsd: number;
  calls: number;
  byTask: TaskSpend[];
  byModel: ModelSpend[];
  /** cachedInputTokens / inputTokens (0 when no input tokens). */
  cacheRatio: number;
  tokensSummary: TokensSummary;
}

/** One time bucket of the workspace series. */
export interface SeriesBucket {
  index: number;
  /** Inclusive bucket start (ISO). */
  fromAt: string;
  /** Exclusive bucket end (ISO); the last bucket ends at the range max. */
  toAt: string;
  usd: number;
  calls: number;
  cumulativeUsd: number;
}

/** Time-bucketed workspace spend. */
export interface WorkspaceSeries {
  bucketCount: number;
  fromAt: string;
  toAt: string;
  totalUsd: number;
  totalCalls: number;
  buckets: SeriesBucket[];
}

/** The run health verdict. */
export interface EconomicsScore {
  totalUsd: number;
  checksPassed: number;
  /** totalUsd / max(1, checksPassed) — full run cost when nothing passed. */
  costPerCheck: number;
  /** cached / input token ratio over the entries. */
  cacheHitRate: number;
  verdict: "healthy" | "watch" | "degraded";
  /** The thresholds applied (echoed for UI display). */
  thresholds: { cacheRatio: number; costPerCheckUsd: number };
}

/** Spend share by routing tier (`big` / `small` / `embed`). */
export interface ModelClassMix {
  modelClass: string;
  usd: number;
  calls: number;
  /** Share of total spend, 0–1. */
  share: number;
}

/** Budget pacing: burn-down over the run's time range. */
export interface BudgetPacing {
  maxCostUsd: number;
  totalUsd: number;
  remainingUsd: number;
  /** Spent / budget, clamped to [0, 1] for progress bars. */
  spentRatio: number;
  /** Spend per even time division of the observed range (see
   * `workspaceSeries` for the bucketing rationale). */
  buckets: Array<{ usd: number; cumulativeUsd: number; cumulativeRatio: number }>;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * Stateless dashboard computations. One instance per service shell is fine;
 * every method is pure over its inputs.
 */
export class DashboardService {
  /**
   * Break one run's budget entries into the dashboard shape. Entries not
   * belonging to `runId` are filtered out defensively (callers usually pass
   * `budget.entriesByRun(runId)` already filtered).
   *
   * @param runId - the run to break down.
   * @param entries - budget entries (run-filtered here).
   * @returns totals and groupings; byTask/byModel sorted by descending USD,
   *   name as tie-break.
   */
  runBreakdown(runId: string, entries: readonly BudgetEntryRecord[]): RunBreakdown {
    const own = entries.filter((entry) => entry.runId === runId);
    const byTaskMap = new Map<string, { usd: number; calls: number }>();
    const byModelMap = new Map<string, { usd: number; calls: number }>();
    let totalUsd = 0;
    let input = 0;
    let output = 0;
    let cached = 0;

    for (const entry of own) {
      totalUsd += entry.costUsd;
      input += entry.inputTokens;
      output += entry.outputTokens;
      cached += entry.cachedInputTokens;

      const task = byTaskMap.get(entry.task) ?? { usd: 0, calls: 0 };
      task.usd += entry.costUsd;
      task.calls += 1;
      byTaskMap.set(entry.task, task);

      const model = byModelMap.get(entry.model) ?? { usd: 0, calls: 0 };
      model.usd += entry.costUsd;
      model.calls += 1;
      byModelMap.set(entry.model, model);
    }

    const byTask: TaskSpend[] = [...byTaskMap.entries()]
      .map(([task, acc]) => ({ task, usd: roundUsd(acc.usd), calls: acc.calls }))
      .sort((a, b) => b.usd - a.usd || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0));
    const byModel: ModelSpend[] = [...byModelMap.entries()]
      .map(([model, acc]) => ({ model, usd: roundUsd(acc.usd), calls: acc.calls }))
      .sort((a, b) => b.usd - a.usd || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));

    return {
      runId,
      totalUsd: roundUsd(totalUsd),
      calls: own.length,
      byTask,
      byModel,
      cacheRatio: input > 0 ? round6(cached / input) : 0,
      tokensSummary: {
        input,
        output,
        cached,
        total: input + output,
      },
    };
  }

  /**
   * Time-bucketed workspace spend. Buckets are EVEN DIVISIONS of the
   * observed [min(at), max(at)] range — deliberately NOT wall-clock buckets
   * (hour/day boundaries): a sparse workspace must still render a fixed
   * number of readable buckets, and the same entries must always produce the
   * same chart (CONVENTIONS §4). A degenerate range (one timestamp, or
   * unparseable timestamps) collapses to a single bucket holding everything.
   *
   * @param entries - budget entries across runs (any time span).
   * @param bucketCount - number of buckets (default 12, clamped to ≥ 1).
   * @returns buckets with per-bucket and cumulative USD.
   */
  workspaceSeries(
    entries: readonly BudgetEntryRecord[],
    bucketCount: number = DEFAULT_BUCKET_COUNT,
  ): WorkspaceSeries {
    const buckets = Math.max(1, Math.floor(bucketCount));
    if (entries.length === 0) {
      const now0 = "1970-01-01T00:00:00.000Z";
      return {
        bucketCount: 1,
        fromAt: now0,
        toAt: now0,
        totalUsd: 0,
        totalCalls: 0,
        buckets: [],
      };
    }

    // Deterministic order: by timestamp, original index as tie-break.
    const ordered = entries
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) => (a.entry.at < b.entry.at ? -1 : a.entry.at > b.entry.at ? 1 : a.index - b.index))
      .map((pair) => pair.entry);

    const times = ordered.map((entry) => Date.parse(entry.at)).filter((t) => Number.isFinite(t));
    const minT = times.length > 0 ? Math.min(...times) : 0;
    const maxT = times.length > 0 ? Math.max(...times) : 0;
    const span = Math.max(0, maxT - minT);
    const effectiveBuckets = span === 0 ? 1 : buckets;

    const usdPerBucket = new Array<number>(effectiveBuckets).fill(0);
    const callsPerBucket = new Array<number>(effectiveBuckets).fill(0);
    let totalUsd = 0;
    let totalCalls = 0;

    for (const entry of ordered) {
      const t = Date.parse(entry.at);
      const idx =
        span === 0 || !Number.isFinite(t)
          ? 0
          : Math.min(effectiveBuckets - 1, Math.floor(((t - minT) / span) * effectiveBuckets));
      usdPerBucket[idx] = (usdPerBucket[idx] ?? 0) + entry.costUsd;
      callsPerBucket[idx] = (callsPerBucket[idx] ?? 0) + 1;
      totalUsd += entry.costUsd;
      totalCalls += 1;
    }

    const out: SeriesBucket[] = [];
    let cumulative = 0;
    for (let i = 0; i < effectiveBuckets; i++) {
      const fromMs = minT + (span === 0 ? 0 : Math.floor((span * i) / effectiveBuckets));
      const toMs = i === effectiveBuckets - 1 ? maxT : minT + Math.floor((span * (i + 1)) / effectiveBuckets);
      const usd = roundUsd(usdPerBucket[i] ?? 0);
      cumulative = roundUsd(cumulative + usd);
      out.push({
        index: i,
        fromAt: new Date(fromMs).toISOString(),
        toAt: new Date(toMs).toISOString(),
        usd,
        calls: callsPerBucket[i] ?? 0,
        cumulativeUsd: cumulative,
      });
    }

    return {
      bucketCount: effectiveBuckets,
      fromAt: new Date(minT).toISOString(),
      toAt: new Date(maxT).toISOString(),
      totalUsd: roundUsd(totalUsd),
      totalCalls,
      buckets: out,
    };
  }

  /**
   * The run economics score (Spec §5.5): cost per completed check and cache
   * hit rate, rolled into a verdict.
   *
   * Verdict rules (documented thresholds):
   * - `degraded` — BOTH SLOs are violated: costPerCheck > $0.05 AND
   *   cacheHitRate < 0.8;
   * - `watch` — exactly ONE SLO is violated;
   * - `healthy` — neither violated.
   *
   * Edge cases: zero checks passed with non-zero spend makes costPerCheck the
   * full run cost (nothing was verified — the most expensive state); zero
   * input tokens makes cacheHitRate 0 (no caching opportunity was used, not
   * an error).
   *
   * @param entries - the run's budget entries.
   * @param checksPassed - number of acceptance checks that passed (step
   *   checks + outer grade).
   * @returns the score with the applied thresholds echoed.
   */
  economicsScore(entries: readonly BudgetEntryRecord[], checksPassed: number): EconomicsScore {
    let totalUsd = 0;
    let input = 0;
    let cached = 0;
    for (const entry of entries) {
      totalUsd += entry.costUsd;
      input += entry.inputTokens;
      cached += entry.cachedInputTokens;
    }

    const safeChecks = Math.max(0, Math.floor(checksPassed));
    const costPerCheck = roundUsd(totalUsd / Math.max(1, safeChecks));
    const cacheHitRate = input > 0 ? round6(cached / input) : 0;

    const costViolated = costPerCheck > COST_PER_CHECK_THRESHOLD_USD;
    const cacheViolated = cacheHitRate < CACHE_RATIO_THRESHOLD;
    let verdict: EconomicsScore["verdict"];
    if (costViolated && cacheViolated) verdict = "degraded";
    else if (costViolated || cacheViolated) verdict = "watch";
    else verdict = "healthy";

    return {
      totalUsd: roundUsd(totalUsd),
      checksPassed: safeChecks,
      costPerCheck,
      cacheHitRate,
      verdict,
      thresholds: { cacheRatio: CACHE_RATIO_THRESHOLD, costPerCheckUsd: COST_PER_CHECK_THRESHOLD_USD },
    };
  }

  /**
   * Spend share by routing tier — the "am I burning the big model?" chart.
   *
   * @param entries - budget entries (any run mix).
   * @returns one row per model class present, sorted by descending USD.
   */
  modelMix(entries: readonly BudgetEntryRecord[]): ModelClassMix[] {
    const byClass = new Map<string, { usd: number; calls: number }>();
    let totalUsd = 0;
    for (const entry of entries) {
      const acc = byClass.get(entry.modelClass) ?? { usd: 0, calls: 0 };
      acc.usd += entry.costUsd;
      acc.calls += 1;
      byClass.set(entry.modelClass, acc);
      totalUsd += entry.costUsd;
    }
    return [...byClass.entries()]
      .map(([modelClass, acc]) => ({
        modelClass,
        usd: roundUsd(acc.usd),
        calls: acc.calls,
        share: totalUsd > 0 ? round6(acc.usd / totalUsd) : 0,
      }))
      .sort((a, b) => b.usd - a.usd || (a.modelClass < b.modelClass ? -1 : a.modelClass > b.modelClass ? 1 : 0));
  }

  /**
   * Budget burn-down: cumulative spend over the run's observed time range,
   * divided into even buckets (same rationale as `workspaceSeries` — the
   * chart must be identical for the same entries whenever it is rendered).
   *
   * @param entries - the run's budget entries.
   * @param maxCostUsd - the run's cost budget.
   * @param bucketCount - even divisions of the time range (default 12).
   * @returns pacing ratios per bucket; `spentRatio` clamps to [0,1] so
   *   over-budget runs still render a full progress bar.
   */
  budgetPacing(
    entries: readonly BudgetEntryRecord[],
    maxCostUsd: number,
    bucketCount: number = DEFAULT_BUCKET_COUNT,
  ): BudgetPacing {
    const series = this.workspaceSeries(entries, bucketCount);
    const totalUsd = series.totalUsd;
    const budget = Math.max(0, maxCostUsd);
    const buckets = series.buckets.map((bucket) => ({
      usd: bucket.usd,
      cumulativeUsd: bucket.cumulativeUsd,
      cumulativeRatio: budget > 0 ? round6(Math.min(1, bucket.cumulativeUsd / budget)) : 0,
    }));
    return {
      maxCostUsd: budget,
      totalUsd,
      remainingUsd: roundUsd(Math.max(0, budget - totalUsd)),
      spentRatio: budget > 0 ? round6(Math.min(1, totalUsd / budget)) : 0,
      buckets,
    };
  }

  /**
   * Workspace-level totals (the dashboard header strip).
   *
   * @param entries - budget entries across runs.
   * @returns totals plus per model-class spend.
   */
  workspaceTotals(
    entries: readonly BudgetEntryRecord[],
  ): { totalUsd: number; calls: number; byModelClass: TaskSpend[]; tokens: TokensSummary } {
    const byClass = new Map<string, { usd: number; calls: number }>();
    let totalUsd = 0;
    let input = 0;
    let output = 0;
    let cached = 0;
    for (const entry of entries) {
      totalUsd += entry.costUsd;
      input += entry.inputTokens;
      output += entry.outputTokens;
      cached += entry.cachedInputTokens;
      const acc = byClass.get(entry.modelClass) ?? { usd: 0, calls: 0 };
      acc.usd += entry.costUsd;
      acc.calls += 1;
      byClass.set(entry.modelClass, acc);
    }
    return {
      totalUsd: roundUsd(totalUsd),
      calls: entries.length,
      byModelClass: [...byClass.entries()]
        .map(([modelClass, acc]) => ({ task: modelClass, usd: roundUsd(acc.usd), calls: acc.calls }))
        .sort((a, b) => b.usd - a.usd || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0)),
      tokens: { input, output, cached, total: input + output },
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Round USD to 6 decimals. */
function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Round a ratio to 6 decimals. */
function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
