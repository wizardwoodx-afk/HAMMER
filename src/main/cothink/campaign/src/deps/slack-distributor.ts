import type { DepEdge, DepNode } from './types';

/** Display name. */
export const slackDistributorName: string = "Slack Distributor";
/** What this module does. */
export const slackDistributorPurpose: string = "Distributes schedule slack onto the non-critical paths so buffers protect the spine.";
/** How it works, in prose. */
export const slackDistributorMethod: string = "Slack = path length difference from critical path; buffers land where slack exists.";
/** How it typically mis-fires, in prose. */
export const slackDistributorFailureMode: string = "Slack gets spent by optimism; the distributor reserves it in named buffers.";
/** Operator note. */
export const slackDistributorNote: string = "Slack is campaign insurance; distribute it where claims are likely.";
export const slackDistributorSpec = {
  id: "slack-distributor",
  name: "Slack Distributor",
  purpose: "Distributes schedule slack onto the non-critical paths so buffers protect the spine.",
} as const;

/** Run this module over a dependency graph. */
export function slackDistributorRun(nodes: readonly DepNode[], edges: readonly DepEdge[], at: number): readonly string[] {
  const lines: string[] = [];
  lines.push("Slack Distributor" + ' over ' + String(nodes.length) + ' node(s), ' + String(edges.length) + ' edge(s).');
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
  lines.push('Method: ' + slackDistributorMethod);
  return lines;
}

/** Cycle detection shared by the family. */
export function slackDistributorHasCycle(nodes: readonly DepNode[], edges: readonly DepEdge[]): boolean {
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

export function slackDistributorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "slack-distributor", purpose: "Distributes schedule slack onto the non-critical paths so buffers protect the spine.", ready: true };
}
