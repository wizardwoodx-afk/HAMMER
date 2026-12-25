// Spec: workflow evaluation, tournament selection, and MASS search loop
// improving scripted scores with efficiency framing.

import { describe, expect, it } from 'vitest';
import { evaluateGenome, tournamentSelect, rankPopulation, eliteGenomes, inTargetEfficiencyBand } from '../../src/l3/search/evaluate.js';
import { WorkflowSearch } from '../../src/l3/search/workflow-search.js';
import { genomeFromTopology } from '../../src/l3/search/genome.js';
import { buildChainTopology } from '../../src/l3/teams/topology.js';
import { FakeModelClient, makeBus, makeTask } from './helpers.js';
import { seededRandom } from '../../src/l3/base.js';
import type { SearchConfig } from '../../src/l3/types.js';

describe('evaluateGenome', () => {
  const genome = genomeFromTopology(buildChainTopology());

  it('computes score-per-kilotoken efficiency vs baseline', () => {
    const { evaluation, fitness } = evaluateGenome({
      genome, taskScores: [0.8, 0.6], tokensPerTask: 2000, baselineTokensPerTask: 4000,
    });
    expect(evaluation.score).toBeCloseTo(0.7);
    expect(evaluation.scorePerKiloToken).toBeCloseTo((0.7 / 2000) * 1000);
    // baseline efficiency = 0.7/4000*1000 → ratio = 2 (capped at 2)
    expect(fitness).toBeCloseTo(0.7 * 2);
  });

  it('penalizes token bloat through the efficiency ratio', () => {
    const lean = evaluateGenome({ genome, taskScores: [0.8], tokensPerTask: 1000, baselineTokensPerTask: 1000 });
    const bloated = evaluateGenome({ genome, taskScores: [0.8], tokensPerTask: 4000, baselineTokensPerTask: 1000 });
    expect(bloated.fitness).toBeLessThan(lean.fitness);
  });

  it('inTargetEfficiencyBand respects the configured ratio window', () => {
    const config: SearchConfig = {
      generations: 1, populationSize: 4, eliteK: 1, tournamentSize: 2, mutationRate: 0.5,
      crossoverRate: 0.5, baselineEfficiency: 0.35, targetEfficiencyRatio: [1.2, 1.6],
    };
    const { evaluation } = evaluateGenome({ genome, taskScores: [0.7], tokensPerTask: 1000, baselineTokensPerTask: 2000 });
    expect(inTargetEfficiencyBand(evaluation, config)).toBe(false); // ratio 2 is above the [1.2,1.6] band
    const cfg2 = { ...config, targetEfficiencyRatio: [1.5, 2.5] as [number, number] };
    expect(inTargetEfficiencyBand(evaluation, cfg2)).toBe(true);
  });
});

describe('tournament + elites', () => {
  const pop = [0.1, 0.9, 0.5, 0.3].map((fitness, i) => ({
    genome: genomeFromTopology(buildChainTopology(), i),
    evaluation: {
      genomeId: `g${i}`, score: fitness, tokensPerTask: 100, scorePerKiloToken: fitness * 10,
      taskScores: [fitness], evaluatedAt: 0,
    },
    fitness,
  }));

  it('rankPopulation sorts by fitness descending', () => {
    expect(rankPopulation(pop)[0].fitness).toBe(0.9);
    expect(rankPopulation(pop)[3].fitness).toBe(0.1);
  });

  it('eliteGenomes retains top-k genomes', () => {
    const elites = eliteGenomes(pop, 2);
    expect(elites).toHaveLength(2);
    expect(elites[0].id).toBe(rankPopulation(pop)[0].genome.id);
  });

  it('tournamentSelect favors high-fitness members over many draws', () => {
    const rng = seededRandom(123);
    const wins = new Map<number, number>();
    for (let i = 0; i < 200; i++) {
      const w = tournamentSelect(pop, 3, rng);
      wins.set(w.fitness, (wins.get(w.fitness) ?? 0) + 1);
    }
    expect((wins.get(0.9) ?? 0)).toBeGreaterThan((wins.get(0.1) ?? 0));
  });

  it('tournamentSelect throws on empty population', () => {
    expect(() => tournamentSelect([], 2, Math.random)).toThrow();
  });
});

describe('WorkflowSearch (scripted improvement)', () => {
  const CONFIG: SearchConfig = {
    generations: 3, populationSize: 4, eliteK: 1, tournamentSize: 2,
    mutationRate: 0.8, crossoverRate: 0.3, baselineEfficiency: 0.35,
    targetEfficiencyRatio: [1.2, 1.6],
  };

  it('improves the best score across generations on a scripted task set', async () => {
    // Script: answers improve over successive complete() calls so later
    // generations score higher against the expected keyword set.
    let call = 0;
    const model = new FakeModelClient((req) => {
      call++;
      const weak = call <= 4;
      return weak
        ? 'Step 1: try something. Answer: possibly maybe.'
        : 'Step 1: compute primes. Step 2: verify sum. FINAL: sum of the first ten prime numbers is 129';
    });
    const tasks = [
      makeTask({ id: 't1', expected: 'sum of the first ten prime numbers is 129' }),
      makeTask({ id: 't2', description: 'Sort the list efficiently', expected: 'sort the list efficiently' }),
    ];
    const search = new WorkflowSearch(model, makeBus(), {
      config: CONFIG,
      budget: { maxMessages: 64, maxRounds: 2, maxTokens: 50_000 },
      baselineTokensPerTask: 1200,
      tasks,
      seed: 42,
    });
    const result = await search.run();
    expect(result.generations).toBe(3);
    expect(result.totalRollouts).toBeGreaterThan(0);
    expect(result.champion.evaluation.score).toBeGreaterThanOrEqual(0);
    // The champion beats a weak random baseline score.
    expect(result.champion.evaluation.score).toBeGreaterThan(0.1);
    expect(result.champion.genome.id).toBeTruthy();
    expect(result.history).toHaveLength(3);
    // Later generations must not be worse than the first (elite retention).
    const first = result.history[0].bestFitness;
    const last = result.history[2].bestFitness;
    expect(last).toBeGreaterThanOrEqual(first - 1e-9);
  });

  it('emits generation and champion events', async () => {
    const bus = makeBus();
    const seen: string[] = [];
    bus.on('l3/workflow.generation', () => seen.push('gen'));
    bus.on('l3/workflow.champion', () => seen.push('champ'));
    const search = new WorkflowSearch(new FakeModelClient(), bus, {
      config: { ...CONFIG, generations: 2 },
      budget: { maxMessages: 64, maxRounds: 2, maxTokens: 50_000 },
      baselineTokensPerTask: 1000,
      tasks: [makeTask({ id: 't1', description: 'x' })],
      seed: 7,
    });
    await search.run();
    expect(seen.filter((s) => s === 'gen')).toHaveLength(2);
    expect(seen).toContain('champ');
  });
});
