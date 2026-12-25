// Pure dependency-graph algorithms for the long-horizon module.
//
// Nodes reference the ids they depend on. Edges point from a node to its
// dependencies; the algorithms never touch storage or the clock.

/** A node view accepted by the graph algorithms. */
export interface DagNodeView {
  readonly id: string;
  readonly dependsOn: readonly string[];
}

/**
 * Detect a cycle with three-colour DFS and return the closing path, first id
 * equal to last. Dangling dependency ids are skipped: a node that is not in
 * the graph cannot take part in a cycle.
 */
export function detectCycle(nodes: readonly DagNodeView[]): string[] | null {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const depsById = new Map<string, readonly string[]>();
  for (const node of nodes) depsById.set(node.id, node.dependsOn);
  const color = new Map<string, number>();
  const path: string[] = [];
  let cycle: string[] | null = null;

  const visit = (id: string): void => {
    if (cycle !== null) return;
    color.set(id, GRAY);
    path.push(id);
    for (const dep of depsById.get(id) ?? []) {
      if (!depsById.has(dep)) continue;
      const shade = color.get(dep) ?? WHITE;
      if (shade === GRAY) {
        const start = path.indexOf(dep);
        cycle = [...path.slice(start), dep];
        return;
      }
      if (shade === WHITE) {
        visit(dep);
        if (cycle !== null) return;
      }
    }
    path.pop();
    color.set(id, BLACK);
  };

  for (const node of nodes) {
    if ((color.get(node.id) ?? WHITE) === WHITE) {
      visit(node.id);
      if (cycle !== null) break;
    }
  }
  return cycle;
}

/**
 * Kahn topological order with creation-order stability. Zero in-degree nodes
 * enter the queue in input order and the queue drains FIFO. Returns null when
 * a cycle leaves nodes unresolved.
 */
export function topologicalOrder(nodes: readonly DagNodeView[]): string[] | null {
  const ids = new Set<string>();
  for (const node of nodes) ids.add(node.id);
  const dependents = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const node of nodes) {
    if (!inDegree.has(node.id)) inDegree.set(node.id, 0);
  }
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      if (!ids.has(dep)) continue;
      const bucket = dependents.get(dep);
      if (bucket !== undefined) bucket.push(node.id);
      else dependents.set(dep, [node.id]);
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
    }
  }
  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) queue.push(node.id);
  }
  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    order.push(current);
    for (const next of dependents.get(current) ?? []) {
      const remaining = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }
  return order.length === nodes.length ? order : null;
}

/**
 * Number of topological levels (longest dependency chain): zero for an empty
 * graph, one for a flat graph. Memoized; callers pass acyclic graphs.
 */
export function graphDepth(nodes: readonly DagNodeView[]): number {
  const depsById = new Map<string, readonly string[]>();
  for (const node of nodes) depsById.set(node.id, node.dependsOn);
  const cache = new Map<string, number>();
  const depthOf = (id: string): number => {
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    let level = 1;
    for (const dep of depsById.get(id) ?? []) {
      if (depsById.has(dep)) level = Math.max(level, depthOf(dep) + 1);
    }
    cache.set(id, level);
    return level;
  };
  let depth = 0;
  for (const node of nodes) depth = Math.max(depth, depthOf(node.id));
  return depth;
}
