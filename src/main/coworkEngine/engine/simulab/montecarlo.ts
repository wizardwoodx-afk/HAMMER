// Monte Carlo batches. A sweep executes a deterministic seed range over one
// scenario and reduces the ensemble into per-metric summaries, an objective
// histogram, a convergence report and a mean-across-runs trajectory. No run
// count exceeds the module cap and no wall-clock value enters seed derivation.

import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { runScenario } from './engine';
import { seedFromString } from './rng';
import { scenarioHash, resolveObjective } from './scenario';
import { ConvergenceTracker, fin, histogram, summarizeAcrossRuns } from './stats';
import { SIM_LIMITS } from './types';
import type {
  ConvergenceReport, Histogram, MetricPoint, MetricStat, MetricSummary,
  MonteCarloResult, RngKind, RunStatus, ScenarioDefinition
} from './types';

export interface SimFailure { readonly code: string; readonly message: string }

function failure(code: string, message: string): SimFailure { return { code, message }; }

export interface MonteCarloRequest {
  readonly scenario: ScenarioDefinition;
  readonly runs: number;
  readonly baseSeed?: number;
  readonly overlay?: Readonly<Record<string, number>>;
  readonly policyOverlay?: Readonly<Record<string, number>>;
  readonly objectiveMetric?: string;
  readonly convergence?: { readonly deltaThreshold?: number; readonly windowSize?: number };
  readonly stopOnConvergence?: boolean;
  readonly histogramBuckets?: number;
  readonly captureSeries?: boolean;
  readonly rngKind?: RngKind;
  readonly now?: () => number;
  readonly shouldCancel?: () => boolean;
  readonly yieldEvery?: number;
}

function normalizeSeed(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) | 0 : 0;
}

export function deriveBatchBaseSeed(scenario: ScenarioDefinition): number {
  return seedFromString(`${scenario.name}:${scenarioHash(scenario)}:mc`);
}

export function metricStatTable(scenario: ScenarioDefinition): Map<string, MetricStat> {
  const table = new Map<string, MetricStat>();
  for (const metric of scenario.metrics ?? []) {
    table.set(metric.id, metric.stat ?? (metric.kind === 'cumulative' ? 'last' : 'mean'));
  }
  return table;
}

export async function runMonteCarlo(request: MonteCarloRequest): Promise<Result<MonteCarloResult, SimFailure>> {
  const binding = resolveObjective(request.scenario, request.objectiveMetric);
  if (binding === null) {
    return err(failure('sim.objective_missing', 'scenario declares no objective metric'));
  }
  const runs = Number.isFinite(request.runs)
    ? Math.max(1, Math.min(SIM_LIMITS.maxBatchRuns, Math.floor(request.runs)))
    : 1;
  const baseSeed = normalizeSeed(request.baseSeed ?? deriveBatchBaseSeed(request.scenario));
  const captureSeries = request.captureSeries !== false;
  const now = request.now ?? ((): number => 0);
  const startedAt = now();
  const windowSize = Math.max(2, Math.floor(request.convergence?.windowSize ?? 25));
  const threshold = Math.max(0, Math.min(1, request.convergence?.deltaThreshold ?? 0.01));
  const tracker = new ConvergenceTracker(windowSize, threshold);
  const metricStats = metricStatTable(request.scenario);
  const params = { ...(request.scenario.params ?? {}), ...(request.overlay ?? {}), ...(request.policyOverlay ?? {}) };

  const counts: Record<RunStatus, number> = { completed: 0, halted: 0, failed: 0, cancelled: 0 };
  const perRun: { readonly seed: number; readonly status: RunStatus; readonly objective: number }[] = [];
  const objectiveValues: number[] = [];
  const perMetricValues = new Map<string, number[]>();
  const seriesSums = new Map<number, Map<string, number>>();
  let executed = 0;
  let stoppedEarly = false;

  for (let index = 0; index < runs; index++) {
    if (request.shouldCancel?.() === true) { stoppedEarly = true; break; }
    const seed = normalizeSeed(baseSeed + index);
    const outcome = await runScenario(request.scenario, {
      seed, effectiveParams: params, captureSeries,
      ...(request.rngKind !== undefined ? { rngKind: request.rngKind } : {}),
      shouldCancel: request.shouldCancel,
      yieldEvery: request.yieldEvery,
      now
    });
    executed++;
    counts[outcome.status] = (counts[outcome.status] ?? 0) + 1;

    const objectiveSummary = outcome.metrics[binding.metricId];
    const objective = objectiveSummary !== undefined ? objectiveSummary[binding.stat] : 0;
    objectiveValues.push(objective);
    perRun.push({ seed, status: outcome.status, objective: fin(objective) });

    for (const [metricId, summary] of Object.entries(outcome.metrics)) {
      const stat = metricStats.get(metricId) ?? binding.stat;
      const value = summary[stat];
      let list = perMetricValues.get(metricId);
      if (list === undefined) { list = []; perMetricValues.set(metricId, list); }
      list.push(value);
    }

    if (captureSeries) {
      for (const [metricId, points] of Object.entries(outcome.series)) {
        for (const point of points) {
          let byMetric = seriesSums.get(point.tick);
          if (byMetric === undefined) { byMetric = new Map<string, number>(); seriesSums.set(point.tick, byMetric); }
          byMetric.set(metricId, (byMetric.get(metricId) ?? 0) + point.value);
        }
      }
    }

    if (tracker.push(objective) && request.stopOnConvergence === true) { stoppedEarly = true; break; }
  }

  const aggregate: Record<string, MetricSummary> = {};
  for (const [metricId, values] of perMetricValues) {
    const stat = metricStats.get(metricId) ?? binding.stat;
    const metric = (request.scenario.metrics ?? []).find((item) => item.id === metricId);
    aggregate[metricId] = summarizeAcrossRuns(metricId, metric?.kind ?? 'gauge', stat, values);
  }

  const histogramShape: Histogram | null = objectiveValues.length > 0
    ? {
        metricId: binding.metricId,
        ...histogram(objectiveValues, request.histogramBuckets ?? 24)
      }
    : null;

  const series: Record<string, readonly MetricPoint[]> = {};
  if (captureSeries && executed > 0) {
    const ticks = [...seriesSums.keys()].sort((a, b) => a - b);
    const stride = Math.max(1, Math.ceil(ticks.length / SIM_LIMITS.maxSeriesPoints));
    for (const tick of ticks) {
      if (tick % stride !== 0 && tick !== ticks[ticks.length - 1]) continue;
      for (const [metricId, total] of seriesSums.get(tick) ?? []) {
        const list = series[metricId] ?? (series[metricId] = [] as MetricPoint[]);
        (list as MetricPoint[]).push({ tick, value: fin(total / executed) });
      }
    }
  }

  const convergence: ConvergenceReport = tracker.report();
  return ok({
    requested: runs, executed, counts, aggregate,
    objectiveMetric: binding.metricId, objectiveStat: binding.stat,
    histogram: histogramShape, convergence, perRun, series,
    baseSeed, stoppedEarly, durationMs: Math.max(0, now() - startedAt)
  });
}
