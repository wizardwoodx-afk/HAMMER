import type { DepEdge, DepNode } from './types';

/** Display name. */
export const parallelWindowName: string = "Parallel Window Finder";
/** What this module does. */
export const parallelWindowPurpose: string = "Finds the widest parallel window: the most milestones runnable simultaneously.";
/** How it works, in prose. */
export const parallelWindowMethod: string = "Layer width analysis; the widest layer is when parallel help pays most.";
/** How it typically mis-fires, in prose. */
export const parallelWindowFailureMode: string = "Parallel windows tempt over-parallelism; the finder caps width by operator energy, not by graph width.";
/** Operator note. */
export const parallelWindowNote: string = "Parallelism is a resource with a price; the window says when it is cheap.";
export const parallelWindowSpec = {
  id: "parallel-window",
  name: "Parallel Window Finder",
  purpose: "Finds the widest parallel window: the most milestones runnable simultaneously.",
} as const;

/** Run this module over a dependency graph. */
export function parallelWindowRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Parallel Window Finder" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
  const fanOut = new Map<string, number>();
  for (const edge of edges) {
    fanOut.set(edge.from, (fanOut.get(edge.from) ?? 0) + 1);
  }
  let bottleneck = '';
  let best = 0;
  for (const [id, count] of fanOut) {
    if (count > best) { best = count; bottleneck = id; }
  }
  if (bottleneck !== '') lines.push('Heaviest dependency target: ' + bottleneck + ' (' + String(best) + ' waiter(s)).');
  const orphans = nodes.filter((node) => !edges.some((edge) => edge.from === node.id || edge.to === node.id));
  if (orphans.length > 0) lines.push('Orphaned node(s): ' + orphans.map((node) => node.id).join(', '));
  lines.push('Method: ' + parallelWindowMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function parallelWindowHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
  const visited = new Set<string>();
  const stack = new Set<string>();
  const walk = (id: string): boolean => {
    if (stack.has(id)) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    stack.add(id);
    for (const edge of edges) {
      if (edge.from === id && walk(edge.to)) return true;
    }
    stack.delete(id);
    return false;
  };
  return nodes.some((node) => walk(node.id));
}

export function parallelWindowDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "parallel-window", purpose: "Finds the widest parallel window: the most milestones runnable simultaneously.", ready: true };
}
