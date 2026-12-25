/**
 * Workflow graph utilities for the harness: the `workflow` field is a DAG over
 * the canonical stages; evolution patches operate on nodes, so this module
 * provides the graph algebra — dependency validation (no cycles, stages must
 * be reachable in canonical order), a linear execution plan, node patching
 * with dependency preservation, and graph diffs (patch body for the L4
 * proposer). Pure functions over the harness's WorkflowNode[] data.
 */
import { CANONICAL_STAGES, type HarnessDefinition, type WorkflowNode } from './harness.js';

export class WorkflowGraphError extends Error {
  constructor(issues: string[]) {
    super(`invalid workflow graph: ${issues.join('; ')}`);
    this.name = 'WorkflowGraphError';
  }
}

/** Validate a workflow DAG: unique ids, no cycles, all deps exist. */
export function validateWorkflowGraph(nodes: readonly WorkflowNode[]): void {
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) issues.push(`duplicate node id '${n.id}'`);
    ids.add(n.id);
  }
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      if (!ids.has(dep)) issues.push(`node '${n.id}' depends on unknown node '${dep}'`);
    }
  }
  if (issues.length > 0) throw new WorkflowGraphError(issues);
  // Cycle detection via DFS coloring.
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const color = new Map<string, 0 | 1 | 2>();
  const visit = (id: string, stack: string[]): void => {
    const c = color.get(id) ?? 0;
    if (c === 2) return;
    if (c === 1) {
      issues.push(`cycle: ${[...stack, id].join(' → ')}`);
      return;
    }
    color.set(id, 1);
    for (const dep of byId.get(id)?.dependsOn ?? []) visit(dep, [...stack, id]);
    color.set(id, 2);
  };
  for (const n of nodes) visit(n.id, []);
  if (issues.length > 0) throw new WorkflowGraphError(issues);
}

/**
 * A linear execution plan: topologically sorted nodes where every stage kind
 * appears in canonical order (perceive before retrieve before plan ...). This
 * is the contract the agent run loop actually executes; a graph whose
 * topological order violates stage order cannot drive a sane episode.
 */
export function executionPlan(nodes: readonly WorkflowNode[]): WorkflowNode[] {
  validateWorkflowGraph(nodes);
  const stageRank = new Map<string, number>(CANONICAL_STAGES.map((s, i) => [s, i]));
  const remaining = new Map(nodes.map((n) => [n.id, n]));
  const done = new Set<string>();
  const plan: WorkflowNode[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((n) => n.dependsOn.every((d) => done.has(d)));
    if (ready.length === 0) {
      throw new WorkflowGraphError(['no schedulable node remains (unreachable cycle)']);
    }
    // Stable: within a ready batch, order by canonical stage rank then input order.
    ready.sort((a, b) =>
      (stageRank.get(a.kind) ?? 99) - (stageRank.get(b.kind) ?? 99),
    );
    for (const n of ready) {
      plan.push(n);
      done.add(n.id);
      remaining.delete(n.id);
    }
  }
  const kinds = plan.map((n) => n.kind);
  const firstIdx = new Map<string, number>();
  kinds.forEach((k, i) => {
    if (!firstIdx.has(k)) firstIdx.set(k, i);
  });
  const ordered = CANONICAL_STAGES.filter((s) => firstIdx.has(s)).map((s) => firstIdx.get(s)!);
  const sorted = [...ordered].sort((a, b) => a - b);
  if (ordered.join(',') !== sorted.join(',')) {
    throw new WorkflowGraphError([`stage order violated: ${kinds.join(' → ')}`]);
  }
  return plan;
}

/** Patch one node; the result must keep the graph executable (fail-closed). */
export function patchWorkflowNode(
  workflow: readonly WorkflowNode[],
  nodeId: string,
  next: Partial<Pick<WorkflowNode, 'binding' | 'dependsOn' | 'kind'>>,
): WorkflowNode[] {
  if (!workflow.some((n) => n.id === nodeId)) {
    throw new WorkflowGraphError([`unknown node '${nodeId}'`]);
  }
  const patched = workflow.map((n) => (n.id === nodeId ? { ...n, ...next, id: n.id } : n));
  executionPlan(patched); // throws when the patch breaks scheduling
  return patched;
}

/**
 * Graph-level diff: added/removed nodes and binding changes. Dependency-only
 * changes are reported too — they change scheduling even when bindings match.
 */
export interface WorkflowDiff {
  readonly added: string[];
  readonly removed: string[];
  readonly bindingChanged: Array<{ id: string; from: string; to: string }>;
  readonly depsChanged: Array<{ id: string; from: string[]; to: string[] }>;
}

export function diffWorkflows(oldW: readonly WorkflowNode[], nextW: readonly WorkflowNode[]): WorkflowDiff {
  const oldById = new Map(oldW.map((n) => [n.id, n]));
  const nextById = new Map(nextW.map((n) => [n.id, n]));
  const added = nextW.filter((n) => !oldById.has(n.id)).map((n) => n.id);
  const removed = oldW.filter((n) => !nextById.has(n.id)).map((n) => n.id);
  const bindingChanged = [];
  const depsChanged = [];
  for (const n of nextW) {
    const prev = oldById.get(n.id);
    if (!prev) continue;
    if (prev.binding !== n.binding) bindingChanged.push({ id: n.id, from: prev.binding, to: n.binding });
    if (JSON.stringify(prev.dependsOn) !== JSON.stringify(n.dependsOn)) {
      depsChanged.push({ id: n.id, from: prev.dependsOn, to: n.dependsOn });
    }
  }
  return { added, removed, bindingChanged, depsChanged };
}

/** A harness whose workflow is executable — run before adopting a variant. */
export function assertExecutableWorkflow(harness: HarnessDefinition): WorkflowNode[] {
  const plan = executionPlan(harness.workflow);
  const kinds = new Set(plan.map((n) => n.kind));
  for (const stage of CANONICAL_STAGES) {
    if (!kinds.has(stage)) {
      throw new WorkflowGraphError([`plan does not execute stage '${stage}'`]);
    }
  }
  return plan;
}
