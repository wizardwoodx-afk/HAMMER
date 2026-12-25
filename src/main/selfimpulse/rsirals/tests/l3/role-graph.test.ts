// Role graph structural tests: validation, cycles, ordering, permissions.

import { describe, it, expect } from 'vitest';
import {
  buildRoleGraph, findCycle, topologicalOrder, upstreamOf, downstreamOf,
  entryRoles, leafRoles, canSend, composeGraphs, restrictGraph, graphSignature,
  graphDepth, suggestedRounds, broadcastGraph,
} from '../../src/l3/teams/role-graph.js';
import { ValidationError } from '../../src/l3/errors.js';

const roles = [
  { name: 'planner', systemPrompt: 'plan', maxOutputTokens: 256, canMessage: ['executor'] as const },
  { name: 'executor', systemPrompt: 'execute', maxOutputTokens: 256, canMessage: ['critic'] as const },
  { name: 'critic', systemPrompt: 'critique', maxOutputTokens: 256, canMessage: ['synthesizer'] as const },
  { name: 'synthesizer', systemPrompt: 'synthesize', maxOutputTokens: 256, canMessage: '*' as const },
];
const edges = [
  { from: 'planner', to: 'executor' },
  { from: 'executor', to: 'critic' },
  { from: 'critic', to: 'synthesizer' },
];
const topo = { kind: 'chain' as const, roles, edges, answerRoles: ['synthesizer'] };

describe('role graph', () => {
  it('builds a graph and validates endpoints', () => {
    const g = buildRoleGraph(topo);
    expect([...g.nodes].sort()).toEqual(['critic', 'executor', 'planner', 'synthesizer']);
    expect(() => buildRoleGraph({ ...topo, edges: [{ from: 'planner', to: 'ghost' }] })).toThrow(ValidationError);
    expect(() => buildRoleGraph({ ...topo, edges: [{ from: 'planner', to: 'planner' }] })).toThrow(ValidationError);
    expect(() => buildRoleGraph({ ...topo, answerRoles: ['missing'] })).toThrow(ValidationError);
  });

  it('detects cycles', () => {
    const cyclic = buildRoleGraph({
      kind: 'custom',
      roles,
      edges: [...edges, { from: 'synthesizer', to: 'planner' }],
      answerRoles: ['synthesizer'],
    });
    const cycle = findCycle(cyclic);
    expect(cycle).toBeDefined();
    expect(cycle!.length).toBeGreaterThan(1);
    expect(() => topologicalOrder(cyclic)).toThrow(/cyclic/);
  });

  it('topologically orders an acyclic graph', () => {
    const order = topologicalOrder(buildRoleGraph(topo));
    expect(order.indexOf('planner')).toBeLessThan(order.indexOf('executor'));
    expect(order.indexOf('executor')).toBeLessThan(order.indexOf('critic'));
    expect(order.indexOf('critic')).toBeLessThan(order.indexOf('synthesizer'));
  });

  it('computes upstream/downstream/entry/leaf sets', () => {
    const g = buildRoleGraph(topo);
    expect(upstreamOf(g, 'critic')).toEqual(['executor']);
    expect(downstreamOf(g, 'critic')).toEqual(['synthesizer']);
    expect(entryRoles(g)).toEqual(['planner']);
    expect(leafRoles(g)).toEqual(['synthesizer']);
  });

  it('respects canMessage + edges for send permission', () => {
    expect(canSend(topo, 'planner', 'executor')).toBe(true);
    expect(canSend(topo, 'planner', 'critic')).toBe(false);
    expect(canSend(topo, 'planner', 'planner')).toBe(false);
    // '*' bypasses edges
    expect(canSend(topo, 'synthesizer', 'planner')).toBe(true);
    expect(canSend(topo, 'ghost', 'planner')).toBe(false);
  });

  it('composes and restricts graphs', () => {
    const a = buildRoleGraph(topo);
    const b: typeof a = { nodes: ['planner', 'reviewer'], edges: [{ from: 'planner', to: 'reviewer' }] };
    const composed = composeGraphs(a, b);
    expect(composed.nodes.length).toBe(5);
    expect(composed.edges.length).toBe(4);
    const restricted = restrictGraph(composed, ['planner', 'executor', 'reviewer']);
    expect([...restricted.nodes].sort()).toEqual(['executor', 'planner', 'reviewer']);
    expect(restricted.edges.length).toBe(2);
  });

  it('signatures are canonical and depth drives round budgets', () => {
    const g1 = buildRoleGraph(topo);
    const g2 = buildRoleGraph(topo);
    expect(graphSignature(g1)).toBe(graphSignature(g2));
    expect(graphDepth(g1)).toBe(3);
    expect(suggestedRounds(g1)).toBe(3);
    expect(suggestedRounds(g1, 2)).toBe(2);
  });

  it('broadcastGraph connects everyone', () => {
    const g = broadcastGraph(roles.slice(0, 3));
    expect(g.edges.length).toBe(6);
  });
});
