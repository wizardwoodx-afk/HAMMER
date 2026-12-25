// RoleGraph: validated directed graph over team roles (MASS arXiv:2610.12176).
// Provides cycle detection, topological execution order, capability queries
// and graph algebra (compose, restrict, clone) used by topology builders and
// workflow-search operators to reason about role graphs structurally.

import type { TeamTopology, TopologyEdges, RoleSpec } from '../types.js';
import { ValidationError } from '../errors.js';

export interface RoleGraph {
  readonly nodes: readonly string[];
  readonly edges: TopologyEdges;
}

/** Build a role graph from a topology; throws on unknown endpoint roles. */
export function buildRoleGraph(topology: TeamTopology): RoleGraph {
  const names = new Set(topology.roles.map((r) => r.name));
  for (const edge of topology.edges) {
    if (!names.has(edge.from) || !names.has(edge.to)) {
      throw new ValidationError(
        `role graph edge ${edge.from}->${edge.to} references an unknown role`,
        { roles: [...names] },
      );
    }
    if (edge.from === edge.to) {
      throw new ValidationError(`role graph contains self-loop on '${edge.from}'`);
    }
  }
  // answerRoles must be actual roles
  for (const a of topology.answerRoles) {
    if (!names.has(a)) {
      throw new ValidationError(`answerRole '${a}' is not a team role`, { roles: [...names] });
    }
  }
  return { nodes: [...names], edges: topology.edges };
}

/** Detect cycles via iterative DFS with color marking. Returns cycle path if found. */
export function findCycle(graph: RoleGraph): readonly string[] | undefined {
  const adj = adjacency(graph);
  const color = new Map<string, 0 | 1 | 2>(); // 0 white 1 gray 2 black
  for (const n of graph.nodes) color.set(n, 0);
  const stack: string[] = [];

  const visit = (u: string): readonly string[] | undefined => {
    color.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v);
      if (c === 1) {
        const at = stack.indexOf(v);
        return stack.slice(at === -1 ? 0 : at);
      }
      if (c === 0) {
        const cyc = visit(v);
        if (cyc) return cyc;
      }
    }
    stack.pop();
    color.set(u, 2);
    return undefined;
  };

  for (const n of graph.nodes) {
    if (color.get(n) === 0) {
      const cyc = visit(n);
      if (cyc) return cyc;
    }
  }
  return undefined;
}

/** Kahn topological order; throws ValidationError when cyclic. */
export function topologicalOrder(graph: RoleGraph): readonly string[] {
  const adj = adjacency(graph);
  const indeg = new Map<string, number>(graph.nodes.map((n) => [n, 0]));
  for (const e of graph.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const ready = graph.nodes.filter((n) => indeg.get(n) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    const n = ready.shift()!;
    order.push(n);
    for (const v of adj.get(n) ?? []) {
      const d = (indeg.get(v) ?? 0) - 1;
      indeg.set(v, d);
      if (d === 0) ready.push(v);
    }
  }
  if (order.length !== graph.nodes.length) {
    throw new ValidationError('role graph is cyclic; no topological order exists');
  }
  // stable: preserve original node order among equal ranks
  return order;
}

/** Outgoing neighbors map. */
export function adjacency(graph: RoleGraph): Map<string, string[]> {
  const adj = new Map<string, string[]>(graph.nodes.map((n) => [n, []]));
  for (const e of graph.edges) {
    if (adj.has(e.from)) adj.get(e.from)!.push(e.to);
  }
  return adj;
}

/** Roles that can address `role` (its upstream contributors). */
export function upstreamOf(graph: RoleGraph, role: string): readonly string[] {
  return graph.edges.filter((e) => e.to === role).map((e) => e.from);
}

/** Roles that receive from `role`. */
export function downstreamOf(graph: RoleGraph, role: string): readonly string[] {
  return adjacency(graph).get(role) ?? [];
}

/** Roles with no incoming edges — the entry points of the workflow. */
export function entryRoles(graph: RoleGraph): readonly string[] {
  const hasIncoming = new Set(graph.edges.map((e) => e.to));
  return graph.nodes.filter((n) => !hasIncoming.has(n));
}

/** Roles with no outgoing edges except toward answer roles — leaf workers. */
export function leafRoles(graph: RoleGraph): readonly string[] {
  return graph.nodes.filter((n) => downstreamOf(graph, n).length === 0);
}

/**
 * Message-permission check honoring both topology edges and per-role
 * `canMessage` declarations. '*' overrides the edge restriction.
 */
export function canSend(topology: TeamTopology, from: string, to: string): boolean {
  if (from === to) return false;
  const role = topology.roles.find((r) => r.name === from);
  if (!role) return false;
  if (role.canMessage === '*') return true;
  if (role.canMessage.includes(to)) return true;
  return topology.edges.some((e) => e.from === from && e.to === to);
}

/** Compose two graphs sharing at least one node name (union of nodes/edges). */
export function composeGraphs(a: RoleGraph, b: RoleGraph): RoleGraph {
  const nodes = [...new Set([...a.nodes, ...b.nodes])];
  const edgeKey = (e: { from: string; to: string }) => `${e.from}->${e.to}`;
  const seen = new Set(a.edges.map(edgeKey));
  const edges = [...a.edges];
  for (const e of b.edges) {
    if (!seen.has(edgeKey(e))) {
      edges.push(e);
      seen.add(edgeKey(e));
    }
  }
  return { nodes, edges };
}

/** Restrict a graph to a subset of roles (induced subgraph). */
export function restrictGraph(graph: RoleGraph, keep: readonly string[]): RoleGraph {
  const set = new Set(keep);
  return {
    nodes: graph.nodes.filter((n) => set.has(n)),
    edges: graph.edges.filter((e) => set.has(e.from) && set.has(e.to)),
  };
}

/** Structural signature: canonical serialized graph for dedupe in search. */
export function graphSignature(graph: RoleGraph): string {
  const nodes = [...graph.nodes].sort();
  const edges = graph.edges.map((e) => `${e.from}>${e.to}`).sort();
  return `${nodes.join(',')}|${edges.join(',')}`;
}

/** Depth from entry roles (longest path); used for round budgeting. */
export function graphDepth(graph: RoleGraph): number {
  const adj = adjacency(graph);
  const memo = new Map<string, number>();
  const depth = (n: string, visiting: Set<string>): number => {
    if (memo.has(n)) return memo.get(n)!;
    if (visiting.has(n)) return 0; // cycle handled by findCycle upstream
    visiting.add(n);
    let d = 0;
    for (const v of adj.get(n) ?? []) d = Math.max(d, depth(v, visiting) + 1);
    visiting.delete(n);
    memo.set(n, d);
    return d;
  };
  let max = 0;
  for (const n of graph.nodes) max = Math.max(max, depth(n, new Set()));
  return max;
}

/** Suggest round budget from graph structure: 1 round per depth level. */
export function suggestedRounds(graph: RoleGraph, maxRoundsCap = 8): number {
  return Math.min(maxRoundsCap, Math.max(1, graphDepth(graph)));
}

/** Convert a plain role list (no edges) into a fully-connected broadcast graph. */
export function broadcastGraph(roles: readonly RoleSpec[]): RoleGraph {
  const names = roles.map((r) => r.name);
  const edges: Array<{ from: string; to: string }> = [];
  for (const a of names) for (const b of names) if (a !== b) edges.push({ from: a, to: b });
  return { nodes: names, edges };
}
