// Policy evaluation. Variants are parameter overlays with optional constraint
// predicates, scored on a shared seed set. Pairwise comparisons use paired
// deltas over those seeds, and the recommendation is direction-aware with the
// weakest pairwise confidence as its evidence level.

import { err, ok } from '../shared/result';
import type { Result } from '../shared/result';
import { runScenario } from './engine';
import { compileExpression, evaluateExpression } from './expr';
import type { EvalScope, ExprAst } from './expr';
import { seedFromString } from './rng';
import { finalScope, resolveObjective, scenarioHash } from './scenario';
import { confidenceFromT, fin, pairedDeltas, pairedT, summarizeAcrossRuns, winCounts } from './stats';
import { SIM_LIMITS } from './types';
import type {
  MetricSummary, PairwisePolicyCompare, PolicyEvaluationReport,
  PolicyRecommendation, PolicyVariant, PolicyVariantOutcome, ScenarioDefinition
} from './types';
import type { SimFailure } from './montecarlo';

export interface CompiledConstraint {
  readonly expr: string;
  readonly ast: ExprAst;
}

export function compileConstraints(variants: readonly PolicyVariant[]): Result<Map<string, readonly CompiledConstraint[]>, SimFailure> {
  const compiled = new Map<string, CompiledConstraint[]>();
  for (const variant of variants) {
    const list: CompiledConstraint[] = [];
    for (const expression of variant.constraints ?? []) {
      try {
        list.push({ expr: expression, ast: compileExpression(expression, SIM_LIMITS.maxExpressionLength) });
      } catch (error) {
        return err({
          code: 'sim.invalid_request',
          message: `constraint "${expression}" on variant "${variant.id}": ${error instanceof Error ? error.message : String(error)}`
        });
      }
    }
    compiled.set(variant.id, list);
  }
  return ok(compiled);
}

function numericSummaries(summaries: Readonly<Record<string, MetricSummary>>): Record<string, Record<string, number>> {
  const output: Record<string, Record<string, number>> = {};
  for (const [id, summary] of Object.entries(summaries)) {
    output[id] = {
      count: summary.count, mean: summary.mean, median: summary.median,
      stddev: summary.stddev, min: summary.min, max: summary.max,
      p5: summary.p5, p50: summary.p50, p95: summary.p95,
      first: summary.first, last: summary.last, integral: summary.integral,
      rollingMean: summary.rollingMean ?? 0
    };
  }
  return output;
}

function constraintScope(
  definition: ScenarioDefinition, finalState: import('./types').EntityStateSnapshot,
  params: Readonly<Record<string, number>>, summaries: Readonly<Record<string, MetricSummary>>,
  objective: number, seed: number, ticks: number, status: string
): EvalScope {
  const base = finalScope(definition, finalState, params, numericSummaries(summaries));
  return {
    root: { ...base.root, objective: fin(objective), seed, ticks, status: status === 'completed' || status === 'halted' ? 1 : 0 },
    params
  };
}

export interface PolicyEvaluationRequest {
  readonly scenario: ScenarioDefinition;
  readonly variants: readonly PolicyVariant[];
  readonly seeds: number;
  readonly seedList?: readonly number[];
  readonly overlay?: Readonly<Record<string, number>>;
  readonly objectiveMetric?: string;
  readonly now?: () => number;
  readonly shouldCancel?: () => boolean;
}

export function recommendVariant(
  outcomes: readonly PolicyVariantOutcome[],
  pairwise: readonly PairwisePolicyCompare[],
  direction: 'maximize' | 'minimize',
  seedCount: number
): PolicyRecommendation {
  const caveats: string[] = [];
  const feasible = outcomes.filter((outcome) => outcome.feasible);
  if (feasible.length === 0) {
    return {
      variantId: null, name: null, confidence: 0,
      rationale: outcomes.length === 0 ? 'no variants were evaluated' : 'no feasible variant: all variants violated constraints or dropped runs',
      caveats: outcomes.map((outcome) => `variant "${outcome.variantId}" is infeasible`)
    };
  }

  const better = direction === 'maximize' ? (a: number, b: number): boolean => a > b : (a: number, b: number): boolean => a < b;
  let winner = feasible[0];
  for (const candidate of feasible) {
    if (better(candidate.objective.last, winner.objective.last)) winner = candidate;
  }
  let confidence = 0.5;
  if (feasible.length === 1) {
    caveats.push('single feasible variant — recommendation rests on feasibility, not comparative evidence');
  } else {
    const relevant = pairwise.filter((pair) => pair.a === winner.variantId || pair.b === winner.variantId);
    confidence = relevant.length > 0 ? Math.min(...relevant.map((pair) => pair.confidence)) : 0;
  }

  const runnerUp = feasible
    .filter((outcome) => outcome.variantId !== winner.variantId)
    .sort((a, b) => direction === 'maximize' ? b.objective.last - a.objective.last : a.objective.last - b.objective.last)[0];
  const margin = runnerUp !== undefined
    ? (direction === 'maximize' ? winner.objective.last - runnerUp.objective.last : runnerUp.objective.last - winner.objective.last)
    : 0;
  const rationale = `variant "${winner.variantId}" ${direction}s the ${winner.objective.stat} objective to ${fin(winner.objective.last)}` +
    (runnerUp !== undefined ? ` over "${runnerUp.variantId}" by ${fin(margin)} across ${seedCount} shared seeds` : ` across ${seedCount} shared seeds`);
  if (seedCount < 10) caveats.push(`only ${seedCount} seeds per variant — paired deltas are noisy below n=10`);
  if (runnerUp !== undefined && margin === 0) caveats.push('top two variants tie on the objective');

  return { variantId: winner.variantId, name: winner.name, confidence: fin(confidence), rationale, caveats };
}

export async function evaluatePolicy(request: PolicyEvaluationRequest): Promise<Result<PolicyEvaluationReport, SimFailure>> {
  if (!Array.isArray(request.variants) || request.variants.length === 0) {
    return err({ code: 'sim.invalid_request', message: 'no variants to evaluate' });
  }
  if (request.variants.length > SIM_LIMITS.maxPolicyVariants) {
    return err({ code: 'sim.invalid_request', message: `at most ${SIM_LIMITS.maxPolicyVariants} variants are supported` });
  }
  const binding = resolveObjective(request.scenario, request.objectiveMetric);
  if (binding === null) return err({ code: 'sim.objective_missing', message: 'scenario declares no objective metric' });
  const compiled = compileConstraints(request.variants);
  if (!compiled.ok) return compiled;

  const seedCount = Math.max(1, Math.min(SIM_LIMITS.maxSweepSeeds, Math.floor(request.seeds)));
  const seeds = request.seedList !== undefined
    ? request.seedList.slice(0, SIM_LIMITS.maxSweepSeeds).map((seed) => Math.trunc(seed) | 0)
    : Array.from({ length: seedCount }, (_, index) => seedFromString(`${scenarioHash(request.scenario)}:policy:${index}`));
  if (seeds.length === 0) return err({ code: 'sim.invalid_request', message: 'seed list must not be empty' });

  const now = request.now ?? ((): number => 0);
  const startedAt = now();
  const objectiveValues = new Map<string, number[]>();
  const passCounts = new Map<string, number[]>();
  let runsExecuted = 0;

  outer:
  for (const variant of request.variants) {
    const values: number[] = [];
    objectiveValues.set(variant.id, values);
    const constraints = compiled.value.get(variant.id) ?? [];
    const counters = constraints.map(() => 0);
    passCounts.set(variant.id, counters);
    const params = {
      ...(request.scenario.params ?? {}), ...(request.overlay ?? {}), ...variant.overlay
    };
    for (const seed of seeds) {
      if (request.shouldCancel?.() === true) break outer;
      const outcome = await runScenario(request.scenario, { seed, effectiveParams: params, captureSeries: false, now });
      const summary = outcome.metrics[binding.metricId];
      const objective = summary !== undefined ? summary[binding.stat] : 0;
      values.push(objective);
      runsExecuted++;
      const scope = constraintScope(
        request.scenario, outcome.finalState, params, outcome.metrics,
        objective, seed, outcome.ticksExecuted, outcome.status
      );
      for (let index = 0; index < constraints.length; index++) {
        try {
          if (evaluateExpression(constraints[index].ast, scope) !== 0) counters[index]++;
        } catch {
          // A predicate that throws on live state counts as a failed constraint.
        }
      }
    }
  }

  const outcomes: PolicyVariantOutcome[] = request.variants.map((variant) => {
    const values = objectiveValues.get(variant.id) ?? [];
    const counters = passCounts.get(variant.id) ?? [];
    const constraints = compiled.value.get(variant.id) ?? [];
    const rows = constraints.map((constraint, index) => ({
      expr: constraint.expr,
      passRate: values.length > 0 ? fin(counters[index] / values.length) : 0,
      passed: values.length > 0 && counters[index] === values.length
    }));
    return {
      variantId: variant.id, name: variant.name, overlay: { ...variant.overlay },
      objective: summarizeAcrossRuns(binding.metricId, binding.kind, binding.stat, values),
      constraints: rows, feasible: values.length === seeds.length && rows.every((row) => row.passed),
      runs: values.length
    };
  });

  const pairwise: PairwisePolicyCompare[] = [];
  for (let i = 0; i < request.variants.length; i++) {
    for (let j = i + 1; j < request.variants.length; j++) {
      const a = objectiveValues.get(request.variants[i].id) ?? [];
      const b = objectiveValues.get(request.variants[j].id) ?? [];
      const deltas = pairedDeltas(a, b);
      const test = pairedT(deltas);
      const wins = winCounts(a, b);
      pairwise.push({
        a: request.variants[i].id, b: request.variants[j].id,
        pairedDeltaMean: fin(test.mean), pairedDeltaStddev: fin(test.stddev),
        winsA: wins.winsA, winsB: wins.winsB, ties: wins.ties,
        tScore: test.t, confidence: confidenceFromT(test.t, test.n)
      });
    }
  }

  return ok({
    objectiveMetric: binding.metricId, variants: outcomes, pairwise,
    recommendation: recommendVariant(outcomes, pairwise, binding.direction, seeds.length),
    seeds: seeds.length, runsExecuted, durationMs: Math.max(0, now() - startedAt)
  });
}
