/**
 * Tests for the skill composition graph (cycles, topo order, deprecation
 * impact) and the EDGE-style skill benchmarker (heuristic run, regression,
 * recommended actions).
 */
import { describe, it, expect } from 'vitest';
import { SkillEntrySchema, type SkillEntry } from '../../src/l1/schemas/skill.js';
import {
  buildGraph,
  findCycles,
  topologicalOrder,
  dependentsOf,
  dependenciesOf,
  deprecationImpact,
  graphStats,
} from '../../src/l1/skill-library/skill-graph.js';
import { SkillBenchmarker, InMemorySkillBenchStore } from '../../src/l1/skill-library/benchmark.js';
import { nowIso, l1Id } from '../../src/l1/utils.js';

let skillCounter = 0;
export function makeSkill(overrides: Partial<SkillEntry> & { id?: string; name?: string; subskillIds?: string[] } = {}): SkillEntry {
  skillCounter++;
  const parsed = SkillEntrySchema.safeParse({
    id: overrides.id ?? `sk_${skillCounter}`,
    metadata: {
      name: overrides.name ?? `skill-${skillCounter}`,
      description: 'A test skill with a long enough description string.',
      trigger: 'when the test scenario requires it',
      subskillIds: overrides.subskillIds ?? [],
      mergedFrom: overrides.metadata?.mergedFrom ?? [],
      isMeta: overrides.metadata?.isMeta ?? false,
      tags: [],
    },
    status: overrides.status ?? 'active',
    versions: overrides.versions ?? [
      { version: 1, body: 'Step 1. Do the thing carefully and verify the result twice.', createdAt: nowIso(), digest: l1Id('dg'), changelog: '' },
    ],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  });
  if (!parsed.success) throw new Error(`factory invalid: ${parsed.error.message}`);
  return parsed.data;
}

describe('skill graph', () => {
  it('builds nodes and drops dangling references', () => {
    const a = makeSkill({ id: 'a' });
    const b = makeSkill({ id: 'b', subskillIds: ['a', 'ghost'] });
    const graph = buildGraph([a, b]);
    expect(graph.get('b')!.requires).toEqual(['a']);
  });

  it('orders compositions topologically (dependencies first)', () => {
    const graph = buildGraph([
      makeSkill({ id: 'deploy' }),
      makeSkill({ id: 'test', subskillIds: ['build'] }),
      makeSkill({ id: 'build', subskillIds: ['deploy'] }),
      makeSkill({ id: 'ship', subskillIds: ['test', 'deploy'] }),
    ]);
    const order = topologicalOrder(graph);
    expect(order).toHaveLength(4);
    expect(order.indexOf('deploy')).toBeLessThan(order.indexOf('build'));
    expect(order.indexOf('build')).toBeLessThan(order.indexOf('test'));
    expect(order.indexOf('test')).toBeLessThan(order.indexOf('ship'));
  });

  it('detects composition cycles', () => {
    const graph = buildGraph([
      makeSkill({ id: 'a', subskillIds: ['b'] }),
      makeSkill({ id: 'b', subskillIds: ['c'] }),
      makeSkill({ id: 'c', subskillIds: ['a'] }),
    ]);
    const cycles = findCycles(graph);
    expect(cycles.length).toBeGreaterThan(0);
    expect(() => topologicalOrder(graph)).toThrow(/cycle/i);
  });

  it('computes dependents, dependencies and impact', () => {
    const graph = buildGraph([
      makeSkill({ id: 'base' }),
      makeSkill({ id: 'mid', subskillIds: ['base'] }),
      makeSkill({ id: 'top', subskillIds: ['mid'] }),
      makeSkill({ id: 'lone' }),
    ]);
    expect(dependentsOf(graph, 'base')).toEqual(['mid', 'top']);
    expect(dependenciesOf(graph, 'top').sort()).toEqual(['base', 'mid']);
    expect(dependentsOf(graph, 'lone')).toEqual([]);
    const impact = deprecationImpact(graph, 'base');
    expect(impact.breaksActive).toBe(true);
    expect(impact.severity).toBe('high');
    expect(impact.affectedSkills).toHaveLength(2);
    const loneImpact = deprecationImpact(graph, 'lone');
    expect(loneImpact.severity).toBe('none');
  });

  it('reports graph stats', () => {
    const graph = buildGraph([
      makeSkill({ id: 'root', subskillIds: ['leaf'] }),
      makeSkill({ id: 'leaf' }),
    ]);
    const stats = graphStats(graph);
    expect(stats.nodes).toBe(2);
    expect(stats.edges).toBe(1);
    expect(stats.roots).toEqual(['root']);
    expect(stats.leaves).toEqual(['leaf']);
    expect(stats.maxDepth).toBe(1);
    expect(stats.cycles).toEqual([]);
  });
});

describe('SkillBenchmarker (offline heuristic)', () => {
  it('scores marker-style cases', async () => {
    const store = new InMemorySkillBenchStore();
    const bench = new SkillBenchmarker(null, store);
    const skill = makeSkill({ name: 'retry-skill' });
    await bench.addCase({ skillId: skill.id, inputText: 'a request fails with 429', expected: 'mentions:backoff;mentions:retry' });
    await bench.addCase({ skillId: skill.id, inputText: 'a request fails with 503', expected: 'exponential backoff between retries' });
    const result = await bench.run(skill, async (tc) => {
      if (tc.expected.startsWith('mentions:')) return 'We retry with exponential backoff, then surface the error.';
      return 'no useful output';
    });
    expect(result.cases).toBe(2);
    expect(result.passed).toBe(1);
    expect(result.passRate).toBeCloseTo(0.5, 3);
    expect(result.regressed).toBe(false);
    expect(result.details[0].passed).toBe(true);
    expect(result.details[1].reason).toContain('not found');
  });

  it('detects pass-rate regressions between runs', async () => {
    const store = new InMemorySkillBenchStore();
    const bench = new SkillBenchmarker(null, store, { regressionThreshold: 0.2 });
    const skill = makeSkill({});
    await bench.addCase({ skillId: skill.id, inputText: 'x', expected: 'mentions:alpha' });
    await bench.addCase({ skillId: skill.id, inputText: 'y', expected: 'mentions:beta' });
    await bench.run(skill, async () => 'alpha and beta both present');
    const second = await bench.run(skill, async () => 'nothing matched here at all');
    expect(second.regressed).toBe(true);
    expect(second.passRate).toBe(0);
    expect(bench.recommendAction(second, skill)).toBe('delete');
    expect(bench.recommendAction({ ...second, passRate: 0.45 }, skill)).toBe('downweight');
    expect(bench.recommendAction({ ...second, regressed: false, passRate: 0.9 }, skill)).toBe('keep');
    expect(bench.recommendAction({ ...second, cases: 0 }, skill)).toBe('needs-evidence');
  });

  it('synthesizes deterministic offline output and passes containment cases', async () => {
    const store = new InMemorySkillBenchStore();
    const bench = new SkillBenchmarker(null, store);
    const skill = makeSkill({});
    await bench.addCase({ skillId: skill.id, inputText: 'q', expected: 'carefully and verify' });
    const result = await bench.run(skill);
    expect(result.passed).toBe(1); // body text contains the expected substring
    await store.deleteCase(result.details[0].caseId);
    expect(await store.casesFor(skill.id)).toHaveLength(0);
  });

  it('lastResult persists across runs', async () => {
    const store = new InMemorySkillBenchStore();
    const bench = new SkillBenchmarker(null, store);
    const skill = makeSkill({});
    await bench.addCase({ skillId: skill.id, inputText: 'i', expected: 'mentions:ok' });
    await bench.run(skill, async () => 'it is ok');
    const last = await store.lastResult(skill.id);
    expect(last).not.toBeNull();
    expect(last!.passed).toBe(1);
  });
});
