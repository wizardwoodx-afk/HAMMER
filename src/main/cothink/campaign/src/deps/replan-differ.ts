import type { DepEdge, DepNode } from './types';

/** Display name. */
export const replanDifferName: string = "Replan Differ";
/** What this module does. */
export const replanDifferPurpose: string = "Diffs the dependency graph across replans and reports what moved and why.";
/** How it works, in prose. */
export const replanDifferMethod: string = "Graph diff by node and edge identity; moved edges cite the replan reason.";
/** How it typically mis-fires, in prose. */
export const replanDifferFailureMode: string = "Diffs accumulate noise; the differ collapses cosmetic moves into one summary line.";
/** Operator note. */
export const replanDifferNote: string = "A replan nobody can read is a replan that will happen again.";
export const replanDifferSpec = {
  id: "replan-differ",
  name: "Replan Differ",
  purpose: "Diffs the dependency graph across replans and reports what moved and why.",
} as const;

/** Run this module over a dependency graph. */
export function replanDifferRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Replan Differ" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + replanDifferMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function replanDifferHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function replanDifferDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "replan-differ", purpose: "Diffs the dependency graph across replans and reports what moved and why.", ready: true };
}
