/**
 * Cache and cost accounting — the measurement half of the Context Economics
 * Governor (Spec §5.5 U5).
 *
 * Pure functions over `BudgetEntryRecord`s (the gateway's per-call usage
 * ledger). No stores, no clock, no model calls: the same entries always
 * produce byte-identical summaries (CONVENTIONS §4 determinism), which is
 * what makes the cache-hit-rate SLO and the cost-per-check score auditable.
 *
 * The two U5 numbers everything here serves:
 * - **cache hit rate** = cachedInputTokens / inputTokens — at ~10x cheaper
 *   cached input tokens this ratio dominates cost (cache economics);
 * - **USD per completed check** — spend divided by verified work, the score
 *   a run is graded on alongside the hit rate (Spec §5.5: "a run's
 *   economics score = (cache hit rate, cost per completed check)").
 */

import { ValidationError } from "../shared/errors";
import type { BudgetEntryRecord } from "../shared/gateway";
import type {
  CacheSummary,
  CacheTrend,
  CostBucket,
  CostPerCheckResult,
  SloCheck,
  TaskCacheStats,
  TaskSpend,
} from "./types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default cache-hit-rate SLO target (Spec §5.5: ≥ 0.8 on eval-class runs). */
export const CACHE_SLO_TARGET = 0.8;
/** Max buckets a series may contain before bucketMs is auto-coarsened. */
export const MAX_SERIES_BUCKETS = 512;
/** Decimal places kept for ratios (stable event payloads and digests). */
const RATIO_DECIMALS = 4;
/** Decimal places kept for USD amounts. */
const USD_DECIMALS = 6;

// ---------------------------------------------------------------------------
// Ratio helpers
// ---------------------------------------------------------------------------

/** Round to {@link RATIO_DECIMALS} decimals — deterministic payloads. */
function roundRatio(value: number): number {
  return Math.round(value * 10 ** RATIO_DECIMALS) / 10 ** RATIO_DECIMALS;
}

/** Round to {@link USD_DECIMALS} decimals — micro-USD precision. */
function roundUsd(value: number): number {
  return Math.round(value * 10 ** USD_DECIMALS) / 10 ** USD_DECIMALS;
}

// ---------------------------------------------------------------------------
// summarize — the cache ledger fold
// ---------------------------------------------------------------------------

/**
 * Summarize cache accounting over budget entries: totals, the overall hit
 * ratio, and a per-model-task breakdown with deterministically sorted keys.
 *
 * Semantics:
 * - `cached` = Σ cachedInputTokens; `total` = Σ inputTokens (the cached
 *   tokens are a SUBSET of input tokens per the gateway contract).
 * - `ratio` = cached/total rounded to 4 decimals; 0 when total is 0 (no
 *   calls yet — a run that made no input-token calls has no cache story).
 * - Negative or non-finite token fields (corrupt entries) are treated as 0
 *   rather than poisoning the sums.
 *
 * @param entries - Budget ledger entries (any order; any run mix).
 * @returns The summary; `byTask` keys sorted alphabetically.
 * @example
 * ```ts
 * const { ratio } = summarize(runEntries);
 * if (ratio < 0.5) investigatePromptPrefixStability();
 * ```
 */
export function summarize(entries: readonly BudgetEntryRecord[]): CacheSummary {
  let cached = 0;
  let total = 0;
  const byTask = new Map<string, TaskCacheStats>();

  for (const entry of entries) {
    const entryCached = sanitizeTokens(entry.cachedInputTokens);
    const entryTotal = sanitizeTokens(entry.inputTokens);
    cached += entryCached;
    total += entryTotal;
    const stats = byTask.get(entry.task) ?? { cached: 0, total: 0, calls: 0 };
    stats.cached += entryCached;
    stats.total += entryTotal;
    stats.calls += 1;
    byTask.set(entry.task, stats);
  }

  const sortedByTask: Record<string, TaskCacheStats> = {};
  for (const task of [...byTask.keys()].sort()) {
    const stats = byTask.get(task);
    if (stats) sortedByTask[task] = stats;
  }

  return {
    cached,
    total,
    ratio: total > 0 ? roundRatio(cached / total) : 0,
    calls: entries.length,
    byTask: sortedByTask,
  };
}

/** Clamp corrupt token counts to sane non-negative integers. */
function sanitizeTokens(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.round(value);
}

/**
 * Merge two cache summaries (dashboards composing runs / pages).
 *
 * @param a - First summary.
 * @param b - Second summary.
 * @returns Merged summary with recomputed ratio and unioned `byTask`.
 */
export function mergeSummaries(a: CacheSummary, b: CacheSummary): CacheSummary {
  const byTask: Record<string, TaskCacheStats> = {};
  for (const key of [...new Set([...Object.keys(a.byTask), ...Object.keys(b.byTask)])].sort()) {
    const left = a.byTask[key];
    const right = b.byTask[key];
    byTask[key] = {
      cached: (left?.cached ?? 0) + (right?.cached ?? 0),
      total: (left?.total ?? 0) + (right?.total ?? 0),
      calls: (left?.calls ?? 0) + (right?.calls ?? 0),
    };
  }
  const cached = a.cached + b.cached;
  const total = a.total + b.total;
  return { cached, total, ratio: total > 0 ? roundRatio(cached / total) : 0, calls: a.calls + b.calls, byTask };
}

// ---------------------------------------------------------------------------
// SLO checks
// ---------------------------------------------------------------------------

/**
 * Check a cache ratio against the hit-rate SLO.
 *
 * @param ratio - Observed cache hit ratio (typically from {@link summarize}).
 * @param target - Target ratio (default {@link CACHE_SLO_TARGET} = 0.8).
 * @returns `{met, delta, target}` — `delta` is ratio − target (positive =
 *          headroom, negative = shortfall to burn down).
 * @throws {ValidationError} When `ratio` or `target` is outside [0,1].
 */
export function checkSLO(ratio: number, target: number = CACHE_SLO_TARGET): SloCheck {
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    throw new ValidationError("economics.slo_ratio", `ratio must be within [0,1], got ${ratio}`);
  }
  if (!Number.isFinite(target) || target <= 0 || target > 1) {
    throw new ValidationError("economics.slo_target", `target must be within (0,1], got ${target}`);
  }
  const delta = roundRatio(ratio - target);
  return { met: delta >= 0, delta, target };
}

/**
 * Convenience: summarize entries and check their hit rate against the SLO in
 * one call — the eval-suite assertion (Spec §5.5: "target ratio ≥ 0.8 on
 * eval-class runs").
 *
 * @param entries - Budget ledger entries of the eval run.
 * @param target - Target ratio (default 0.8).
 * @returns The SLO check for the entries' aggregate ratio.
 */
export function checkRunSLO(entries: readonly BudgetEntryRecord[], target: number = CACHE_SLO_TARGET): SloCheck {
  return checkSLO(summarize(entries).ratio, target);
}

// ---------------------------------------------------------------------------
// Cost per completed check — the U5 economics score
// ---------------------------------------------------------------------------

/**
 * Compute USD (and tokens) per completed check for a run — the U5 economics
 * score's cost component. Spend is summed from the run's own entries
 * (entries of other runs in the input are ignored, defensively).
 *
 * `usdPerCheck` is `null` when `checksPassed` is 0: "all spend, no completed
 * checks" is qualitatively the worst score and must not masquerade as
 * `Infinity` (which would poison dashboards' averaging).
 *
 * @param runId - The run being scored.
 * @param checksPassed - Count of PASSED acceptance checks (inner horizon).
 * @param entries - Budget ledger entries (may include other runs).
 * @returns The cost-per-check result.
 * @throws {ValidationError} When `checksPassed` is negative or non-finite.
 */
export function costPerCheck(
  runId: string,
  checksPassed: number,
  entries: readonly BudgetEntryRecord[],
): CostPerCheckResult {
  if (!Number.isFinite(checksPassed) || checksPassed < 0 || !Number.isInteger(checksPassed)) {
    throw new ValidationError("economics.checks_passed", `checksPassed must be a non-negative integer, got ${checksPassed}`);
  }
  let costUsd = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const entry of entries) {
    if (entry.runId !== runId) continue;
    costUsd += Number.isFinite(entry.costUsd) && entry.costUsd > 0 ? entry.costUsd : 0;
    inputTokens += sanitizeTokens(entry.inputTokens);
    outputTokens += sanitizeTokens(entry.outputTokens);
  }
  const totalTokens = inputTokens + outputTokens;
  return {
    runId,
    checksPassed,
    costUsd: roundUsd(costUsd),
    usdPerCheck: checksPassed > 0 ? roundUsd(costUsd / checksPassed) : null,
    tokensPerCheck: checksPassed > 0 ? Math.round(totalTokens / checksPassed) : null,
    inputTokens,
    outputTokens,
  };
}

// ---------------------------------------------------------------------------
// Cost series — the dashboard timeline
// ---------------------------------------------------------------------------

/**
 * Build a time-bucketed spend series from budget entries (the cost
 * dashboard's "spend over time" chart).
 *
 * Behavior:
 * - Entries are ordered by their `at` timestamp; entries with unparseable
 *   timestamps are skipped (malformed records never shape the axis).
 * - Buckets are aligned to `floor(minTs / bucketMs) * bucketMs` and run
 *   through the last entry's bucket — empty buckets appear as zero points so
 *   the series is a faithful timeline.
 * - Defensive coarsening: if the range would exceed
 *   {@link MAX_SERIES_BUCKETS} buckets, `bucketMs` is doubled until it fits
 *   (a misconfigured 1ms bucket over a day-long run must not allocate
 *   86M buckets).
 *
 * Pure time arithmetic: `Date.parse` on the recorded ISO strings and
 * `new Date(ms).toISOString()` for labels — no wall clock is read.
 *
 * @param entries - Budget ledger entries (any order).
 * @param bucketMs - Bucket width in milliseconds (must be ≥ 1).
 * @returns Buckets oldest-first; `[]` for no (parseable) entries.
 * @throws {ValidationError} When `bucketMs` is not a positive finite number.
 */
export function costSeries(entries: readonly BudgetEntryRecord[], bucketMs: number): CostBucket[] {
  if (!Number.isFinite(bucketMs) || bucketMs < 1) {
    throw new ValidationError("economics.bucket_ms", `bucketMs must be a positive number of milliseconds, got ${bucketMs}`);
  }

  const timed: Array<{ ts: number; entry: BudgetEntryRecord }> = [];
  for (const entry of entries) {
    const ts = Date.parse(entry.at);
    if (!Number.isFinite(ts)) continue; // SAFETY: malformed timestamp — skip
    timed.push({ ts, entry });
  }
  if (timed.length === 0) return [];
  timed.sort((a, b) => a.ts - b.ts || (a.entry.at < b.entry.at ? -1 : 1));

  let width = Math.max(1, Math.round(bucketMs));
  let firstTs = timed[0]!.ts;
  let lastTs = timed[timed.length - 1]!.ts;
  // Defensive coarsening loop (documented above).
  while ((Math.floor(lastTs / width) - Math.floor(firstTs / width)) + 1 > MAX_SERIES_BUCKETS) {
    width *= 2;
    firstTs = timed[0]!.ts;
    lastTs = timed[timed.length - 1]!.ts;
  }

  const firstBucket = Math.floor(firstTs / width) * width;
  const lastBucket = Math.floor(lastTs / width) * width;
  const bucketCount = Math.floor((lastBucket - firstBucket) / width) + 1;

  const buckets: CostBucket[] = [];
  for (let i = 0; i < bucketCount; i += 1) {
    const startMs = firstBucket + i * width;
    buckets.push({
      startMs,
      startAt: new Date(startMs).toISOString(),
      endMs: startMs + width,
      endAt: new Date(startMs + width).toISOString(),
      calls: 0,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cacheRatio: 0,
    });
  }
  for (const { ts, entry } of timed) {
    const index = Math.floor((ts - firstBucket) / width);
    const bucket = buckets[index];
    if (!bucket) continue; // SAFETY: ts outside [first, last] is impossible post-sort
    bucket.calls += 1;
    bucket.costUsd += Number.isFinite(entry.costUsd) && entry.costUsd > 0 ? entry.costUsd : 0;
    bucket.inputTokens += sanitizeTokens(entry.inputTokens);
    bucket.outputTokens += sanitizeTokens(entry.outputTokens);
    bucket.cachedInputTokens += sanitizeTokens(entry.cachedInputTokens);
  }
  for (const bucket of buckets) {
    bucket.costUsd = roundUsd(bucket.costUsd);
    bucket.cacheRatio = bucket.inputTokens > 0 ? roundRatio(bucket.cachedInputTokens / bucket.inputTokens) : 0;
  }
  return buckets;
}

// ---------------------------------------------------------------------------
// Cache trend — warmup detection
// ---------------------------------------------------------------------------

/**
 * Split a run's entries into equal chronological windows and compare the
 * cache ratio of the first and last window: the first window of a run is
 * ALWAYS cold (nothing is cached yet), so the SLO should be judged on the
 * trend, not the aggregate — a run whose ratio does not IMPROVE has a
 * prompt-prefix stability problem (Spec §5.5 stable-prefix enforcement).
 *
 * @param entries - Budget ledger entries (any order).
 * @param windowCount - Number of equal windows (default 2: first half vs
 *        second half); must be ≥ 1.
 * @returns Per-window ratios (oldest first) plus the improved verdict.
 * @throws {ValidationError} When `windowCount` is not a positive integer.
 */
export function cacheTrend(entries: readonly BudgetEntryRecord[], windowCount = 2): CacheTrend {
  if (!Number.isInteger(windowCount) || windowCount < 1) {
    throw new ValidationError("economics.window_count", `windowCount must be a positive integer, got ${windowCount}`);
  }
  const timed = entries
    .map((entry) => ({ ts: Date.parse(entry.at), entry }))
    .filter(({ ts }) => Number.isFinite(ts))
    .sort((a, b) => a.ts - b.ts);
  if (timed.length === 0) {
    return { windows: [], firstRatio: 0, lastRatio: 0, improved: false };
  }

  const windows: Array<{ cached: number; total: number; calls: number }> = [];
  for (let i = 0; i < windowCount; i += 1) {
    windows.push({ cached: 0, total: 0, calls: 0 });
  }
  const firstTs = timed[0]!.ts;
  const lastTs = timed[timed.length - 1]!.ts;
  const span = Math.max(1, lastTs - firstTs);
  for (const { ts, entry } of timed) {
    const rawIndex = Math.floor(((ts - firstTs) / span) * windowCount);
    const index = Math.min(windowCount - 1, Math.max(0, rawIndex));
    const window = windows[index]!;
    window.calls += 1;
    window.total += sanitizeTokens(entry.inputTokens);
    window.cached += sanitizeTokens(entry.cachedInputTokens);
  }

  const rendered = windows.map((window) => ({
    ratio: window.total > 0 ? roundRatio(window.cached / window.total) : 0,
    calls: window.calls,
  }));
  const firstRatio = rendered[0]?.ratio ?? 0;
  const lastRatio = rendered[rendered.length - 1]?.ratio ?? 0;
  return { windows: rendered, firstRatio, lastRatio, improved: lastRatio >= firstRatio };
}

// ---------------------------------------------------------------------------
// Per-task spend breakdown
// ---------------------------------------------------------------------------

/**
 * Aggregate spend per model task — the cost dashboard's "where did the
 * money go" breakdown. Deterministic: keys sorted alphabetically; corrupt
 * numeric fields read as 0.
 *
 * @param entries - Budget ledger entries (any order, any run mix).
 * @returns Task → {costUsd, inputTokens, outputTokens, cachedInputTokens,
 *          calls, cacheRatio} with keys in sorted order.
 */
export function spendByTask(entries: readonly BudgetEntryRecord[]): Record<string, TaskSpend> {
  const byTask = new Map<string, TaskSpend>();
  for (const entry of entries) {
    const stats =
      byTask.get(entry.task) ??
      { costUsd: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, calls: 0, cacheRatio: 0 };
    stats.costUsd += Number.isFinite(entry.costUsd) && entry.costUsd > 0 ? entry.costUsd : 0;
    stats.inputTokens += sanitizeTokens(entry.inputTokens);
    stats.outputTokens += sanitizeTokens(entry.outputTokens);
    stats.cachedInputTokens += sanitizeTokens(entry.cachedInputTokens);
    stats.calls += 1;
    byTask.set(entry.task, stats);
  }
  const out: Record<string, TaskSpend> = {};
  for (const task of [...byTask.keys()].sort()) {
    const stats = byTask.get(task);
    if (!stats) continue;
    out[task] = {
      ...stats,
      costUsd: roundUsd(stats.costUsd),
      cacheRatio: stats.inputTokens > 0 ? roundRatio(stats.cachedInputTokens / stats.inputTokens) : 0,
    };
  }
  return out;
}
