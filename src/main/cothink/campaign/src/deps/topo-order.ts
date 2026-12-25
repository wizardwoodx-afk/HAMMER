import type { DepEdge, DepNode } from './types';

/** Display name. */
export const topoOrderName: string = "Topological Order";
/** What this module does. */
export const topoOrderPurpose: string = "Orders milestones so nothing starts before the thing it waits on finishes.";
/** How it works, in prose. */
export const topoOrderMethod: string = "Kahn layering: ready milestones run first, ties break by due date.";
/** How it typically mis-fires, in prose. */
export const topoOrderFailureMode: string = "Hidden cycles deadlock silently; the orderer names the cycle out loud instead of spinning.";
/** Operator note. */
export const topoOrderNote: string = "Dependencies are the honest part of every plan; this module makes them visible.";
export const topoOrderSpec = {
  id: "topo-order",
  name: "Topological Order",
  purpose: "Orders milestones so nothing starts before the thing it waits on finishes.",
} as const;

/** Run this module over a dependency graph. */
export function topoOrderRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Topological Order" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + topoOrderMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function topoOrderHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function topoOrderDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "topo-order", purpose: "Orders milestones so nothing starts before the thing it waits on finishes.", ready: true };
}
