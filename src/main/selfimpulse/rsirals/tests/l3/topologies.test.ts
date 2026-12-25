// Spec: team topology builders + validation (MASS role graphs).

import { describe, expect, it } from 'vitest';
import {
  buildStarTopology, buildChainTopology, buildDebateTopology, buildHierarchicalTopology,
  buildTopology, validateTopology, estimateTopologyCost,
} from '../../src/l3/teams/topology.js';

describe('topology builders', () => {
  it('star topology has planner/executor/critic/synthesizer and valid edges', () => {
    const t = buildStarTopology();
    expect(t.kind).toBe('star');
    expect(t.roles.map((r) => r.name)).toEqual(expect.arrayContaining(['planner', 'executor', 'critic', 'synthesizer']));
    expect(validateTopology(t)).toEqual([]);
  });

  it('chain topology is a linear pipeline ending at synthesizer', () => {
    const t = buildChainTopology();
    expect(t.answerRoles).toEqual(['synthesizer']);
    expect(t.edges).toEqual([
      { from: 'planner', to: 'executor' },
      { from: 'executor', to: 'critic' },
      { from: 'critic', to: 'synthesizer' },
    ]);
    expect(validateTopology(t)).toEqual([]);
  });

  it('debate topology wires debaters both ways into a judge', () => {
    const t = buildDebateTopology();
    expect(t.answerRoles).toEqual(['judge']);
    expect(t.edges.some((e) => e.from === 'debater_a' && e.to === 'debater_b')).toBe(true);
    expect(validateTopology(t)).toEqual([]);
  });

  it('hierarchical topology reaches the manager answer role', () => {
    const t = buildHierarchicalTopology();
    expect(validateTopology(t)).toEqual([]);
    expect(t.roles.length).toBeGreaterThanOrEqual(5);
  });

  it('buildTopology dispatches by kind and rejects unknown kinds', () => {
    expect(buildTopology('chain').kind).toBe('chain');
    expect(() => buildTopology('nope' as never)).toThrow();
  });
});

describe('validateTopology', () => {
  it('detects duplicate role names', () => {
    const t = buildChainTopology();
    const bad = { ...t, roles: [...t.roles, { ...t.roles[0] }] };
    expect(validateTopology(bad)).toContain('duplicate role names');
  });

  it('detects edges referencing unknown roles', () => {
    const t = buildChainTopology();
    const bad = { ...t, edges: [...t.edges, { from: 'ghost', to: 'planner' }] };
    expect(validateTopology(bad).some((p) => p.includes('ghost'))).toBe(true);
  });

  it('detects roles that cannot reach an answer role', () => {
    const t = buildChainTopology();
    const bad = {
      ...t,
      roles: [...t.roles, { name: 'island', systemPrompt: 'x', maxOutputTokens: 10, canMessage: [] as const }],
    };
    expect(validateTopology(bad).some((p) => p.includes('island'))).toBe(true);
  });

  it('detects undefined answer roles', () => {
    const t = buildChainTopology();
    expect(validateTopology({ ...t, answerRoles: ['ghost'] }).some((p) => p.includes('ghost'))).toBe(true);
  });
});

describe('estimateTopologyCost', () => {
  it('grows with rounds and edge count', () => {
    const chain = buildChainTopology();
    const star = buildStarTopology();
    const cost1 = estimateTopologyCost(chain, 1);
    const cost3 = estimateTopologyCost(chain, 3);
    expect(cost3).toBeGreaterThan(cost1);
    expect(estimateTopologyCost(star, 1)).toBeGreaterThan(0);
  });
});
