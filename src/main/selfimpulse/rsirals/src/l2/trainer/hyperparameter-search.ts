/**
 * Offline hyperparameter search over AdvantageConfig / DPO-config spaces:
 * deterministic seeded random search with a pluggable objective (e.g. eval
 * success rate − λ·KL drift), top-k selection, and parameter-importance
 * reporting via variance decomposition (fANOVA-lite: per-hyperparameter
 * between-group variance share). Papers: Bergstra & Bengio 2012 (random
 * search); SAGE trains with fixed GRPO settings, this module enables sweeps.
 */
import type { AdvantageConfig, AdvantageVariant } from '../types.js';
import { AdvantageError } from '../errors.js';

export interface SearchSpace {
  readonly variants: readonly AdvantageVariant[];
  readonly stdEpsilon: readonly number[];
  readonly discountGamma: readonly number[];
  readonly lengthNormExponent: readonly number[];
  readonly klCoefficient: readonly number[];
  readonly klEpsilon: readonly number[];
}

export const DEFAULT_SEARCH_SPACE: SearchSpace = {
  variants: ['grpo', 'leave-one-out', 'grpo-std-norm', 'length-normalized', 'multi-turn-discounted', 'multi-turn-trailing'],
  stdEpsilon: [1e-4, 1e-3, 1e-2],
  discountGamma: [0.9, 0.95, 0.99],
  lengthNormExponent: [0, 0.5, 1],
  klCoefficient: [0, 0.01, 0.05, 0.1],
  klEpsilon: [1e-6, 1e-4],
};

export interface SearchPoint {
  readonly trialId: number;
  readonly config: AdvantageConfig;
}

export interface TrialResult {
  readonly point: SearchPoint;
  readonly objective: number;
  /** Extra metrics the objective surfaced (KL drift, tokens, …). */
  readonly diagnostics: Readonly<Record<string, number>>;
}

export interface SearchConfig {
  readonly trials: number;
  readonly seed: number;
  /** Keep the top-k configs (by objective) in the result. */
  readonly topK: number;
}

export const DEFAULT_SEARCH_CONFIG: SearchConfig = { trials: 24, seed: 0, topK: 5 };

/** Deterministic seeded uniform draw over a discrete list. */
function pick<T>(xs: readonly T[], rng: () => number): T {
  if (xs.length === 0) throw new AdvantageError('search space list is empty');
  return xs[Math.floor(rng() * xs.length)];
}

function lcg(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

/** Samples `trials` distinct-ish points from the space (seeded). */
export function samplePoints(space: SearchSpace, cfg: SearchConfig): SearchPoint[] {
  const rng = lcg(cfg.seed);
  const points: SearchPoint[] = [];
  const seen = new Set<string>();
  let attempts = 0;
  while (points.length < cfg.trials && attempts < cfg.trials * 20) {
    attempts += 1;
    const config: AdvantageConfig = {
      variant: pick(space.variants, rng),
      stdEpsilon: pick(space.stdEpsilon, rng),
      discountGamma: pick(space.discountGamma, rng),
      lengthNormExponent: pick(space.lengthNormExponent, rng),
      klCoefficient: pick(space.klCoefficient, rng),
      klEpsilon: pick(space.klEpsilon, rng),
    };
    const key = JSON.stringify(config);
    if (seen.has(key)) continue;
    seen.add(key);
    points.push({ trialId: points.length, config });
  }
  return points;
}

export interface SearchOutcome {
  readonly trials: readonly TrialResult[];
  readonly best: TrialResult;
  readonly topK: readonly TrialResult[];
  /** Per-hyperparameter importance: share of objective variance explained. */
  readonly importance: Readonly<Record<string, number>>;
}

function variance(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
}

/**
 * Importance via between-group variance share: for each hyperparameter, group
 * trials by value and compute Σ_g n_g·(μ_g − μ)² / Σ trials (total SS ratio).
 */
export function importanceReport(trials: readonly TrialResult[], space: SearchSpace): Record<string, number> {
  const objectives = trials.map((t) => t.objective);
  const totalVar = variance(objectives);
  if (totalVar === 0) return {};
  const fields: readonly { name: string; get: (c: AdvantageConfig) => string | number }[] = [
    { name: 'variant', get: (c) => c.variant },
    { name: 'stdEpsilon', get: (c) => c.stdEpsilon },
    { name: 'discountGamma', get: (c) => c.discountGamma },
    { name: 'lengthNormExponent', get: (c) => c.lengthNormExponent },
    { name: 'klCoefficient', get: (c) => c.klCoefficient },
    { name: 'klEpsilon', get: (c) => c.klEpsilon },
  ];
  const report: Record<string, number> = {};
  const allGroups = trials.map((t) => t.point.config);
  const mean = objectives.reduce((a, b) => a + b, 0) / objectives.length;
  for (const field of fields) {
    const groups = new Map<string | number, number[]>();
    trials.forEach((t, i) => {
      const key = field.get(allGroups[i]);
      const bucket = groups.get(key);
      if (bucket === undefined) groups.set(key, [t.objective]);
      else bucket.push(t.objective);
    });
    const between = space.variants.length >= 0
      ? [...groups.values()].reduce((acc, objs) => acc + objs.length * (objs.reduce((a, b) => a + b, 0) / objs.length - mean) ** 2, 0) / trials.length
      : 0;
    report[field.name] = between / totalVar;
  }
  return report;
}

export type ObjectiveFn = (config: AdvantageConfig) => Promise<{ objective: number; diagnostics?: Record<string, number> }>;

/**
 * Runs seeded random search. The objective receives one config per trial and
 * must be deterministic for reproducibility (the caller owns eval seeding).
 */
export async function runHyperparameterSearch(
  objective: ObjectiveFn,
  space: SearchSpace = DEFAULT_SEARCH_SPACE,
  cfg: Partial<SearchConfig> = {},
): Promise<SearchOutcome> {
  const config = { ...DEFAULT_SEARCH_CONFIG, ...cfg };
  const points = samplePoints(space, config);
  const trials: TrialResult[] = [];
  for (const point of points) {
    const result = await objective(point.config);
    trials.push({ point, objective: result.objective, diagnostics: result.diagnostics ?? {} });
  }
  if (trials.length === 0) throw new AdvantageError('hyperparameter search produced no trials');
  const sorted = [...trials].sort((a, b) => b.objective - a.objective);
  return {
    trials,
    best: sorted[0],
    topK: sorted.slice(0, Math.max(1, config.topK)),
    importance: importanceReport(trials, space),
  };
}
