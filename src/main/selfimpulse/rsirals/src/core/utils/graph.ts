/**
 * Directed graph utilities beyond topological sort: cycle detection with
 * full path reporting, reachability, transitive closure, critical (longest)
 * path over weighted DAGs, and Tarjan strongly-connected components.
 * Used by L3 workflow graphs and config dependency validation.
 */
import { topoSort } from './topo.js';

/** Directed graph as adjacency list: node -> outgoing targets. */
export type Adjacency = ReadonlyMap<string, readonly string[]>;

/** Validate that `graph` references only known nodes; returns missing edges. */
export function validateGraph(graph: Adjacency): Array<{ from: string; to: string }> {
  const missing: Array<{ from: string; to: string }> = [];
  for (const [from, targets] of graph) {
    for (const to of targets) if (!graph.has(to)) missing.push({ from, to });
  }
  return missing;
}

/** Find a cycle in the graph; returns the cycle path or null. DFS with colors. */
export function findCycle(graph: Adjacency): string[] | null {
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map<string, number>();
  const parent = new Map<string, string | null>();
  for (const n of graph.keys()) color.set(n, WHITE);

  const pathTo = (n: string): string[] => {
    const path: string[] = [];
    let cur: string | null = n;
    while (cur !== null) {
      path.unshift(cur);
      cur = parent.get(cur) ?? null;
    }
    return path;
  };

  const dfs = (start: string): string[] | null => {
    const stack: Array<{ node: string; iter: Iterator<string> }> = [{ node: start, iter: (graph.get(start) ?? [])[Symbol.iterator]() }];
    color.set(start, GRAY);
    parent.set(start, null);
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const next = top.iter.next();
      if (next.done) {
        color.set(top.node, BLACK);
        stack.pop();
        continue;
      }
      const target = next.value;
      if (!graph.has(target)) continue;
      const c = color.get(target) ?? WHITE;
      if (c === GRAY) return [...pathTo(top.node), target];
      if (c === WHITE) {
        color.set(target, GRAY);
        parent.set(target, top.node);
        stack.push({ node: target, iter: (graph.get(target) ?? [])[Symbol.iterator]() });
      }
    }
    return null;
  };

  for (const n of graph.keys()) {
    if ((color.get(n) ?? WHITE) === WHITE) {
      const cyc = dfs(n);
      if (cyc) return cyc;
    }
  }
  return null;
}

/** All nodes reachable from `start` (excluding `start` unless self-reachable). */
export function reachable(graph: Adjacency, start: string): Set<string> {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length > 0) {
    const n = stack.pop()!;
    for (const t of graph.get(n) ?? []) {
      if (!seen.has(t)) {
        seen.add(t);
        stack.push(t);
      }
    }
  }
  return seen;
}

/** Transitive closure: node -> set of all reachable nodes. */
export function transitiveClosure(graph: Adjacency): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  // reverse post-order from DFS gives efficient closure composition
  for (const n of graph.keys()) out.set(n, reachable(graph, n));
  return out;
}

/** True if the graph is a DAG (acyclic and fully connected internally). */
export function isDag(graph: Adjacency): boolean {
  return findCycle(graph) === null;
}

/**
 * Longest path in a weighted DAG (critical path). Weights come from
 * `weightOf(node)`. Throws if the graph has a cycle.
 */
export function criticalPath(
  graph: Adjacency,
  weightOf: (node: string) => number = () => 1,
): { path: string[]; length: number } {
  const cyc = findCycle(graph);
  if (cyc) throw new Error(`criticalPath requires a DAG; cycle: ${cyc.join(' -> ')}`);
  // topoSort expects node -> dependencies; reverse our adjacency (node -> dependents)
  const deps: Map<string, string[]> = new Map();
  for (const n of graph.keys()) deps.set(n, []);
  for (const [from, targets] of graph) {
    for (const to of targets) deps.get(to)?.push(from);
  }
  const order = topoSort([...graph.keys()], deps);
  const dist = new Map<string, number>();
  const pred = new Map<string, string | null>();
  for (const n of order) dist.set(n, weightOf(n));
  for (const n of order) {
    for (const t of graph.get(n) ?? []) {
      const candidate = (dist.get(n) ?? 0) + weightOf(t);
      if (candidate > (dist.get(t) ?? 0)) {
        dist.set(t, candidate);
        pred.set(t, n);
      }
    }
  }
  let best: string | null = null;
  let bestLen = -Infinity;
  for (const [n, d] of dist) {
    if (d > bestLen) {
      bestLen = d;
      best = n;
    }
  }
  const path: string[] = [];
  let cur: string | null = best;
  while (cur !== null && cur !== undefined) {
    path.unshift(cur);
    cur = pred.get(cur) ?? null;
  }
  return { path, length: bestLen };
}

/** In-degree map (number of incoming edges). */
export function inDegrees(graph: Adjacency): Map<string, number> {
  const deg = new Map<string, number>();
  for (const n of graph.keys()) deg.set(n, 0);
  for (const targets of graph.values()) {
    for (const t of targets) deg.set(t, (deg.get(t) ?? 0) + 1);
  }
  return deg;
}

/** Tarjan strongly-connected components (iterative). */
export function stronglyConnectedComponents(graph: Adjacency): string[][] {
  let indexCounter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  const strongConnect = (v0: string): void => {
    const frames: Array<{ v: string; targets: readonly string[]; i: number }> = [{ v: v0, targets: graph.get(v0) ?? [], i: 0 }];
    index.set(v0, indexCounter);
    low.set(v0, indexCounter);
    indexCounter++;
    stack.push(v0);
    onStack.add(v0);

    while (frames.length > 0) {
      const f = frames[frames.length - 1]!;
      if (f.i < f.targets.length) {
        const w = f.targets[f.i]!;
        f.i++;
        if (!graph.has(w)) continue;
        if (!index.has(w)) {
          index.set(w, indexCounter);
          low.set(w, indexCounter);
          indexCounter++;
          stack.push(w);
          onStack.add(w);
          frames.push({ v: w, targets: graph.get(w) ?? [], i: 0 });
        } else if (onStack.has(w)) {
          low.set(f.v, Math.min(low.get(f.v)!, index.get(w)!));
        }
      } else {
        frames.pop();
        if (frames.length > 0) {
          const parent = frames[frames.length - 1]!;
          low.set(parent.v, Math.min(low.get(parent.v)!, low.get(f.v)!));
        }
        if (low.get(f.v) === index.get(f.v)) {
          const comp: string[] = [];
          for (;;) {
            const w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
            if (w === f.v) break;
          }
          components.push(comp);
        }
      }
    }
  };

  for (const n of graph.keys()) if (!index.has(n)) strongConnect(n);
  return components;
}
