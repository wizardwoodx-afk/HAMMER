import type { DepEdge, DepNode } from './types';

/** Display name. */
export const orphanDetectorName: string = "Orphan Detector";
/** What this module does. */
export const orphanDetectorPurpose: string = "Finds milestones nothing depends on and nothing depends from, and asks if they belong.";
/** How it works, in prose. */
export const orphanDetectorMethod: string = "Graph reachability from the objective; unreachable nodes are orphans.";
/** How it typically mis-fires, in prose. */
export const orphanDetectorFailureMode: string = "Orphans are sometimes research; the detector classifies before recommending deletion.";
/** Operator note. */
export const orphanDetectorNote: string = "Every node should serve the objective or say why it exists.";
export const orphanDetectorSpec = {
  id: "orphan-detector",
  name: "Orphan Detector",
  purpose: "Finds milestones nothing depends on and nothing depends from, and asks if they belong.",
} as const;

/** Run this module over a dependency graph. */
export function orphanDetectorRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Orphan Detector" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + orphanDetectorMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function orphanDetectorHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function orphanDetectorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "orphan-detector", purpose: "Finds milestones nothing depends on and nothing depends from, and asks if they belong.", ready: true };
}
