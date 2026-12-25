// Search quality tests: Pareto fronts, novelty archive, template mutators +
// lint, efficiency band tracking.

import { describe, it, expect } from 'vitest';
import { dominates, paretoFronts, crowdingDistance, selectPareto, hypervolumeProxy } from '../../src/l3/search/pareto.js';
import { NoveltyArchive, signatureDistance } from '../../src/l3/search/novelty.js';
import { mutateTemplateList, crossoverTemplates, ALL_TEMPLATE_MUTATORS, styleHintMutator, slotOrderMutator } from '../../src/l3/search/prompt-mutators.js';
import { lintTemplate, lintGenome, extractSlots, dropFailingTemplates } from '../../src/l3/search/template-lint.js';
import { EfficiencyBandTracker } from '../../src/l3/search/efficiency-band.js';
import { analyzeWorkflowPopulation, correlateWithFitness } from '../../src/l3/search/workflow-analytics.js';
import { shouldReplaceChampion, MemoryChampionStore } from '../../src/l3/search/champion-store.js';
import { taskBatchHash, EvaluationCache } from '../../src/l3/search/parallel-evaluator.js';
import type { ScoredGenome, WorkflowGenome } from '../../src/l3/types.js';

function genome(overrides: Partial<WorkflowGenome> = {}): WorkflowGenome {
  return {
    id: 'wf_x',
    topology: 'chain',
    roles: [{ name: 'executor', systemPrompt: 'e', maxOutputTokens: 128, canMessage: '*' }],
    edges: [],
    answerRoles: ['executor'],
    templates: [{ id: 't1', role: 'executor', template: 'Task: {task}\nAnswer as {role} with care and rigor always.' }],
    lineage: [],
    generation: 0,
    ...overrides,
  };
}

function scored(score: number, tokens: number, id = 'wf_x'): ScoredGenome {
  const g = genome({ id });
  return {
    genome: g,
    evaluation: {
      genomeId: id,
      score,
      tokensPerTask: tokens,
      scorePerKiloToken: (score / Math.max(1, tokens)) * 1000,
      taskScores: [score],
      evaluatedAt: 0,
    },
    fitness: score,
  };
}

describe('pareto selection', () => {
  it('identifies domination correctly', () => {
    const a = { id: 'a', score: 0.8, tokens: 100 };
    const b = { id: 'b', score: 0.7, tokens: 120 };
    const c = { id: 'c', score: 0.8, tokens: 150 };
    expect(dominates(a, b)).toBe(true);
    expect(dominates(a, c)).toBe(true); // same score, fewer tokens
    expect(dominates(b, a)).toBe(false);
    expect(dominates(c, a)).toBe(false);
  });

  it('sorts into fronts', () => {
    const pts = [
      { id: 'best', score: 0.9, tokens: 100 },
      { id: 'cheap', score: 0.5, tokens: 50 },
      { id: 'mid', score: 0.7, tokens: 80 },
      { id: 'dominated', score: 0.6, tokens: 200 },
    ];
    const fronts = paretoFronts(pts);
    expect(fronts[0]!.front.map((p) => p.id).sort()).toEqual(['best', 'cheap', 'mid']);
    expect(fronts[1]!.front.map((p) => p.id)).toEqual(['dominated']);
  });

  it('selects k points front-first with crowding', () => {
    const pts = [
      { id: 'a', score: 1.0, tokens: 100 },
      { id: 'b', score: 0.8, tokens: 90 },
      { id: 'c', score: 0.6, tokens: 80 },
      { id: 'd', score: 0.4, tokens: 70 },
      { id: 'e', score: 0.2, tokens: 60 },
    ];
    const sel = selectPareto(pts, 3);
    expect(sel).toHaveLength(3);
    expect(sel.every((s) => ['a', 'b', 'c'].includes(s.id))).toBe(false); // front0 is all 5
    // all points are non-dominated → crowding picks the extremes
    expect(sel.some((s) => s.id === 'a')).toBe(true);
    expect(sel.some((s) => s.id === 'e')).toBe(true);
  });

  it('crowding rewards boundary points with infinity', () => {
    const d = crowdingDistance([{ id: 'a', score: 1, tokens: 10 }, { id: 'b', score: 0.5, tokens: 20 }, { id: 'c', score: 0, tokens: 30 }]);
    expect(d['a']).toBe(Number.POSITIVE_INFINITY);
    expect(d['c']).toBe(Number.POSITIVE_INFINITY);
    expect(d['b']).toBeGreaterThan(0);
  });

  it('hypervolume proxy in [0,1]', () => {
    const hv = hypervolumeProxy([{ id: 'a', score: 0.9, tokens: 100 }, { id: 'b', score: 0.5, tokens: 60 }], 0, 200);
    expect(hv).toBeGreaterThan(0);
    expect(hv).toBeLessThanOrEqual(1);
  });
});

describe('novelty archive', () => {
  const sig = (g: WorkflowGenome) => g;

  it('tracks first sightings and computes novelty', () => {
    const archive = new NoveltyArchive();
    const g1 = genome({ id: 'g1' });
    expect(archive.add(sig(g1), 0)).toBe(true);
    expect(archive.add(sig(g1), 1)).toBe(false);
    const g2 = genome({ id: 'g2', roles: [{ name: 'critic', systemPrompt: 'c', maxOutputTokens: 128, canMessage: '*' }] });
    const n1 = archive.novelty(g1, 5);
    expect(n1.novelty).toBe(1); // only neighbor is fully distinct
    archive.add(sig(g2), 1);
    expect(archive.size()).toBe(2);
    expect(archive.distinctSignatures()).toBe(2);
  });

  it('signature distance: identical=0, disjoint=1', () => {
    expect(signatureDistance('a,b|a>b', 'a,b|a>b')).toBe(0);
    expect(signatureDistance('a|', 'b|')).toBeGreaterThan(0.9);
    // Every segment of a genome signature participates: an edge-only or
    // topology-only change is a real structural difference.
    const baseSig = 'mesh|a@0.5,b@0.5|a>b|a:10,b:20|g1';
    expect(signatureDistance(baseSig, 'mesh|a@0.5,b@0.5|a>b,b>a|a:10,b:20|g1')).toBeGreaterThan(0);
    expect(signatureDistance(baseSig, 'star|a@0.5,b@0.5|a>b|a:10,b:20|g1')).toBeGreaterThan(0);
    expect(signatureDistance(baseSig, 'mesh|a@0.5,b@0.5|a>b|a:10,b:20|g1')).toBe(0);
  });

  it('blends fitness with novelty', () => {
    const archive = new NoveltyArchive();
    expect(archive.blendFitness(1.0, 0.0, 0.7)).toBeCloseTo(0.7);
    expect(archive.blendFitness(0.0, 1.0, 0.7)).toBeCloseTo(0.3);
  });
});

describe('template mutators + lint', () => {
  const base = { id: 'tpl', role: 'executor', template: 'Task: {task}\nHistory: {history}\nAs {role}, produce the final deliverable.' } as const;

  it('applies style and format hints', () => {
    const styled = styleHintMutator.mutate(base, 42);
    expect(styled.template.length).toBeGreaterThan(base.template.length);
    expect(styled.source).toBe('mutation');
    expect(ALL_TEMPLATE_MUTATORS.length).toBeGreaterThanOrEqual(5);
  });

  it('slot-order mutator swaps history/scratchpad', () => {
    const t = { ...base, template: 'Task: {task}\n{history}\n{scratchpad}\nAs {role}, answer.' };
    const swapped = slotOrderMutator.mutate(t, 1);
    expect(swapped.template.indexOf('{scratchpad}')).toBeLessThan(swapped.template.indexOf('{history}'));
  });

  it('mutateTemplateList picks applicable mutators deterministically', () => {
    const a = mutateTemplateList([base], 7);
    const b = mutateTemplateList([base], 7);
    expect(a.mutatorName).toBe(b.mutatorName);
    expect(a.templates[0]!.template).toBe(b.templates[0]!.template);
  });

  it('crossover merges parents', () => {
    const a = { ...base, template: 'line1\nline2\nline3' };
    const b = { ...base, id: 'tpl2', template: 'x1\nx2' };
    const child = crossoverTemplates(a, b, 3);
    expect(child.source).toBe('crossover');
    expect(child.template).toContain('line1');
    expect(child.template).toContain('x2');
  });

  it('lints unknown slots, degenerate templates, TODOs', () => {
    expect(lintTemplate({ ...base, template: 'Answer {blob} now' }).some((i) => i.severity === 'error')).toBe(true);
    expect(lintTemplate({ ...base, template: 'short' }).some((i) => i.severity === 'error')).toBe(true);
    expect(lintTemplate({ ...base, template: 'TODO fix this {task} slot with more than twenty chars' }).some((i) => i.severity === 'error')).toBe(true);
    expect(lintTemplate({ ...base, template: 'Task: {task}\nDo the work with care and precision.' })).toHaveLength(0);
    const withWarning = lintTemplate({ ...base, template: 'Be terse and precise in all cases without referencing the task or history.' });
    expect(withWarning.some((i) => i.severity === 'warning')).toBe(true);
    expect(extractSlots('Task: {task} for {role}')).toEqual(['{task}', '{role}']);
  });

  it('lints genomes for role coverage and drops failing templates', () => {
    const g = genome();
    expect(lintGenome(g).passed).toBe(true);
    const uncovered = { ...g, templates: [{ id: 't0', role: 'someone-else', template: 'Task: {task} with plenty of extra instruction text here.' }] };
    expect(lintGenome(uncovered).passed).toBe(false);
    const dropped = dropFailingTemplates([
      { id: 'ok', role: 'r', template: 'Task: {task} — proceed with the work carefully.' },
      { id: 'bad', role: 'r', template: '{unknown}' },
    ]);
    expect(dropped.map((t) => t.id)).toEqual(['ok']);
  });
});

describe('efficiency band tracker', () => {
  it('records observations and detects band entry', () => {
    const t = new EfficiencyBandTracker({ baselineEfficiency: 1.0, band: [1.2, 1.6], plateauGenerations: 3, plateauEpsilon: 0.01 });
    expect(t.observe(0, 1.0).inBand).toBe(false);
    expect(t.observe(1, 1.3).inBand).toBe(true);
    expect(t.observe(2, 1.7).aboveBand).toBe(true);
    expect(t.best()!.ratio).toBeCloseTo(1.7);
    expect(t.currentRatio()).toBeCloseTo(1.7);
    expect(t.summarize().reached).toBe(true);
  });

  it('stops on plateau', () => {
    const t = new EfficiencyBandTracker({ baselineEfficiency: 1.0, band: [1.2, 1.6], plateauGenerations: 2, plateauEpsilon: 0.01 });
    t.observe(0, 1.0);
    t.observe(1, 1.005);
    const d = t.decideStop(2);
    expect(d.shouldStop).toBe(true);
    expect(d.reason).toBe('plateau');
  });

  it('stops on sustained above-band saturation', () => {
    const t = new EfficiencyBandTracker({ baselineEfficiency: 1.0, band: [1.2, 1.6], plateauGenerations: 3, plateauEpsilon: 0.01 });
    t.observe(0, 1.8);
    t.observe(1, 1.9);
    t.observe(2, 2.0);
    const d = t.decideStop(2);
    expect(d.shouldStop).toBe(true);
    expect(d.reason).toBe('band-saturated');
  });

  it('rejects non-positive baselines', () => {
    expect(() => new EfficiencyBandTracker({ baselineEfficiency: 0, band: [1, 1], plateauGenerations: 1, plateauEpsilon: 0.01 })).toThrow(/positive/);
  });
});

describe('workflow analytics', () => {
  const mk = (id: string, roles: WorkflowGenome['roles']) => {
    const s = scored(id === 'g1' ? 0.9 : id === 'g2' ? 0.5 : 0.7, 100, id);
    return { ...s, genome: genome({ id, roles }) };
  };
  const pop = [
    mk('g1', [{ name: 'critic', systemPrompt: 'c', maxOutputTokens: 10, canMessage: '*' }]),
    mk('g2', [{ name: 'executor', systemPrompt: 'e', maxOutputTokens: 10, canMessage: '*' }]),
    mk('g3', [{ name: 'critic', systemPrompt: 'c', maxOutputTokens: 10, canMessage: '*' }]),
  ];

  it('computes role lift and features', () => {
    const a = analyzeWorkflowPopulation(pop);
    expect(a.genomes).toBe(3);
    expect(a.bestScore).toBeCloseTo(0.9);
    expect(a.meanScore).toBeCloseTo(0.7);
    const critic = a.roleContributions.find((r) => r.role === 'critic')!;
    expect(critic.prevalence).toBeCloseTo(2 / 3);
    expect(critic.meanScoreWhenPresent).toBeCloseTo(0.8);
    expect(critic.meanScoreWhenAbsent).toBeCloseTo(0.5);
    expect(critic.lift).toBeCloseTo(0.3);
    expect(a.bestStructuralTraits.join(',')).toContain('verification-present');
    expect(a.featureLifts.length).toBeGreaterThanOrEqual(5);
  });

  it('correlates metrics with fitness', () => {
    const corr = correlateWithFitness(pop, (s) => s.evaluation.score);
    expect(Math.abs(corr)).toBeLessThanOrEqual(1);
  });
});

describe('champion store + replacement', () => {
  it('tracks history and trends', () => {
    const store = new MemoryChampionStore();
    store.saveChampion(genome({ id: 'a' }), { genomeId: 'a', score: 0.5, tokensPerTask: 100, scorePerKiloToken: 5, taskScores: [0.5], evaluatedAt: 0 }, 0.5);
    store.saveChampion(genome({ id: 'b' }), { genomeId: 'b', score: 0.7, tokensPerTask: 100, scorePerKiloToken: 7, taskScores: [0.7], evaluatedAt: 1 }, 0.7);
    expect(store.loadChampion()!.genome.id).toBe('b');
    expect(store.history()).toHaveLength(2);
    expect(store.trend()).toBeCloseTo(0.2);
    store.clear();
    expect(store.loadChampion()).toBeUndefined();
  });

  it('decides champion replacement on fitness and cost', () => {
    const incumbent: Parameters<typeof shouldReplaceChampion>[0] = {
      genome: genome({ id: 'inc' }),
      evaluation: { genomeId: 'inc', score: 0.7, tokensPerTask: 100, scorePerKiloToken: 7, taskScores: [0.7], evaluatedAt: 0 },
      fitness: 0.7,
      installedAt: 0,
    };
    const better = scored(0.9, 100, 'new');
    expect(shouldReplaceChampion(incumbent, better).replace).toBe(true);
    const worse = scored(0.5, 200, 'new2');
    expect(shouldReplaceChampion(incumbent, worse).replace).toBe(false);
    const cheaperHigher = scored(0.71, 80, 'new3');
    const decision = shouldReplaceChampion(incumbent, cheaperHigher);
    expect(decision.replace).toBe(true);
  });
});

describe('evaluation cache + batch hash', () => {
  it('caches by genome signature and reports hit rate', () => {
    const cache = new EvaluationCache(taskBatchHash([{ id: 't1', description: 'x' }]));
    const s = scored(0.5, 100, 'g1');
    expect(cache.get(s.genome)).toBeUndefined();
    cache.set(s.genome, s);
    expect(cache.get(s.genome)).toBe(s);
    const stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.hitRate).toBeCloseTo(0.5);
  });

  it('task batch hash is order-independent', () => {
    const h1 = taskBatchHash([{ id: 'a', description: 'x' }, { id: 'b', description: 'y' }]);
    const h2 = taskBatchHash([{ id: 'b', description: 'y' }, { id: 'a', description: 'x' }]);
    expect(h1).toBe(h2);
    expect(taskBatchHash([{ id: 'c', description: 'z' }])).not.toBe(h1);
  });
});
