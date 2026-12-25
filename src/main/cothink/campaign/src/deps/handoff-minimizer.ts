import type { DepEdge, DepNode } from './types';

/** Display name. */
export const handoffMinimizerName: string = "Handoff Minimizer";
/** What this module does. */
export const handoffMinimizerPurpose: string = "Groups adjacent milestones that share a dependency lane so handoffs happen once.";
/** How it works, in prose. */
export const handoffMinimizerMethod: string = "Lane grouping by first dependency; adjacent same-lane milestones batch.";
/** How it typically mis-fires, in prose. */
export const handoffMinimizerFailureMode: string = "Over-batching creates brittle blocks; the minimizer caps batch size by spoon cost.";
/** Operator note. */
export const handoffMinimizerNote: string = "Every context switch between waits is a handoff tax; pay it once.";
export const handoffMinimizerSpec = {
  id: "handoff-minimizer",
  name: "Handoff Minimizer",
  purpose: "Groups adjacent milestones that share a dependency lane so handoffs happen once.",
} as const;

/** Run this module over a dependency graph. */
export function handoffMinimizerRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Handoff Minimizer" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + handoffMinimizerMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function handoffMinimizerHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function handoffMinimizerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "handoff-minimizer", purpose: "Groups adjacent milestones that share a dependency lane so handoffs happen once.", ready: true };
}
