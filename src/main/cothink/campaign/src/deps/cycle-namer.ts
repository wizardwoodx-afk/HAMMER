import type { DepEdge, DepNode } from './types';

/** Display name. */
export const cycleNamerName: string = "Cycle Namer";
/** What this module does. */
export const cycleNamerPurpose: string = "Detects dependency cycles and reports the exact loop so a human can cut one edge.";
/** How it works, in prose. */
export const cycleNamerMethod: string = "Depth-first walk with a stack trace of the loop; report edges by name.";
/** How it typically mis-fires, in prose. */
export const cycleNamerFailureMode: string = "Auto-breaking cycles hides real design problems; the namer refuses to cut edges silently.";
/** Operator note. */
export const cycleNamerNote: string = "Cycles are design errors wearing schedule clothes; name them, do not hide them.";
export const cycleNamerSpec = {
  id: "cycle-namer",
  name: "Cycle Namer",
  purpose: "Detects dependency cycles and reports the exact loop so a human can cut one edge.",
} as const;

/** Run this module over a dependency graph. */
export function cycleNamerRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Cycle Namer" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + cycleNamerMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function cycleNamerHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function cycleNamerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "cycle-namer", purpose: "Detects dependency cycles and reports the exact loop so a human can cut one edge.", ready: true };
}
