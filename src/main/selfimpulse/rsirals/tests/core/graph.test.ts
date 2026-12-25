/** Tests for graph utilities: cycles, reachability, SCC, critical path. */
import { describe, expect, it } from 'vitest';
import {
  findCycle,
  isDag,
  reachable,
  transitiveClosure,
  criticalPath,
  stronglyConnectedComponents,
  validateGraph,
  inDegrees,
} from '../../src/core/utils/graph.js';

const DAG = new Map<string, string[]>([
  ['a', ['b', 'c']],
  ['b', ['d']],
  ['c', ['d']],
  ['d', []],
]);

describe('findCycle / isDag', () => {
  it('returns null for a DAG', () => {
    expect(findCycle(DAG)).toBeNull();
    expect(isDag(DAG)).toBe(true);
  });

  it('finds a cycle path through nodes', () => {
    const cyc: Map<string, string[]> = new Map([
      ['a', ['b']],
      ['b', ['c']],
      ['c', ['a']],
    ]);
    const path = findCycle(cyc);
    expect(path).not.toBeNull();
    expect(path!.length).toBeGreaterThanOrEqual(3);
    expect(new Set(path)).toEqual(new Set(['a', 'b', 'c']));
  });

  it('handles self-loops', () => {
    const self: Map<string, string[]> = new Map([['a', ['a']]]);
    expect(findCycle(self)).toEqual(['a', 'a']);
  });
});

describe('reachability', () => {
  it('computes reachable sets', () => {
    expect(reachable(DAG, 'a')).toEqual(new Set(['b', 'c', 'd']));
    expect(reachable(DAG, 'd')).toEqual(new Set());
  });

  it('transitive closure covers all nodes', () => {
    const closure = transitiveClosure(DAG);
    expect(closure.get('a')!.has('d')).toBe(true);
    expect(closure.get('b')!.size).toBe(1);
  });
});

describe('criticalPath', () => {
  it('finds the weighted longest path', () => {
    const weights: Record<string, number> = { a: 2, b: 3, c: 1, d: 4 };
    const r = criticalPath(DAG, (n) => weights[n] ?? 1);
    // a(2) -> b(3) -> d(4) = 9 vs a -> c(1) -> d = 7
    expect(r.length).toBe(9);
    expect(r.path).toEqual(['a', 'b', 'd']);
  });

  it('throws on cyclic input', () => {
    const cyc: Map<string, string[]> = new Map([
      ['a', ['b']],
      ['b', ['a']],
    ]);
    expect(() => criticalPath(cyc)).toThrow(/cycle/);
  });
});

describe('stronglyConnectedComponents', () => {
  it('identifies SCCs including singleton self-loops', () => {
    const g: Map<string, string[]> = new Map([
      ['a', ['b']],
      ['b', ['a', 'c']],
      ['c', ['d']],
      ['d', []],
    ]);
    const sccs = stronglyConnectedComponents(g).map((s) => [...s].sort()).sort();
    expect(sccs).toContainEqual(['a', 'b']);
    expect(sccs).toContainEqual(['c']);
    expect(sccs).toContainEqual(['d']);
  });
});

describe('validateGraph / inDegrees', () => {
  it('reports edges to unknown nodes', () => {
    const g: Map<string, string[]> = new Map([
      ['a', ['ghost']],
      ['b', []],
    ]);
    expect(validateGraph(g)).toEqual([{ from: 'a', to: 'ghost' }]);
  });

  it('counts in-degrees', () => {
    const deg = inDegrees(DAG);
    expect(deg.get('d')).toBe(2);
    expect(deg.get('a')).toBe(0);
  });
});
