// Parameter sensitivity. Every arm runs the same paired seed list, so arm
// differences measure the swept parameter rather than seed variation. The
// report contains a tornado ranking and, for sobol-lite, a two-level
// first-order estimator plus both-high interaction hints.

import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { runScenario } from './engine';
import { seedFromString } from './rng';
import { resolveObjective, scenarioHash } from './scenario';
import { fin, mean, stddev, variance } from './stats';
import { SIM_LIMITS } from './types';
import type {
  InteractionHint, SensitivityParameter, SensitivityReport, SobolLiteIndex,
  TornadoBar
} from './types';
import type { SimFailure } from './montecarlo';

export interface SweepArm {
  readonly key: string;
  readonly overlay: Readonly<Record<string, number>>;
  readonly param: string | null;
  readonly level: 'low' | 'high' | 'both' | null;
}

export function buildSweepDesign(
  parameters: readonly SensitivityParameter[],
  baseOverlay: Readonly<Record<string, number>>,
  mode: 'oat' | 'sobol-lite',
  includeInteractions = false
): { readonly arms: readonly SweepArm[]; readonly runCount: number } {
  const arms: SweepArm[] = [{ key: 'baseline', overlay: { ...baseOverlay }, param: null, level: null }];
  for (const parameter of parameters) {
    arms.push({ key: `${parameter.name}=low`, overlay: { ...baseOverlay, [parameter.name]: parameter.low }, param: parameter.name, level: 'low' });
    arms.push({ key: `${parameter.name}=high`, overlay: { ...baseOverlay, [parameter.name]: parameter.high }, param: parameter.name, level: 'high' });
  }
  if (includeInteractions && mode === 'sobol-lite') {
    for (let i = 0; i < parameters.length; i++) {
      for (let j = i + 1; j < parameters.length; j++) {
        const a = parameters[i];
        const b = parameters[j];
        arms.push({
          key: `${a.name}+${b.name}=high`,
          overlay: { ...baseOverlay, [a.name]: a.high, [b.name]: b.high },
          param: `${a.name}+${b.name}`, level: 'both'
        });
      }
    }
  }
  return { arms, runCount: arms.length };
}

export interface SensitivityRequest {
  readonly scenario: import('./types').ScenarioDefinition;
  readonly parameters: readonly SensitivityParameter[];
  readonly mode: 'oat' | 'sobol-lite';
  readonly seeds: number;
  readonly seedList?: readonly number[];
  readonly overlay?: Readonly<Record<string, number>>;
  readonly policyOverlay?: Readonly<Record<string, number>>;
  readonly objectiveMetric?: string;
  readonly includeInteractions?: boolean;
  readonly rngKind?: import('./types').RngKind;
  readonly now?: () => number;
  readonly shouldCancel?: () => boolean;
}

function arcElasticity(parameter: SensitivityParameter, lowMean: number, highMean: number): number | null {
  const deltaParam = parameter.high - parameter.low;
  const meanParam = (parameter.high + parameter.low) / 2;
  const deltaOutput = highMean - lowMean;
  const meanOutput = (highMean + lowMean) / 2;
  if (deltaParam === 0 || meanParam === 0 || meanOutput === 0) return null;
  return (deltaOutput / meanOutput) / (deltaParam / meanParam);
}

export async function runSensitivity(request: SensitivityRequest): Promise<Result<SensitivityReport, SimFailure>> {
  if (!Array.isArray(request.parameters) || request.parameters.length === 0) {
    return err({ code: 'sim.invalid_request', message: 'at least one sensitivity parameter is required' });
  }
  if (request.parameters.length > SIM_LIMITS.maxSensitivityParams) {
    return err({ code: 'sim.invalid_request', message: `at most ${SIM_LIMITS.maxSensitivityParams} parameters are supported` });
  }
  if (request.mode === 'sobol-lite' && request.parameters.length < 2) {
    return err({ code: 'sim.invalid_request', message: 'sobol-lite mode requires at least 2 parameters' });
  }
  const binding = resolveObjective(request.scenario, request.objectiveMetric);
  if (binding === null) return err({ code: 'sim.objective_missing', message: 'scenario declares no objective metric' });

  const seedCount = Math.max(1, Math.min(SIM_LIMITS.maxSweepSeeds, Math.floor(request.seeds)));
  const seeds = request.seedList !== undefined
    ? request.seedList.slice(0, SIM_LIMITS.maxSweepSeeds).map((seed) => Math.trunc(seed) | 0)
    : Array.from({ length: seedCount }, (_, index) => seedFromString(`${scenarioHash(request.scenario)}:sens:${index}`));
  if (seeds.length === 0) return err({ code: 'sim.invalid_request', message: 'seed list must not be empty' });

  const baseOverlay = { ...(request.overlay ?? {}), ...(request.policyOverlay ?? {}) };
  const design = buildSweepDesign(request.parameters, baseOverlay, request.mode, request.includeInteractions);
  if (design.arms.length * seeds.length > SIM_LIMITS.maxBatchRuns) {
    return err({ code: 'sim.invalid_request', message: 'sweep would exceed the run cap' });
  }
  const now = request.now ?? ((): number => 0);
  const startedAt = now();
  const armValues = new Map<string, number[]>();
  let runsExecuted = 0;

  outer:
  for (const arm of design.arms) {
    const values: number[] = [];
    armValues.set(arm.key, values);
    for (const seed of seeds) {
      if (request.shouldCancel?.() === true) break outer;
      const outcome = await runScenario(request.scenario, {
        seed, effectiveParams: arm.overlay, captureSeries: false,
        ...(request.rngKind !== undefined ? { rngKind: request.rngKind } : {}), now
      });
      const summary = outcome.metrics[binding.metricId];
      values.push(summary !== undefined ? summary[binding.stat] : 0);
      runsExecuted++;
    }
  }

  const baseline = armValues.get('baseline') ?? [];
  const baselineMean = mean(baseline);
  const lowMeans = new Map<string, number>();
  const highMeans = new Map<string, number>();
  for (const parameter of request.parameters) {
    lowMeans.set(parameter.name, mean(armValues.get(`${parameter.name}=low`) ?? []));
    highMeans.set(parameter.name, mean(armValues.get(`${parameter.name}=high`) ?? []));
  }

  const maxAbsSwing = Math.max(...request.parameters.map((parameter) =>
    Math.abs((highMeans.get(parameter.name) ?? 0) - (lowMeans.get(parameter.name) ?? 0))), 0);
  const tornado: TornadoBar[] = request.parameters.map((parameter) => {
    const lowMean = lowMeans.get(parameter.name) ?? 0;
    const highMean = highMeans.get(parameter.name) ?? 0;
    const swing = highMean - lowMean;
    return {
      param: parameter.name, low: parameter.low, high: parameter.high,
      lowMean: fin(lowMean), highMean: fin(highMean), swing: fin(swing),
      influence: maxAbsSwing > 0 ? fin(Math.abs(swing) / maxAbsSwing) : 0,
      elasticity: (() => { const value = arcElasticity(parameter, lowMean, highMean); return value === null ? null : fin(value); })(),
      rank: 0
    };
  }).sort((a, b) => Math.abs(b.swing) - Math.abs(a.swing)).map((bar, index) => ({ ...bar, rank: index + 1 }));

  let sobol: readonly SobolLiteIndex[] | null = null;
  if (request.mode === 'sobol-lite') {
    const all = [...armValues.values()].flat();
    const totalVariance = variance(all);
    const globalMean = mean(all);
    const raw = request.parameters.map((parameter) => {
      const lowMean = lowMeans.get(parameter.name) ?? 0;
      const highMean = highMeans.get(parameter.name) ?? 0;
      const conditionalVariance = ((lowMean - globalMean) ** 2 + (highMean - globalMean) ** 2) / 2;
      return { param: parameter.name, firstOrder: totalVariance > 1e-12 ? fin(conditionalVariance / totalVariance) : 0 };
    });
    const maxIndex = Math.max(...raw.map((entry) => entry.firstOrder), 0);
    sobol = raw.sort((a, b) => b.firstOrder - a.firstOrder).map((entry, index) => ({
      param: entry.param, firstOrder: entry.firstOrder,
      normalized: maxIndex > 0 ? fin(entry.firstOrder / maxIndex) : 0, rank: index + 1
    }));
  }

  let interactions: readonly InteractionHint[] | null = null;
  if (request.includeInteractions === true && request.mode === 'sobol-lite' && request.parameters.length >= 2) {
    const hints: InteractionHint[] = [];
    for (let i = 0; i < request.parameters.length; i++) {
      for (let j = i + 1; j < request.parameters.length; j++) {
        const a = request.parameters[i];
        const b = request.parameters[j];
        const observed = mean(armValues.get(`${a.name}+${b.name}=high`) ?? []);
        const additive = (highMeans.get(a.name) ?? 0) + (highMeans.get(b.name) ?? 0) - baselineMean;
        const lift = observed - additive;
        const swingA = Math.abs((highMeans.get(a.name) ?? 0) - (lowMeans.get(a.name) ?? 0));
        const swingB = Math.abs((highMeans.get(b.name) ?? 0) - (lowMeans.get(b.name) ?? 0));
        const bigger = Math.max(swingA, swingB);
        hints.push({
          a: a.name, b: b.name,
          additiveExpected: fin(additive), observed: fin(observed), lift: fin(lift),
          interacts: bigger > 0 && Math.abs(lift) > bigger / 2
        });
      }
    }
    interactions = hints;
  }

  return ok({
    mode: request.mode, objectiveMetric: binding.metricId,
    baselineMean: fin(baselineMean), baselineStddev: fin(stddev(baseline)),
    seedCount: seeds.length, tornado, sobol, interactions, runsExecuted,
    estimator: request.mode === 'sobol-lite'
      ? 'two-level sobol-lite (Var(E[Y|Xi])/Var(Y), paired seeds)'
      : 'two-level OAT (paired seeds)',
    durationMs: Math.max(0, now() - startedAt)
  });
}
