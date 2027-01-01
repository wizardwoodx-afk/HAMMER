/**
 * Topological sort + DAG utilities (Kahn's algorithm).
 * Used by L4 harness-evolution to order variant dependencies and by the
 * config loader to resolve layered overrides.
 */

export class CycleError extends Error {
  readonly cyclePath: string[];
  constructor(cyclePath: string[]) {
    super(`dependency cycle detected: ${cyclePath.join(' -> ')}`);
    this.name = 'CycleError';
    this.cyclePath = cyclePath;
  }
}

/**
 * Topologically sort nodes given an edge map (node -> nodes it depends on).
 * Deterministic: ties broken by original insertion order.
 * @throws CycleError if the graph has a cycle.
 */
export function topoSort<N extends string>(nodes: readonly N[], deps: ReadonlyMap<N, readonly N[]>): N[] {
  const indegree = new Map<N, number>();
  const dependents = new Map<N, N[]>();
  for (const n of nodes) indegree.set(n, 0);
  for (const n of nodes) {
    for (const d of deps.get(n) ?? []) {
      if (!indegree.has(d)) continue; // tolerate unknown deps (treated as satisfied)
      indegree.set(n, (indegree.get(n) ?? 0) + 1);
      const list = dependents.get(d) ?? [];
      list.push(n);
      dependents.set(d, list);
    }
  }
  const order: N[] = [];
  const queue = nodes.filter((n) => (indegree.get(n) ?? 0) === 0);
  while (queue.length > 0) {
    const n = queue.shift()!;
    order.push(n);
    for (const m of dependents.get(n) ?? []) {
      const d = (indegree.get(m) ?? 0) - 1;
      indegree.set(m, d);
      if (d === 0) queue.push(m);
    }
  }
  if (order.length !== nodes.length) {
    const remaining = nodes.filter((n) => !order.includes(n));
    throw new CycleError(remaining as string[]);
  }
  return order;
}

/**
 * Return the transitive dependency closure of `start` (excluding itself).
 */
export function dependencyClosure<N extends string>(
  start: N,
  deps: ReadonlyMap<N, readonly N[]>,
): N[] {
  const seen = new Set<N>();
  const stack = [...(deps.get(start) ?? [])];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const d of deps.get(n) ?? []) stack.push(d);
  }
  return [...seen];
}
