// Workflow evaluation + tournament selection (MASS arXiv:2610.12176):
// score/token efficiency fitness with 1.2–1.6x baseline framing, k-way
// tournament selection, and elite retention.

import { mean } from '../base.js';
import type { WorkflowEvaluation, WorkflowGenome, ScoredGenome, SearchConfig } from '../types.js';

export interface EvaluationInput {
  readonly genome: WorkflowGenome;
  readonly taskScores: readonly number[]; // 0..1 per task
  readonly tokensPerTask: number;
  readonly baselineTokensPerTask: number;
}

/** MASS efficiency score: task score per 1k tokens, normalized against the
 * single-agent baseline so ratio 1.0 = baseline, target band 1.2–1.6. */
export function evaluateGenome(input: EvaluationInput): { evaluation: WorkflowEvaluation; fitness: number } {
  const score = mean(input.taskScores);
  const tokensPerTask = Math.max(1, input.tokensPerTask);
  const scorePerKiloToken = (score / tokensPerTask) * 1000;
  const baselineTokensPerTask = Math.max(1, input.baselineTokensPerTask);
  const baselineEfficiency = score / baselineTokensPerTask * 1000;
  const efficiencyRatio = baselineEfficiency > 0 ? scorePerKiloToken / baselineEfficiency : 0;

  // Fitness blends quality with the efficiency ratio; the ratio is capped so
  // tiny token counts cannot dominate: fitness = score * min(ratio, 2).
  const fitness = score * Math.min(efficiencyRatio, 2);

  return {
    evaluation: {
      genomeId: input.genome.id,
      score,
      tokensPerTask,
      scorePerKiloToken,
      taskScores: [...input.taskScores],
      evaluatedAt: Date.now(),
    },
    fitness,
  };
}

/** True when the genome's efficiency ratio sits in the configured target band. */
export function inTargetEfficiencyBand(evaluation: WorkflowEvaluation, config: SearchConfig): boolean {
  const ratio = config.baselineEfficiency > 0 ? evaluation.scorePerKiloToken / config.baselineEfficiency : 0;
  return ratio >= config.targetEfficiencyRatio[0] && ratio <= config.targetEfficiencyRatio[1];
}

/** k-way tournament: pick the highest-fitness genome among a random sample. */
export function tournamentSelect(
  population: readonly ScoredGenome[],
  tournamentSize: number,
  rng: () => number,
): ScoredGenome {
  if (population.length === 0) throw new Error('tournament on empty population');
  const size = Math.min(tournamentSize, population.length);
  const picked: ScoredGenome[] = [];
  const used = new Set<number>();
  while (picked.length < size) {
    const idx = Math.floor(rng() * population.length);
    if (used.has(idx)) continue;
    used.add(idx);
    picked.push(population[idx]);
  }
  return picked.reduce((best, cur) => (cur.fitness > best.fitness ? cur : best));
}

/** Rank population by fitness descending. */
export function rankPopulation(population: readonly ScoredGenome[]): ScoredGenome[] {
  return [...population].sort((a, b) => b.fitness - a.fitness);
}

/** Elites: top-k genomes retained verbatim into the next generation. */
export function eliteGenomes(population: readonly ScoredGenome[], eliteK: number): WorkflowGenome[] {
  return rankPopulation(population).slice(0, Math.max(0, eliteK)).map((s) => s.genome);
}
