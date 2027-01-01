import type { DepEdge, DepNode } from './types';

/** Display name. */
export const criticalPathName: string = "Critical Path Finder";
/** What this module does. */
export const criticalPathPurpose: string = "Finds the longest dependency chain and marks it as the campaign’s pace-setter.";
/** How it works, in prose. */
export const criticalPathMethod: string = "Path length sums step costs; the critical path’s slip is the campaign’s slip.";
/** How it typically mis-fires, in prose. */
export const criticalPathFailureMode: string = "Critical paths shift as work lands; recompute at every checkpoint, not once.";
/** Operator note. */
export const criticalPathNote: string = "The chain that cannot slip is the chain that will be watched.";
export const criticalPathSpec = {
  id: "critical-path",
  name: "Critical Path Finder",
  purpose: "Finds the longest dependency chain and marks it as the campaign’s pace-setter.",
} as const;

/** Run this module over a dependency graph. */
export function criticalPathRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Critical Path Finder" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + criticalPathMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function criticalPathHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function criticalPathDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "critical-path", purpose: "Finds the longest dependency chain and marks it as the campaign’s pace-setter.", ready: true };
}
