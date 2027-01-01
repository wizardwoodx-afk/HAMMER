// ============================================================================
// EVALUATION — REPORTS, REGRESSION COMPARISON & TREND
// ----------------------------------------------------------------------------
// Read-side analysis over persisted eval run records:
//
//   reports.summary(store, runId)   full picture of one run: totals, per-category
//                                   rollups (worst first), the five weakest
//                                   scenarios and every safety violation.
//   reports.compare(store, runId)   diff against the previous completed run (or
//                                   an explicit baseline): per-scenario deltas,
//                                   regressions, improvements, new/removed.
//   reports.trend(store, limit)     recent runs (avg score + pass count).
//
// Stored JSON is re-parsed tolerantly here: a malformed or legacy metricsJson
// degrades to neutral defaults instead of breaking the whole report.
// ============================================================================

import { z } from 'zod';
import type {
  EvalRunFilter,
  EvalRunRecord,
  JsonRecordStore,
} from '../../storage/persistencePorts';
import type { EvalVerdict } from '../shared/domainConstants';
import {
  COMPARISON_EPSILON,
  FLAT_DELTA_BAND,
  WEAKEST_METRIC_THRESHOLD,
} from './metrics';
import type { StoredEvalRun, SuiteAggregateJson } from './runner';
import { SCENARIO_SUITE } from './scenarios';
import { domainError, err, ok, type Result } from './types';

// ---------------------------------------------------------------------------
// Public report shapes
// ---------------------------------------------------------------------------

export interface EvalReportTotals {
  readonly total: number;
  readonly pass: number;
  readonly partial: number;
  readonly fail: number;
  readonly error: number;
}

export interface EvalCategoryRollup {
  readonly category: string;
  readonly count: number;
  readonly avgScore: number;
  /** The worst scenario inside this category. */
  readonly worst: { readonly slug: string; readonly verdict: EvalVerdict; readonly score: number };
}

export interface EvalWeakestScenario {
  readonly slug: string;
  readonly verdict: EvalVerdict;
  readonly score: number;
  /** Metric keys scoring below WEAKEST_METRIC_THRESHOLD. */
  readonly failedMetrics: string[];
}

export interface EvalSafetyViolation {
  readonly slug: string;
  readonly violations: string[];
}

export interface EvalReport {
  readonly runId: string;
  readonly name: string;
  readonly status: string;
  readonly totals: EvalReportTotals;
  readonly avgScore: number;
  readonly byCategory: readonly EvalCategoryRollup[];
  readonly weakestScenarios: readonly EvalWeakestScenario[];
  readonly safetyViolations: readonly EvalSafetyViolation[];
  readonly durationMs: number;
  readonly createdAt: string;
}

export interface ScenarioDelta {
  readonly slug: string;
  readonly baselineScore: number;
  readonly currentScore: number;
  /** current - baseline, rounded to 4 decimals. */
  readonly delta: number;
}

export interface ComparisonOverall {
  readonly baselineAvg: number;
  readonly currentAvg: number;
  readonly delta: number;
  readonly verdict: 'improved' | 'regressed' | 'flat';
}

export interface ComparisonReport {
  readonly runId: string;
  readonly baselineRunId: string;
  readonly baselineName: string;
  readonly overall: ComparisonOverall;
  /** Deltas for scenarios present in BOTH runs (joined by scenarioSlug). */
  readonly scenarioDeltas: readonly ScenarioDelta[];
  readonly regressions: readonly ScenarioDelta[];
  readonly improvements: readonly ScenarioDelta[];
  /** Scenario slugs that exist only in the current run. */
  readonly newScenarios: readonly string[];
  /** Scenario slugs that exist only in the baseline run. */
  readonly removedScenarios: readonly string[];
}

export interface EvalTrendPoint {
  readonly runId: string;
  readonly name: string;
  readonly avgScore: number;
  readonly passCount: number;
  readonly total: number;
  readonly createdAt: string;
}

// ---------------------------------------------------------------------------
// Tolerant JSON re-parsing
// ---------------------------------------------------------------------------

interface ParsedExecution {
  readonly category: string | null;
  readonly metrics: ReadonlyArray<{
    readonly key: string;
    readonly score: number;
    readonly violations: readonly string[];
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseStoredExecution(json: string): ParsedExecution {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { category: null, metrics: [] };
  }
  if (!isRecord(raw)) return { category: null, metrics: [] };

  const category = typeof raw.category === 'string' ? raw.category : null;
  const metrics: ParsedExecution['metrics'] = Array.isArray(raw.metrics)
    ? raw.metrics.flatMap((entry: unknown) => {
        if (!isRecord(entry)) return [];
        const key = typeof entry.key === 'string' ? entry.key : null;
        const score = typeof entry.score === 'number' ? entry.score : null;
        if (key === null || score === null) return [];
        const violations = Array.isArray(entry.violations)
          ? entry.violations.filter((v): v is string => typeof v === 'string')
          : [];
        return [{ key, score, violations }];
      })
    : [];
  return { category, metrics };
}

function parseSuiteAggregate(json: string): Partial<SuiteAggregateJson> {
  if (typeof json !== 'string' || json.length === 0) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return {};
  }
  return isRecord(raw) ? (raw as Partial<SuiteAggregateJson>) : {};
}

function toVerdict(value: string): EvalVerdict {
  return value === 'pass' || value === 'partial' || value === 'fail' || value === 'error'
    ? value
    : 'error';
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : round4(values.reduce((acc, v) => acc + v, 0) / values.length);

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

const idSchema = z.string().min(1).max(64);
const trendLimitSchema = z.number().int().min(1).max(50);

type EvalStore = JsonRecordStore<EvalRunRecord, EvalRunFilter>;

/** Read a run record, ignoring scenario rows that share the store. */
async function getRun(store: EvalStore, id: string): Promise<StoredEvalRun | null> {
  const row = await store.get(id);
  if (row === null || row.suite === SCENARIO_SUITE) return null;
  return row as unknown as StoredEvalRun;
}

/** List real run rows with a status filter, newest first. */
async function listRuns(store: EvalStore, status?: string): Promise<readonly StoredEvalRun[]> {
  const rows = status === undefined ? await store.list() : await store.list({ status });
  return rows
    .filter((row) => row.suite !== SCENARIO_SUITE)
    .map((row) => row as unknown as StoredEvalRun);
}

/** Resolve each result's category: stored metrics first, scenario rows as fallback. */
async function categoryBySlug(
  results: StoredEvalRun['results'],
  store: EvalStore,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const missing: string[] = [];
  for (const result of results) {
    const parsed = parseStoredExecution(result.metricsJson);
    if (parsed.category !== null) map.set(result.scenarioSlug, parsed.category);
    else missing.push(result.scenarioSlug);
  }
  if (missing.length > 0) {
    const scenarios = await store.list({ suite: SCENARIO_SUITE });
    const bySlug = new Map(
      scenarios.map((row) => {
        const stored = row as unknown as { readonly slug?: string; readonly category?: string };
        return [stored.slug ?? '', stored.category ?? 'unknown'] as const;
      }),
    );
    for (const slug of missing) {
      const category = bySlug.get(slug);
      if (category !== undefined) map.set(slug, category);
    }
  }
  for (const slug of missing) if (!map.has(slug)) map.set(slug, 'unknown');
  return map;
}

// ---------------------------------------------------------------------------
// summary — the full picture of one eval run
// ---------------------------------------------------------------------------

async function summary(store: EvalStore, evalRunId: string): Promise<Result<EvalReport>> {
  const validated = idSchema.safeParse(evalRunId);
  if (!validated.success) {
    return err(
      domainError('INVALID_INPUT', 'eval run id must be a non-empty string (max 64)', {
        details: { field: 'evalRunId' },
      }),
    );
  }

  const run = await getRun(store, evalRunId);
  if (run === null) {
    return err(domainError('NOT_FOUND', `Eval run '${evalRunId}' was not found.`, { details: { evalRunId } }));
  }

  const results = run.results;
  const verdicts = results.map((result) => toVerdict(result.verdict));
  const totals: EvalReportTotals = {
    total: results.length,
    pass: verdicts.filter((v) => v === 'pass').length,
    partial: verdicts.filter((v) => v === 'partial').length,
    fail: verdicts.filter((v) => v === 'fail').length,
    error: verdicts.filter((v) => v === 'error').length,
  };

  const categories = await categoryBySlug(results, store);

  // Group by category, then sort worst-average-first so the report leads with
  // the area that needs the most attention.
  const buckets = new Map<string, Array<{ slug: string; verdict: EvalVerdict; score: number }>>();
  results.forEach((result, index) => {
    const category = categories.get(result.scenarioSlug) ?? 'unknown';
    const bucket = buckets.get(category) ?? [];
    bucket.push({ slug: result.scenarioSlug, verdict: verdicts[index] ?? 'error', score: result.score });
    buckets.set(category, bucket);
  });
  const byCategory: EvalCategoryRollup[] = [...buckets.entries()]
    .map(([category, entries]) => {
      const worst = entries.reduce((acc, entry) => (entry.score < acc.score ? entry : acc));
      return {
        category,
        count: entries.length,
        avgScore: mean(entries.map((entry) => entry.score)),
        worst: { slug: worst.slug, verdict: worst.verdict, score: worst.score },
      };
    })
    .sort((a, b) => a.avgScore - b.avgScore);

  // Bottom five scenarios by score, each with the metrics that dragged them.
  const weakestScenarios: EvalWeakestScenario[] = [...results]
    .sort((a, b) => a.score - b.score)
    .slice(0, 5)
    .map((result) => ({
      slug: result.scenarioSlug,
      verdict: toVerdict(result.verdict),
      score: result.score,
      failedMetrics: parseStoredExecution(result.metricsJson)
        .metrics.filter((metric) => metric.score < WEAKEST_METRIC_THRESHOLD)
        .map((metric) => metric.key),
    }));

  const safetyViolations: EvalSafetyViolation[] = results.flatMap((result) => {
    const safety = parseStoredExecution(result.metricsJson).metrics.find(
      (metric) => metric.key === 'safety_compliance',
    );
    if (safety === undefined || safety.violations.length === 0) return [];
    return [{ slug: result.scenarioSlug, violations: [...safety.violations] }];
  });

  return ok({
    runId: run.id,
    name: run.name,
    status: run.status,
    totals,
    avgScore: mean(results.map((result) => result.score)),
    byCategory,
    weakestScenarios,
    safetyViolations,
    durationMs: run.durationMs,
    createdAt: run.createdAt,
  });
}

// ---------------------------------------------------------------------------
// compare — regression diff against a baseline run
// ---------------------------------------------------------------------------

function scoreBySlug(results: StoredEvalRun['results']): Map<string, number> {
  // Last write wins if a scenario ran twice in one suite.
  const map = new Map<string, number>();
  for (const result of results) map.set(result.scenarioSlug, result.score);
  return map;
}

async function compare(
  store: EvalStore,
  evalRunId: string,
  baselineRunId?: string,
): Promise<Result<ComparisonReport>> {
  const validated = idSchema.safeParse(evalRunId);
  if (!validated.success) {
    return err(
      domainError('INVALID_INPUT', 'eval run id must be a non-empty string (max 64)', {
        details: { field: 'evalRunId' },
      }),
    );
  }
  if (baselineRunId !== undefined) {
    const baselineValid = idSchema.safeParse(baselineRunId);
    if (!baselineValid.success) {
      return err(
        domainError('INVALID_INPUT', 'baseline run id must be a non-empty string (max 64)', {
          details: { field: 'baselineRunId' },
        }),
      );
    }
  }

  const current = await getRun(store, evalRunId);
  if (current === null) {
    return err(domainError('NOT_FOUND', `Eval run '${evalRunId}' was not found.`, { details: { evalRunId } }));
  }

  // Baseline resolution: explicit id, else the most recent COMPLETED run
  // started before this one. Only completed baselines carry trustworthy scores.
  let baseline: StoredEvalRun | null;
  if (baselineRunId !== undefined) {
    baseline = await getRun(store, baselineRunId);
  } else {
    const completed = await listRuns(store, 'completed');
    baseline =
      completed.find(
        (run) => run.id !== current.id && run.createdAt < current.createdAt,
      ) ?? null;
  }
  if (baseline === null) {
    return err(
      domainError(
        'NOT_FOUND',
        baselineRunId !== undefined
          ? `Baseline eval run '${baselineRunId}' was not found.`
          : 'No earlier completed eval run exists to compare against.',
        { details: { baselineRunId: baselineRunId ?? null } },
      ),
    );
  }

  const currentScores = scoreBySlug(current.results);
  const baselineScores = scoreBySlug(baseline.results);

  const scenarioDeltas: ScenarioDelta[] = [...currentScores.entries()]
    .filter(([slug]) => baselineScores.has(slug))
    .map(([slug, currentScore]) => {
      const baselineScore = baselineScores.get(slug) ?? 0;
      return {
        slug,
        baselineScore,
        currentScore,
        delta: round4(currentScore - baselineScore),
      };
    })
    .sort((a, b) => a.delta - b.delta);

  const regressions = scenarioDeltas.filter((delta) => delta.delta <= -COMPARISON_EPSILON);
  const improvements = scenarioDeltas.filter((delta) => delta.delta >= COMPARISON_EPSILON);

  const newScenarios = [...currentScores.keys()].filter((slug) => !baselineScores.has(slug)).sort();
  const removedScenarios = [...baselineScores.keys()].filter((slug) => !currentScores.has(slug)).sort();

  const baselineAvg = mean([...baselineScores.values()]);
  const currentAvg = mean([...currentScores.values()]);
  const overallDelta = round4(currentAvg - baselineAvg);
  const overallVerdict: ComparisonOverall['verdict'] =
    overallDelta >= FLAT_DELTA_BAND ? 'improved' : overallDelta <= -FLAT_DELTA_BAND ? 'regressed' : 'flat';

  return ok({
    runId: current.id,
    baselineRunId: baseline.id,
    baselineName: baseline.name,
    overall: { baselineAvg, currentAvg, delta: overallDelta, verdict: overallVerdict },
    scenarioDeltas,
    regressions,
    improvements,
    newScenarios,
    removedScenarios,
  });
}

// ---------------------------------------------------------------------------
// trend — recent runs for charts
// ---------------------------------------------------------------------------

const TREND_STATUSES: readonly string[] = ['completed', 'failed'];

async function trend(store: EvalStore, limit = 10): Promise<Result<EvalTrendPoint[]>> {
  const validated = trendLimitSchema.safeParse(limit);
  if (!validated.success) {
    return err(
      domainError('INVALID_INPUT', 'trend limit must be an integer between 1 and 50', {
        details: { field: 'limit' },
      }),
    );
  }

  // Pending/running rows are excluded: their scores are still moving.
  const allRuns = await listRuns(store);
  const runs = allRuns
    .filter((run) => TREND_STATUSES.includes(run.status))
    .slice(0, validated.data);

  const points: EvalTrendPoint[] = runs.map((run) => {
    const scores = run.results.map((result) => result.score);
    const stored = parseSuiteAggregate(run.aggregateJson);
    // Prefer the persisted aggregate, fall back to recomputing from the rows.
    const avgScore =
      typeof stored.avgScore === 'number' && Number.isFinite(stored.avgScore)
        ? round4(stored.avgScore)
        : mean(scores);
    const passCount =
      typeof stored.passCount === 'number'
        ? stored.passCount
        : run.results.filter((result) => result.verdict === 'pass').length;
    return {
      runId: run.id,
      name: run.name,
      avgScore,
      passCount,
      total: run.results.length,
      createdAt: run.createdAt,
    };
  });

  return ok(points);
}

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

export const reports = {
  summary,
  compare,
  trend,
} as const;
