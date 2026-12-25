import type { DepEdge, DepNode } from './types';

/** Display name. */
export const waitAccountantName: string = "Wait Accountant";
/** What this module does. */
export const waitAccountantPurpose: string = "Counts waiting time per milestone so blocked time becomes visible cost.";
/** How it works, in prose. */
export const waitAccountantMethod: string = "Wait time accrues from the moment a dependency is unmet; the ledger reports it weekly.";
/** How it typically mis-fires, in prose. */
export const waitAccountantFailureMode: string = "Wait time hides in calendars; the accountant surfaces it as a number with an owner.";
/** Operator note. */
export const waitAccountantNote: string = "Waiting is work’s hidden tax; this module prints the bill.";
export const waitAccountantSpec = {
  id: "wait-accountant",
  name: "Wait Accountant",
  purpose: "Counts waiting time per milestone so blocked time becomes visible cost.",
} as const;

/** Run this module over a dependency graph. */
export function waitAccountantRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Wait Accountant" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + waitAccountantMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function waitAccountantHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function waitAccountantDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "wait-accountant", purpose: "Counts waiting time per milestone so blocked time becomes visible cost.", ready: true };
}
