// Search campaign runner (MASS): wraps WorkflowSearch with multi-batch
// evaluation, checkpoint/resume between generations, lint-filtering of
// candidate genomes, novelty-preserved selection and early stopping on
// efficiency plateau. Long-running orchestration lives here, pure search
// mechanics stay in workflow-search.ts.

import { checkAbort } from '../base.js';
import type { Task } from '../base.js';
import type { EventBus } from '../eventbus.js';
import type { ModelClient, RolloutOptions } from '../ports.js';
import type { ScoredGenome, SearchConfig, TeamMessageBudget, WorkflowEvaluation, WorkflowGenome } from '../types.js';
import { WorkflowSearch } from './workflow-search.js';
import { seedPopulation, genomeSignature } from './genome.js';
import { mutateGenome, crossoverGenomes } from './operators.js';
import { tournamentSelect, rankPopulation, eliteGenomes } from './evaluate.js';
import { lintGenome, dropFailingTemplates } from './template-lint.js';
import { NoveltyArchive } from './novelty.js';
import { selectPareto, scoredGenomePoints } from './pareto.js';
import { EfficiencyBandTracker } from './efficiency-band.js';
import type { CheckpointStore } from '../checkpoints.js';

export interface CampaignOptions {
  readonly config: SearchConfig;
  readonly budget: TeamMessageBudget;
  readonly baselineTokensPerTask: number;
  /** Task batches: each generation evaluates on a rotating batch subset. */
  readonly taskBatches: readonly (readonly Task[])[];
  readonly seed?: number;
  readonly noveltyAlpha?: number; // fitness vs novelty blend (default 0.7)
  readonly earlyStopPlateau: number; // generations without improvement
  readonly checkpointEvery?: number; // save every N generations
}

export interface CampaignSnapshot {
  readonly generation: number;
  readonly population: readonly string[]; // genome signatures
  readonly championSignature: string;
  readonly evaluated: ReadonlyArray<{ genome: WorkflowGenome; fitness: number; evaluation: WorkflowEvaluation }>;
}

export interface CampaignResult {
  readonly champion: ScoredGenome;
  readonly generations: number;
  readonly totalRollouts: number;
  readonly stoppedReason?: 'plateau' | 'band-saturated' | 'exhausted';
  readonly paretoFrontSize: number;
  readonly distinctStructures: number;
}

export class SearchCampaign {
  private readonly novelty = new NoveltyArchive();
  private readonly tracker: EfficiencyBandTracker;
  private readonly rng: () => number;
  private readonly evaluated = new Map<string, ScoredGenome>();
  private totalRollouts = 0;

  constructor(
    private readonly model: ModelClient,
    private readonly bus: EventBus,
    private readonly options: CampaignOptions,
    private readonly checkpoints?: CheckpointStore,
  ) {
    this.rng = seeded(options.seed ?? Date.now() >>> 0);
    this.tracker = new EfficiencyBandTracker({
      baselineEfficiency: options.config.baselineEfficiency,
      band: options.config.targetEfficiencyRatio,
      plateauGenerations: options.earlyStopPlateau,
      plateauEpsilon: 0.01,
    });
  }

  /** Run the campaign from scratch (or from a checkpoint when provided). */
  async run(signal?: AbortSignal): Promise<CampaignResult> {
    checkAbort(signal);
    let population = seedPopulation(this.rng).filter((g) => lintGenome(g).passed);
    if (population.length === 0) throw new Error('no lint-passing seed genomes');

    let champion: ScoredGenome | undefined;
    let generations = 0;
    let stoppedReason: CampaignResult['stoppedReason'];

    for (let generation = 0; generation < this.options.config.generations; generation++) {
      checkAbort(signal);
      const batch = this.options.taskBatches[generation % this.options.taskBatches.length]!;
      const scored = await this.evaluatePopulation(population, batch, signal);
      if (scored.length === 0) break;
      generations = generation + 1;

      const ranked = rankPopulation(scored);
      const best = ranked[0]!;
      if (!champion || best.fitness > champion.fitness) champion = best;
      this.tracker.observe(generation, best.evaluation.scorePerKiloToken);
      this.bus.emit('l3/workflow.generation', {
        generation,
        bestScore: best.evaluation.score,
        bestEfficiency: best.evaluation.scorePerKiloToken,
      });

      if (this.options.checkpointEvery && generation % this.options.checkpointEvery === 0 && this.checkpoints) {
        this.saveSnapshot(generation, population, champion);
      }

      const stop = this.tracker.decideStop(generation);
      if (stop.shouldStop) {
        stoppedReason = stop.reason;
        break;
      }
      if (generation === this.options.config.generations - 1) {
        stoppedReason = 'exhausted';
        break;
      }

      population = this.reproduce(scored);
    }

    if (!champion) throw new Error('campaign produced no evaluations');
    const front = selectPareto(scoredGenomePoints([...this.evaluated.values()]), 8);
    this.bus.emit('l3/workflow.champion', {
      workflowId: champion.genome.id,
      score: champion.evaluation.score,
      efficiency: champion.evaluation.scorePerKiloToken,
    });
    return {
      champion,
      generations,
      totalRollouts: this.totalRollouts,
      stoppedReason,
      paretoFrontSize: front.length,
      distinctStructures: this.novelty.distinctSignatures(),
    };
  }

  /** Reproduce: Pareto-preserved elites + novelty-blended mutation/crossover. */
  private reproduce(scored: readonly ScoredGenome[]): WorkflowGenome[] {
    const elite = eliteGenomes(scored, this.options.config.eliteK);
    const next: WorkflowGenome[] = [...elite];
    const blended = scored
      .map((s) => ({ s, novelty: this.novelty.novelty(s.genome) }))
      .sort((a, b) => this.blend(b) - this.blend(a));
    const topK = blended.slice(0, Math.max(2, this.options.config.eliteK));
    const target = this.options.config.populationSize;
    while (next.length < target) {
      if (this.rng() < this.options.config.crossoverRate && topK.length >= 2) {
        const p1 = tournamentSelect(scored, this.options.config.tournamentSize, this.rng);
        const p2 = tournamentSelect(scored, this.options.config.tournamentSize, this.rng);
        try {
          const child = crossoverGenomes(p1.genome, p2.genome, Math.floor(this.rng() * 2 ** 31));
          if (lintGenome(child).passed) {
            next.push(child);
            continue;
          }
        } catch {
          // cross-topology collision — fall through to mutation
        }
      }
      const parent = topK[Math.floor(this.rng() * topK.length)]!.s.genome;
      const mutated = mutateGenome(parent, {
        mutationRate: this.options.config.mutationRate,
        seed: Math.floor(this.rng() * 2 ** 31),
      });
      const repaired = { ...mutated, templates: dropFailingTemplates(mutated.templates) };
      if (lintGenome(repaired).passed) next.push(repaired);
    }
    return next.slice(0, target);
  }

  private blend(entry: { s: ScoredGenome; novelty: { novelty: number } }): number {
    const alpha = this.options.noveltyAlpha ?? 0.7;
    return alpha * entry.s.fitness + (1 - alpha) * entry.novelty.novelty;
  }

  private async evaluatePopulation(
    population: readonly WorkflowGenome[],
    tasks: readonly Task[],
    signal: AbortSignal | undefined,
  ): Promise<ScoredGenome[]> {
    const search = new WorkflowSearch(this.model, this.bus, {
      config: this.options.config,
      budget: this.options.budget,
      baselineTokensPerTask: this.options.baselineTokensPerTask,
      tasks,
      seed: Math.floor(this.rng() * 2 ** 31),
    });
    const scored: ScoredGenome[] = [];
    for (const genome of population) {
      const sig = genomeSignature(genome);
      const cached = this.evaluated.get(sig);
      if (cached) {
        scored.push(cached);
        continue;
      }
      const { evaluation, fitness } = await search.evaluateGenomeOnTasks(genome, tasks, signal);
      const entry: ScoredGenome = { genome, evaluation, fitness };
      this.evaluated.set(sig, entry);
      this.novelty.add(genome, generationCounter++);
      scored.push(entry);
      this.totalRollouts += tasks.length;
    }
    return scored;
  }

  private saveSnapshot(generation: number, population: readonly WorkflowGenome[], champion: ScoredGenome): void {
    const snapshot: CampaignSnapshot = {
      generation,
      population: population.map((g) => genomeSignature(g)),
      championSignature: genomeSignature(champion.genome),
      evaluated: [...this.evaluated.values()].map((s) => ({
        genome: s.genome,
        fitness: s.fitness,
        evaluation: s.evaluation,
      })),
    };
    this.checkpoints!.save('l3-campaign', `gen_${generation}`, snapshot);
  }

  /** Restore evaluated entries from the most recent checkpoint (if any). */
  restoreFromCheckpoint(): boolean {
    const cp = this.checkpoints?.latest('l3-campaign');
    if (!cp) return false;
    const snap = cp.payload as CampaignSnapshot;
    for (const e of snap.evaluated) {
      if (!e.genome || !e.evaluation) continue;
      this.evaluated.set(genomeSignature(e.genome), {
        genome: e.genome,
        evaluation: e.evaluation,
        fitness: e.fitness,
      });
      this.novelty.add(e.genome, e.evaluation.evaluatedAt);
    }
    return true;
  }
}

let generationCounter = 0;

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type { RolloutOptions };
