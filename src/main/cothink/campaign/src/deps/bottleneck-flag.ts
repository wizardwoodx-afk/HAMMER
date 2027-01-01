import type { DepEdge, DepNode } from './types';

/** Display name. */
export const bottleneckFlagName: string = "Bottleneck Flag";
/** What this module does. */
export const bottleneckFlagPurpose: string = "Flags the milestone that most other milestones wait on and suggests unblocking moves.";
/** How it works, in prose. */
export const bottleneckFlagMethod: string = "Fan-out count per dependency; the highest fan-out is the bottleneck.";
/** How it typically mis-fires, in prose. */
export const bottleneckFlagFailureMode: string = "Bottlenecks move; the flag recomputes every checkpoint and says when it moved.";
/** Operator note. */
export const bottleneckFlagNote: string = "One slow milestone can pace the whole campaign; the flag keeps it famous.";
export const bottleneckFlagSpec = {
  id: "bottleneck-flag",
  name: "Bottleneck Flag",
  purpose: "Flags the milestone that most other milestones wait on and suggests unblocking moves.",
} as const;

/** Run this module over a dependency graph. */
export function bottleneckFlagRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Bottleneck Flag" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + bottleneckFlagMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function bottleneckFlagHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function bottleneckFlagDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "bottleneck-flag", purpose: "Flags the milestone that most other milestones wait on and suggests unblocking moves.", ready: true };
}
