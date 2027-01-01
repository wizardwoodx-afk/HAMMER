// Workflow analytics (MASS diagnostics): correlate role presence, template
// features and topology with evaluation outcomes across generations —
// answers "which structural features actually drive wins?" and feeds the
// next seeding round.

import type { ScoredGenome, WorkflowGenome } from '../types.js';
import { mean } from '../base.js';

export interface FeatureOutcomes {
  readonly feature: string;
  readonly withFeature: { readonly mean: number; readonly count: number };
  readonly withoutFeature: { readonly mean: number; readonly count: number };
  /** mean(with) - mean(without); positive = feature helps. */
  readonly lift: number;
}

export interface RoleContribution {
  readonly role: string;
  readonly prevalence: number; // fraction of genomes containing the role
  readonly meanScoreWhenPresent: number;
  readonly meanScoreWhenAbsent: number;
  readonly lift: number;
}

export interface WorkflowAnalytics {
  readonly genomes: number;
  readonly bestScore: number;
  readonly meanScore: number;
  readonly roleContributions: readonly RoleContribution[];
  readonly featureLifts: readonly FeatureOutcomes[];
  readonly bestStructuralTraits: readonly string[];
}

/** Analyze a population of scored genomes. */
export function analyzeWorkflowPopulation(scored: readonly ScoredGenome[]): WorkflowAnalytics {
  if (scored.length === 0) {
    return {
      genomes: 0,
      bestScore: 0,
      meanScore: 0,
      roleContributions: [],
      featureLifts: [],
      bestStructuralTraits: [],
    };
  }
  const scores = scored.map((s) => s.evaluation.score);
  const roleNames = collectRoleNames(scored.map((s) => s.genome));

  const roleContributions: RoleContribution[] = [...roleNames]
    .map((role) => {
      const withR = scored.filter((s) => s.genome.roles.some((r) => r.name === role));
      const withoutR = scored.filter((s) => !s.genome.roles.some((r) => r.name === role));
      const mWith = withR.length > 0 ? mean(withR.map((s) => s.evaluation.score)) : 0;
      const mWithout = withoutR.length > 0 ? mean(withoutR.map((s) => s.evaluation.score)) : 0;
      return {
        role,
        prevalence: withR.length / scored.length,
        meanScoreWhenPresent: mWith,
        meanScoreWhenAbsent: mWithout,
        lift: mWith - mWithout,
      };
    })
    .sort((a, b) => b.lift - a.lift);

  const featureLifts: FeatureOutcomes[] = [
    booleanFeature(scored, 'verifier-role', (g) => g.roles.some((r) => /critic|judge/i.test(r.name))),
    booleanFeature(scored, 'planner-role', (g) => g.roles.some((r) => /planner|manager/i.test(r.name))),
    booleanFeature(scored, 'high-temp-executor', (g) => g.roles.some((r) => (r.temperature ?? 0) >= 0.7)),
    booleanFeature(scored, 'multi-answer', (g) => g.answerRoles.length > 1),
    booleanFeature(scored, 'dense-edges', (g) => g.edges.length >= g.roles.length * 2),
    booleanFeature(scored, 'long-templates', (g) => mean(g.templates.map((t) => t.template.length)) > 120),
  ].sort((a, b) => b.lift - a.lift);

  const best = [...scored].sort((a, b) => b.fitness - a.fitness)[0]!;
  const bestStructuralTraits = describeTraits(best.genome);

  return {
    genomes: scored.length,
    bestScore: Math.max(...scores),
    meanScore: mean(scores),
    roleContributions,
    featureLifts,
    bestStructuralTraits,
  };
}

function booleanFeature(
  scored: readonly ScoredGenome[],
  feature: string,
  test: (g: WorkflowGenome) => boolean,
): FeatureOutcomes {
  const withF = scored.filter((s) => test(s.genome));
  const withoutF = scored.filter((s) => !test(s.genome));
  const mWith = withF.length > 0 ? mean(withF.map((s) => s.evaluation.score)) : 0;
  const mWithout = withoutF.length > 0 ? mean(withoutF.map((s) => s.evaluation.score)) : 0;
  return {
    feature,
    withFeature: { mean: mWith, count: withF.length },
    withoutFeature: { mean: mWithout, count: withoutF.length },
    lift: mWith - mWithout,
  };
}

function collectRoleNames(genomes: readonly WorkflowGenome[]): Set<string> {
  const names = new Set<string>();
  for (const g of genomes) for (const r of g.roles) names.add(r.name);
  return names;
}

function describeTraits(genome: WorkflowGenome): string[] {
  const traits: string[] = [];
  traits.push(`topology=${genome.topology}`);
  traits.push(`roles=${genome.roles.map((r) => r.name).join('+')}`);
  const avgTemp = mean(genome.roles.map((r) => r.temperature ?? 0.5));
  traits.push(`avgTemp=${avgTemp.toFixed(2)}`);
  traits.push(`edges=${genome.edges.length}`);
  const hasCritic = genome.roles.some((r) => /critic|judge/i.test(r.name));
  if (hasCritic) traits.push('verification-present');
  return traits;
}

/** Correlation (Pearson) between a genome metric and fitness. */
export function correlateWithFitness(
  scored: readonly ScoredGenome[],
  metricOf: (s: ScoredGenome) => number,
): number {
  if (scored.length < 2) return 0;
  const xs = scored.map(metricOf);
  const ys = scored.map((s) => s.fitness);
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  return denom === 0 ? 0 : num / denom;
}
