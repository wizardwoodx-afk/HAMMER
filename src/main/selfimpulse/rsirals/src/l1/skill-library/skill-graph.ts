/**
 * SkillGraph — dependency graph over the skill library (composition DAG from
 * `subskillIds` plus merge provenance from `mergedFrom`). Provides cycle
 * detection, topological composition ordering, ancestor/descendant queries and
 * deprecation impact analysis: which skills break when a node is removed.
 */
import type { SkillEntry } from '../schemas/skill.js';
import { SkillValidationFailedError } from '../errors.js';

export interface SkillGraphNode {
  skillId: string;
  name: string;
  status: SkillEntry['status'];
  /** Edges: composition dependencies (this skill requires the target). */
  requires: string[];
  /** Merge provenance edges (this skill absorbed the target). */
  mergedFrom: string[];
  isMeta: boolean;
}

export interface SkillGraphStats {
  nodes: number;
  edges: number;
  /** Nodes nothing depends on (composition roots). */
  roots: string[];
  /** Nodes with no dependencies (leaf procedures). */
  leaves: string[];
  /** Depth of the deepest composition chain. */
  maxDepth: number;
  cycles: string[][];
}

/** Build graph nodes from registry entries (skips dangling references). */
export function buildGraph(entries: SkillEntry[]): Map<string, SkillGraphNode> {
  const ids = new Set(entries.map((e) => e.id));
  const graph = new Map<string, SkillGraphNode>();
  for (const e of entries) {
    graph.set(e.id, {
      skillId: e.id,
      name: e.metadata.name,
      status: e.status,
      requires: e.metadata.subskillIds.filter((id) => ids.has(id)),
      mergedFrom: e.metadata.mergedFrom.filter((id) => ids.has(id)),
      isMeta: e.metadata.isMeta,
    });
  }
  return graph;
}

/**
 * Detect composition cycles via iterative DFS with colors. Each cycle is
 * returned as an id path (first node repeated at the end). Cycles are invalid
 * for Save (a skill cannot be part of its own composition).
 */
export function findCycles(graph: Map<string, SkillGraphNode>): string[][] {
  const color = new Map<string, 0 | 1 | 2>(); // 0 white, 1 gray, 2 black
  const parent = new Map<string, string>();
  const cycles: string[][] = [];
  for (const start of graph.keys()) {
    if (color.get(start) === 2) continue;
    const stack: Array<{ node: string; iter: Iterator<string> }> = [{ node: start, iter: graph.get(start)!.requires[Symbol.iterator]() }];
    color.set(start, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const next = top.iter.next();
      if (next.done) {
        color.set(top.node, 2);
        stack.pop();
        continue;
      }
      const dep = next.value;
      const depColor = color.get(dep) ?? 0;
      if (depColor === 1) {
        // gray node on the current stack → cycle; reconstruct the path.
        const path: string[] = [dep];
        let cur = top.node;
        while (cur !== dep && cur !== undefined) {
          path.push(cur);
          cur = parent.get(cur)!;
        }
        path.push(dep);
        cycles.push(path);
      } else if (depColor === 0 && graph.has(dep)) {
        color.set(dep, 1);
        parent.set(dep, top.node);
        stack.push({ node: dep, iter: graph.get(dep)!.requires[Symbol.iterator]() });
      }
    }
  }
  return cycles;
}

/**
 * Topological order over composition dependencies (dependencies first). Throws
 * SkillValidationFailedError when the graph contains a cycle — a composed
 * skill cannot be ordered.
 */
export function topologicalOrder(graph: Map<string, SkillGraphNode>): string[] {
  const cycles = findCycles(graph);
  if (cycles.length > 0) {
    throw new SkillValidationFailedError('skill composition graph contains cycles', {
      cycles: cycles.map((c) => c.join('->')),
    });
  }
  // Kahn's algorithm treating `requires` as in-edges (dependencies first).
  const dependents = new Map<string, string[]>();
  for (const [id, node] of graph) {
    for (const dep of node.requires) {
      const arr = dependents.get(dep) ?? [];
      arr.push(id);
      dependents.set(dep, arr);
    }
  }
  const indeg = new Map<string, number>();
  for (const [id, node] of graph) indeg.set(id, node.requires.length);
  const queue = [...graph.keys()].filter((id) => indeg.get(id) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const dependent of dependents.get(id) ?? []) {
      indeg.set(dependent, (indeg.get(dependent) ?? 0) - 1);
      if (indeg.get(dependent) === 0) queue.push(dependent);
    }
  }
  if (order.length !== graph.size) {
    throw new SkillValidationFailedError('topological sort did not cover all nodes');
  }
  return order;
}

/** All skills that transitively depend on `skillId` (direct + indirect). */
export function dependentsOf(graph: Map<string, SkillGraphNode>, skillId: string): string[] {
  const found = new Set<string>();
  const queue = [skillId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const [id, node] of graph) {
      if ((node.requires.includes(cur) || node.mergedFrom.includes(cur)) && !found.has(id)) {
        found.add(id);
        queue.push(id);
      }
    }
  }
  return [...found];
}

/** All skills `skillId` transitively requires (its composition closure). */
export function dependenciesOf(graph: Map<string, SkillGraphNode>, skillId: string): string[] {
  const found = new Set<string>();
  const queue = [...(graph.get(skillId)?.requires ?? [])];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (found.has(cur)) continue;
    found.add(cur);
    queue.push(...(graph.get(cur)?.requires ?? []));
  }
  return [...found];
}

export interface DeprecationImpact {
  skillId: string;
  /** Skills that would be orphaned by deprecating this skill. */
  affectedSkills: Array<{ skillId: string; name: string; status: SkillEntry['status'] }>;
  /** Whether removing it would break any *active* composed skill. */
  breaksActive: boolean;
  severity: 'none' | 'low' | 'high';
}

/**
 * EDGE-aware deprecation impact analysis: before deleting/downweighting a
 * skill, check which composed skills reference it and how severe the impact is.
 */
export function deprecationImpact(graph: Map<string, SkillGraphNode>, skillId: string): DeprecationImpact {
  const affected = dependentsOf(graph, skillId)
    .filter((id) => id !== skillId)
    .map((id) => {
      const n = graph.get(id)!;
      return { skillId: id, name: n.name, status: n.status };
    });
  const breaksActive = affected.some((a) => a.status === 'active' || a.status === 'draft');
  return {
    skillId,
    affectedSkills: affected,
    breaksActive,
    severity: affected.length === 0 ? 'none' : breaksActive ? 'high' : 'low',
  };
}

/** Aggregate stats for telemetry/reporting. */
export function graphStats(graph: Map<string, SkillGraphNode>): SkillGraphStats {
  const edges = [...graph.values()].reduce((s, n) => s + n.requires.length + n.mergedFrom.length, 0);
  const hasIncoming = (id: string): boolean =>
    [...graph.values()].some((n) => n.requires.includes(id) || n.mergedFrom.includes(id));
  const roots = [...graph.keys()].filter((id) => !hasIncoming(id));
  const leaves = [...graph.keys()].filter((id) => (graph.get(id)?.requires.length ?? 0) === 0);
  // Max chain depth via memoized DFS (safe: cycles make depth undefined → -1).
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return -1;
    visiting.add(id);
    const deps = graph.get(id)?.requires ?? [];
    const d = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(depthOf));
    visiting.delete(id);
    depth.set(id, d);
    return d;
  };
  let maxDepth = 0;
  for (const id of graph.keys()) maxDepth = Math.max(maxDepth, depthOf(id));
  return {
    nodes: graph.size,
    edges,
    roots,
    leaves,
    maxDepth,
    cycles: findCycles(graph),
  };
}
