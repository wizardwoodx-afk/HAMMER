// MASS workflow search (arXiv:2610.12176): evolutionary loop over team
// workflows — evaluate on task batches, mutate top-k, crossover templates,
// tournament selection; emits champion updates on the EventBus.

import { checkAbort, seededRandom, mean } from '../base.js';
import type { Task } from '../base.js';
import type { EventBus } from '../eventbus.js';
import type { RolloutOptions, ModelClient } from '../ports.js';
import { SubAgentTeam, defaultJudge } from '../teams/sub-agent-team.js';
import type { TeamMessageBudget, WorkflowGenome, ScoredGenome, SearchConfig, TeamRolloutResult, WorkflowEvaluation } from '../types.js';
import { seedPopulation, genomeSignature } from './genome.js';
import { mutateGenome, crossoverGenomes } from './operators.js';
import { evaluateGenome, tournamentSelect, rankPopulation, eliteGenomes } from './evaluate.js';
import { parseOrThrow, SearchConfigSchema } from '../schemas.js';

export interface WorkflowSearchOptions {
  readonly config: SearchConfig;
  readonly budget: TeamMessageBudget;
  readonly baselineTokensPerTask: number;
  readonly tasks: readonly Task[];
  readonly seed?: number;
}

export interface WorkflowSearchResult {
  readonly champion: ScoredGenome;
  readonly history: ReadonlyArray<{
    readonly generation: number;
    readonly bestFitness: number;
    readonly bestScore: number;
    readonly bestEfficiency: number;
    readonly evaluated: number;
  }>;
  readonly generations: number;
  readonly totalRollouts: number;
  readonly targetBandReached: boolean;
}

export class WorkflowSearch {
  private readonly config: SearchConfig;
  private readonly rng: () => number;
  private readonly evaluatedSignatures = new Map<string, ScoredGenome>();

  constructor(
    private readonly model: ModelClient,
    private readonly bus: EventBus,
    private readonly options: WorkflowSearchOptions,
  ) {
    this.config = parseOrThrow(SearchConfigSchema, options.config, 'search config');
    this.rng = seededRandom(options.seed ?? Date.now() >>> 0);
  }

  /** Run the full evolutionary search. */
  async run(signal?: AbortSignal): Promise<WorkflowSearchResult> {
    checkAbort(signal);
    let population = this.deduplicate(seedPopulation(this.rng));
    const history: Array<{ generation: number; bestFitness: number; bestScore: number; bestEfficiency: number; evaluated: number }> = [];
    let totalRollouts = 0;
    let champion: ScoredGenome | undefined;
    let targetBandReached = false;

    for (let generation = 0; generation < this.config.generations; generation++) {
      checkAbort(signal);
      const scored = await this.evaluatePopulation(population, signal, () => totalRollouts++);
      if (scored.length === 0) break;

      const ranked = rankPopulation(scored);
      const best = ranked[0];
      if (!champion || best.fitness > champion.fitness) champion = best;
      targetBandReached = targetBandReached || this.efficiencyRatio(best.evaluation.scorePerKiloToken) >= this.config.targetEfficiencyRatio[0];
      history.push({
        generation,
        bestFitness: best.fitness,
        bestScore: best.evaluation.score,
        bestEfficiency: best.evaluation.scorePerKiloToken,
        evaluated: scored.length,
      });
      this.bus.emit('l3/workflow.generation', {
        generation, bestScore: best.evaluation.score, bestEfficiency: best.evaluation.scorePerKiloToken,
      });

      if (generation === this.config.generations - 1) break;

      // Reproduce: elites + mutated top-k + crossovers.
      const elites = eliteGenomes(scored, this.config.eliteK);
      const next: WorkflowGenome[] = [...elites];
      const topK = ranked.slice(0, Math.max(this.config.eliteK, 2));
      while (next.length < this.config.populationSize - 1) {
        if (this.rng() < this.config.crossoverRate && topK.length >= 2) {
          const p1 = tournamentSelect(scored, this.config.tournamentSize, this.rng);
          const p2 = tournamentSelect(scored, this.config.tournamentSize, this.rng);
          try {
            next.push(crossoverGenomes(p1.genome, p2.genome, Math.floor(this.rng() * 2 ** 31)));
            continue;
          } catch {
            // cross-topology collision falls through to mutation
          }
        }
        const parent = topK[Math.floor(this.rng() * topK.length)];
        next.push(mutateGenome(parent.genome, { mutationRate: this.config.mutationRate, seed: Math.floor(this.rng() * 2 ** 31) }));
      }
      population = this.deduplicate(next);
    }

    if (!champion) throw new Error('workflow search produced no evaluations');
    this.bus.emit('l3/workflow.champion', {
      workflowId: champion.genome.id,
      score: champion.evaluation.score,
      efficiency: champion.evaluation.scorePerKiloToken,
    });
    return {
      champion,
      history,
      generations: history.length,
      totalRollouts,
      targetBandReached,
    };
  }

  /** Evaluate one genome on the task batch through a SubAgentTeam. */
  async evaluateGenomeOnTasks(
    genome: WorkflowGenome,
    tasks: readonly Task[],
    signal?: AbortSignal,
  ): Promise<{ evaluation: WorkflowEvaluation; fitness: number; rollouts: readonly TeamRolloutResult[] }> {
    const team = new SubAgentTeam(
      {
        kind: genome.topology,
        roles: genome.roles,
        edges: genome.edges,
        answerRoles: genome.answerRoles,
      },
      this.model,
      this.bus,
      { budget: this.options.budget },
      defaultJudge,
    );
    const rollouts: TeamRolloutResult[] = [];
    const scores: number[] = [];
    let tokens = 0;
    for (const task of tasks) {
      checkAbort(signal);
      const rollout = await team.run({ taskId: task.id, taskDescription: task.description, expected: task.expected }, signal);
      rollouts.push(rollout);
      scores.push(rollout.outcome.score);
      tokens += rollout.tokensSpent;
    }
    const tokensPerTask = tasks.length > 0 ? tokens / tasks.length : 0;
    const { evaluation, fitness } = evaluateGenome({
      genome,
      taskScores: scores,
      tokensPerTask,
      baselineTokensPerTask: this.options.baselineTokensPerTask,
    });
    return { evaluation, fitness, rollouts };
  }

  private async evaluatePopulation(
    population: readonly WorkflowGenome[],
    signal: AbortSignal | undefined,
    countRollout: () => void,
  ): Promise<ScoredGenome[]> {
    const scored: ScoredGenome[] = [];
    for (const genome of population) {
      const sig = genomeSignature(genome);
      const cached = this.evaluatedSignatures.get(sig);
      if (cached) {
        scored.push(cached);
        continue;
      }
      const { evaluation, fitness } = await this.evaluateGenomeOnTasks(genome, this.options.tasks, signal);
      const entry: ScoredGenome = { genome, evaluation, fitness };
      this.evaluatedSignatures.set(sig, entry);
      scored.push(entry);
      countRollout();
    }
    return scored;
  }

  private efficiencyRatio(scorePerKiloToken: number): number {
    return this.config.baselineEfficiency > 0 ? scorePerKiloToken / this.config.baselineEfficiency : 0;
  }

  /** Duplicate suppression by structural signature. */
  private deduplicate(genomes: readonly WorkflowGenome[]): WorkflowGenome[] {
    const seen = new Set<string>();
    const out: WorkflowGenome[] = [];
    for (const g of genomes) {
      const sig = genomeSignature(g);
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push(g);
    }
    return out;
  }
}

/** Mean score helper exported for harnesses that summarize search results. */
export function meanTaskScore(scores: readonly number[]): number {
  return mean(scores);
}

export type { RolloutOptions };
