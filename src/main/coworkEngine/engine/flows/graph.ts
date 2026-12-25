// Typed graph model and collect-all structural analysis.

/**
 * Turns a draft into an in-memory graph and answers every structural question
 * the compiler needs: port validity against the node grammar, cycle detection
 * with the actual cycle path, reachability from trigger anchors, and Kahn
 * layering with deterministic insertion-order tie-breaks.
 *
 * Analysis is collect-all: every issue carries a stable path (`nodes.<id>`,
 * `edges.<n>`) so a caller can point at the fix.
 */

import type {
  FlowDraft,
  FlowNodeKind,
  FlowTriggerDraft,
  FlowValidationIssue,
} from './types';
import { FLOW_NODE_KINDS, NODE_KIND_SPECS } from './types';

/** A JSON-ish param value alias keeping the graph free of JsonValue casts. */
type JsonValueLike = string | number | boolean | null | JsonValueLike[] | { [key: string]: JsonValueLike };

/** Normalized node: draft fields plus resolved metadata. */
export interface GraphNode {
  readonly id: string;
  readonly kind: FlowNodeKind;
  readonly name: string;
  readonly params: Record<string, JsonValueLike>;
  readonly inputs: readonly string[];
  readonly optional: boolean;
  readonly timeoutMs: number | null;
  readonly retries: number | null;
  readonly order: number;
}

/** Normalized edge with port validation deferred to analysis. */
export interface GraphEdge {
  readonly from: string;
  readonly to: string;
  readonly fromPort: string | null;
  readonly kind: 'data' | 'control';
  readonly order: number;
}

/** The full graph model with forward and reverse adjacency. */
export interface FlowGraph {
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly order: readonly string[];
  readonly edges: readonly GraphEdge[];
  readonly triggers: readonly FlowTriggerDraft[];
  readonly outgoing: ReadonlyMap<string, readonly number[]>;
  readonly incoming: ReadonlyMap<string, readonly number[]>;
}

/** Merge node-level `inputs` shorthand with the explicit edge list. */
function normalizeEdges(draft: FlowDraft): readonly GraphEdge[] {
  const edges: GraphEdge[] = [];
  let order = 0;
  for (const edge of draft.edges ?? []) {
    edges.push({
      from: edge.from,
      to: edge.to,
      fromPort: typeof edge.fromPort === 'string' ? edge.fromPort : null,
      kind: edge.kind === 'control' ? 'control' : 'data',
      order: order++,
    });
  }
  for (const node of draft.nodes) {
    for (const input of node.inputs ?? []) {
      edges.push({ from: input, to: node.id, fromPort: null, kind: 'data', order: order++ });
    }
  }
  return edges;
}

/** Build the graph model. Unknown ids are tolerated and reported by analysis. */
export function buildFlowGraph(draft: FlowDraft): FlowGraph {
  const nodes = new Map<string, GraphNode>();
  const order: string[] = [];
  let index = 0;
  for (const node of draft.nodes) {
    const graphNode: GraphNode = {
      id: node.id,
      kind: node.kind,
      name: typeof node.name === 'string' && node.name.length > 0 ? node.name : node.id,
      params: (node.params ?? {}) as Record<string, JsonValueLike>,
      inputs: node.inputs ?? [],
      optional: node.optional === true,
      timeoutMs: typeof node.timeoutMs === 'number' ? node.timeoutMs : null,
      retries: typeof node.retries === 'number' ? node.retries : null,
      order: index++,
    };
    nodes.set(node.id, graphNode);
    order.push(node.id);
  }
  const edges = normalizeEdges(draft);
  const outgoing = new Map<string, number[]>();
  const incoming = new Map<string, number[]>();
  edges.forEach((edge, i) => {
    const outList = outgoing.get(edge.from) ?? [];
    outList.push(i);
    outgoing.set(edge.from, outList);
    const inList = incoming.get(edge.to) ?? [];
    inList.push(i);
    incoming.set(edge.to, inList);
  });
  return { nodes, order, edges, triggers: draft.triggers, outgoing, incoming };
}

/** Output ports for a node; `parallel` ports come from declared branches. */
export function outPortsFor(node: GraphNode): readonly string[] {
  const spec = NODE_KIND_SPECS[node.kind];
  if (spec.outPorts !== 'dynamic') return spec.outPorts;
  const branches = node.params['branches'];
  if (Array.isArray(branches)) {
    const ids: string[] = [];
    for (const branch of branches) {
      if (branch !== null && typeof branch === 'object' && !Array.isArray(branch)) {
        const id = (branch as Record<string, JsonValueLike>)['id'];
        if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) ids.push(id);
      }
    }
    if (ids.length > 0) return ids;
  }
  return [];
}

/** Structural analysis result. */
export interface FlowGraphAnalysis {
  readonly issues: readonly FlowValidationIssue[];
  readonly reachable: readonly string[];
  readonly layers: readonly (readonly string[])[];
  readonly ok: boolean;
}

function issue(path: string, code: string, message: string, severity: 'error' | 'warning' = 'error'): FlowValidationIssue {
  return { path, code, message, severity };
}

/** Id rule shared by validation and analysis. */
export function isValidNodeId(id: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !id.startsWith('flows.');
}

/** Full structural analysis: all issues plus reachability and layering. */
export function analyzeFlowGraph(graph: FlowGraph, limits: { readonly maxNodes: number }): FlowGraphAnalysis {
  const issues: FlowValidationIssue[] = [];
  if (graph.nodes.size === 0) issues.push(issue('$', 'flows.empty_graph', 'A flow needs at least one node.'));
  if (graph.nodes.size > limits.maxNodes) {
    issues.push(issue('$', 'flows.too_many_nodes', `Flow exceeds the ${limits.maxNodes}-node limit.`));
  }
  for (const node of graph.nodes.values()) {
    if (!isValidNodeId(node.id)) {
      issues.push(issue(`nodes.${node.id}`, 'flows.bad_node_id', 'Node ids must match [A-Za-z0-9_-]{1,64} and must not start with "flows.".'));
    }
    if (node.kind === 'trigger' && (graph.incoming.get(node.id)?.length ?? 0) > 0) {
      issues.push(issue(`nodes.${node.id}`, 'flows.trigger_has_inputs', 'Trigger nodes must not have incoming edges.'));
    }
    if (node.kind === 'parallel') {
      const declared = outPortsFor(node);
      if (declared.length === 0) {
        issues.push(issue(`nodes.${node.id}.params.branches`, 'flows.parallel_no_branches', 'Parallel nodes must declare at least one branch: { id, name }.'));
      } else {
        const outgoingPorts = new Set<string>();
        for (const edgeIndex of graph.outgoing.get(node.id) ?? []) {
          const edge = graph.edges[edgeIndex];
          if (edge === undefined) continue;
          if (edge.fromPort !== null) outgoingPorts.add(edge.fromPort);
        }
        for (const edgeIndex of graph.outgoing.get(node.id) ?? []) {
          const edge = graph.edges[edgeIndex];
          if (edge === undefined) continue;
          if (edge.fromPort !== null && !declared.includes(edge.fromPort)) {
            issues.push(issue(`edges.${edge.order}`, 'flows.unknown_parallel_port', `Edge targets undeclared branch '${edge.fromPort}'. Declared: ${declared.join(', ')}.`));
          }
          if (edge.fromPort === null) {
            issues.push(issue(`edges.${edge.order}`, 'flows.parallel_port_required', 'Edges leaving a parallel node must declare fromPort (a branch id).'));
          }
        }
        for (const port of declared) {
          if (!outgoingPorts.has(port)) {
            issues.push(issue(`nodes.${node.id}.params.branches`, 'flows.parallel_branch_unused', `Branch '${port}' is declared but no edge uses it.`, 'warning'));
          }
        }
      }
    }
    if (!NODE_KIND_SPECS[node.kind].supportsErrorPort) {
      for (const edgeIndex of graph.outgoing.get(node.id) ?? []) {
        const edge = graph.edges[edgeIndex];
        if (edge !== undefined && edge.fromPort === 'error') {
          issues.push(issue(`edges.${edge.order}`, 'flows.error_port_unsupported', `Node kind '${node.kind}' does not support the 'error' out port.`));
        }
      }
    }
    if (node.kind === 'branch') {
      for (const edgeIndex of graph.outgoing.get(node.id) ?? []) {
        const edge = graph.edges[edgeIndex];
        if (edge !== undefined && edge.fromPort !== null && !['true', 'false', 'error'].includes(edge.fromPort)) {
          issues.push(issue(`edges.${edge.order}`, 'flows.unknown_branch_port', `Branch ports are 'true' | 'false' | 'error'; found '${edge.fromPort}'.`));
        }
      }
    }
    if (node.kind === 'join' && (graph.incoming.get(node.id)?.length ?? 0) < 2) {
      issues.push(issue(`nodes.${node.id}`, 'flows.join_trivial', 'Join nodes usually merge two or more upstream edges; found fewer.', 'warning'));
    }
    if (node.kind === 'fail') {
      for (const edgeIndex of graph.outgoing.get(node.id) ?? []) {
        issues.push(issue(`edges.${edgeIndex}`, 'flows.fail_has_output', 'Fail nodes are terminal and must not have outgoing edges.'));
      }
    }
  }

  for (const edge of graph.edges) {
    if (!graph.nodes.has(edge.from)) {
      issues.push(issue(`edges.${edge.order}`, 'flows.edge_unknown_source', `Edge references unknown source node '${edge.from}'.`));
    }
    if (!graph.nodes.has(edge.to)) {
      issues.push(issue(`edges.${edge.order}`, 'flows.edge_unknown_target', `Edge references unknown target node '${edge.to}'.`));
    }
    if (edge.from === edge.to && graph.nodes.has(edge.from)) {
      issues.push(issue(`edges.${edge.order}`, 'flows.self_edge', `Node '${edge.from}' connects to itself.`));
    }
    if (edge.fromPort !== null && edge.fromPort.length > 40) {
      issues.push(issue(`edges.${edge.order}`, 'flows.bad_port_name', 'Port names are capped at 40 characters.'));
    }
  }

  for (const cycle of detectCycles(graph)) {
    issues.push(
      issue(
        `nodes.${cycle[0] ?? ''}`,
        'flows.cycle_detected',
        `Cycle detected: ${cycle.join(' → ')}. Flows are DAGs; use delay nodes for time and join nodes for convergence.`,
      ),
    );
  }

  const layers = topologicalLayers(graph);
  const triggerAnchors = [...graph.nodes.values()].filter((node) => node.kind === 'trigger').map((node) => node.id);
  if (triggerAnchors.length === 0) {
    issues.push(issue('$', 'flows.no_trigger_node', 'A flow needs at least one `trigger` node as an execution anchor.'));
  }
  const reachable = reachableFrom(graph, triggerAnchors);
  for (const node of graph.order) {
    const graphNode = graph.nodes.get(node);
    if (graphNode === undefined || graphNode.kind === 'trigger') continue;
    if (!reachable.includes(node)) {
      issues.push(issue(`nodes.${node}`, 'flows.unreachable_node', `Node '${node}' is not reachable from any trigger node.`));
    }
  }
  if (graph.triggers.length === 0) {
    issues.push(issue('$', 'flows.no_triggers', 'Declare at least one trigger (manual counts) so the flow can run.'));
  }
  return { issues, reachable, layers, ok: !issues.some((item) => item.severity === 'error') };
}

/** Detect up to eight distinct cycles as id paths. */
export function detectCycles(graph: FlowGraph): readonly (readonly string[])[] {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const id of graph.order) color.set(id, WHITE);
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenKeys = new Set<string>();

  const visit = (nodeId: string): void => {
    color.set(nodeId, GRAY);
    stack.push(nodeId);
    for (const edgeIndex of graph.outgoing.get(nodeId) ?? []) {
      const edge = graph.edges[edgeIndex];
      if (edge === undefined || !graph.nodes.has(edge.to)) continue;
      const state = color.get(edge.to) ?? WHITE;
      if (state === GRAY) {
        const start = stack.indexOf(edge.to);
        if (start >= 0) {
          const cycle = stack.slice(start);
          const key = [...cycle].sort().join('|');
          if (!seenKeys.has(key) && cycles.length < 8) {
            seenKeys.add(key);
            cycles.push([...cycle, edge.to]);
          }
        }
        continue;
      }
      if (state === WHITE) visit(edge.to);
    }
    stack.pop();
    color.set(nodeId, BLACK);
  };

  for (const id of graph.order) {
    if ((color.get(id) ?? WHITE) === WHITE) visit(id);
  }
  return cycles;
}

/** Kahn layering with deterministic insertion-order tie-breaks. */
export function topologicalLayers(graph: FlowGraph): readonly (readonly string[])[] {
  const indegree = new Map<string, number>();
  for (const id of graph.order) indegree.set(id, 0);
  for (const edge of graph.edges) {
    if (!graph.nodes.has(edge.from) || !graph.nodes.has(edge.to) || edge.from === edge.to) continue;
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  let frontier = graph.order.filter((id) => (indegree.get(id) ?? 0) === 0);
  const layers: string[][] = [];
  const orderRank = new Map<string, number>();
  graph.order.forEach((id, i) => orderRank.set(id, i));
  let processed = 0;
  while (frontier.length > 0) {
    layers.push([...frontier]);
    processed += frontier.length;
    const next: string[] = [];
    for (const id of frontier) {
      for (const edgeIndex of graph.outgoing.get(id) ?? []) {
        const edge = graph.edges[edgeIndex];
        if (edge === undefined || !graph.nodes.has(edge.to) || edge.from === edge.to) continue;
        const remaining = (indegree.get(edge.to) ?? 0) - 1;
        indegree.set(edge.to, remaining);
        if (remaining === 0) next.push(edge.to);
      }
    }
    next.sort((a, b) => (orderRank.get(a) ?? 0) - (orderRank.get(b) ?? 0));
    frontier = next;
  }
  if (processed < graph.order.length) {
    const residue = graph.order.filter((id) => (indegree.get(id) ?? 0) > 0);
    if (residue.length > 0) layers.push(residue);
  }
  return layers;
}

/** BFS from anchors; returns reachable ids in discovery order. */
export function reachableFrom(graph: FlowGraph, anchors: readonly string[]): readonly string[] {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const anchor of anchors) {
    if (graph.nodes.has(anchor) && !visited.has(anchor)) {
      visited.add(anchor);
      queue.push(anchor);
    }
  }
  let cursor = 0;
  while (cursor < queue.length) {
    const current = queue[cursor++] ?? '';
    for (const edgeIndex of graph.outgoing.get(current) ?? []) {
      const edge = graph.edges[edgeIndex];
      if (edge === undefined || !graph.nodes.has(edge.to)) continue;
      if (!visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return queue;
}

/** Downstream closure of a node, excluding the node itself. */
export function downstreamClosure(graph: FlowGraph, startId: string): readonly string[] {
  return reachableFrom(graph, [startId]).filter((id) => id !== startId);
}

/** Per-kind node histogram used by risk rollups. */
export function kindHistogram(nodes: readonly GraphNode[]): Readonly<Record<FlowNodeKind, number>> {
  const counts = Object.fromEntries(FLOW_NODE_KINDS.map((kind) => [kind, 0])) as Record<FlowNodeKind, number>;
  for (const node of nodes) counts[node.kind] += 1;
  return counts;
}
