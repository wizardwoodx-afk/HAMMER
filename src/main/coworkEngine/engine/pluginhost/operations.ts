// Static half of the operation-graph contract: the node catalog, collect-all
// graph validation, and the deterministic evaluation plan shared by the
// descriptor builder and the interpreter. Validation checks shape and
// references only; whether a node may be used is decided by grants.

import { PLUGIN_ERROR_CODES, pluginError } from './errors';
import type { PluginFailure, Result } from './errors';
import { collectRefs, isJsonArray, isJsonObject } from './json';
import type { JsonValue, OpNode, OpParams, PluginGraph } from './types';
import { isOpRef, OP_KIND_CAPABILITY, OP_KINDS } from './types';

export interface NodeParamDoc {
  readonly name: string;
  readonly type: string;
  readonly doc: string;
}

export interface NodeCatalogEntry {
  readonly kind: OpNode['kind'];
  readonly capability: string | null;
  readonly summary: string;
  readonly params: readonly NodeParamDoc[];
  readonly pure: boolean;
}

function nodeDoc(
  kind: OpNode['kind'], summary: string, params: readonly NodeParamDoc[], pure = true
): NodeCatalogEntry {
  return { kind, capability: OP_KIND_CAPABILITY[kind], summary, params, pure };
}

export const NODE_CATALOG: readonly NodeCatalogEntry[] = Object.freeze([
  nodeDoc('const', 'Emit a constant JSON value.', [{ name: 'value', type: 'json', doc: 'Literal value.' }]),
  nodeDoc('input', 'Read the invocation input, optionally at a dotted path.', [{ name: 'path', type: 'string', doc: 'Optional dotted path.' }]),
  nodeDoc('template', 'Interpolate {{ref}} placeholders into a string.', [{ name: 'template', type: 'string', doc: 'Template text.' }]),
  nodeDoc('text.stats', 'Compute text statistics.', [{ name: 'text', type: 'string|ref', doc: 'Text to analyze.' }]),
  nodeDoc('text.split', 'Split text into an array.', [
    { name: 'text', type: 'string|ref', doc: 'Input text.' },
    { name: 'separator', type: 'string', doc: 'Literal separator.' },
    { name: 'trim', type: 'boolean', doc: 'Trim parts (default true).' },
    { name: 'dropEmpty', type: 'boolean', doc: 'Drop empty parts (default true).' }
  ]),
  nodeDoc('text.join', 'Join an array of strings.', [
    { name: 'parts', type: 'array|ref', doc: 'Parts to join.' },
    { name: 'separator', type: 'string', doc: 'Glue string.' }
  ]),
  nodeDoc('text.replace', 'Literal string replacement.', [
    { name: 'text', type: 'string|ref', doc: 'Input text.' },
    { name: 'find', type: 'string', doc: 'Literal needle.' },
    { name: 'replace', type: 'string', doc: 'Replacement.' },
    { name: 'all', type: 'boolean', doc: 'Replace all (default true).' }
  ]),
  nodeDoc('math.arith', 'Two-operand arithmetic.', [
    { name: 'op', type: 'enum', doc: 'add|sub|mul|div|min|max|pow.' },
    { name: 'a', type: 'number|ref', doc: 'Left operand.' },
    { name: 'b', type: 'number|ref', doc: 'Right operand.' }
  ]),
  nodeDoc('math.round', 'Round to a number of decimals.', [
    { name: 'value', type: 'number|ref', doc: 'Value to round.' },
    { name: 'decimals', type: 'number', doc: 'Decimals (0..8).' }
  ]),
  nodeDoc('compare', 'Comparisons returning a boolean.', [
    { name: 'op', type: 'enum', doc: 'eq|ne|gt|gte|lt|lte|contains|startsWith|endsWith|in.' },
    { name: 'a', type: 'json|ref', doc: 'Left operand.' },
    { name: 'b', type: 'json|ref', doc: 'Right operand.' }
  ]),
  nodeDoc('logic', 'Boolean combinators.', [
    { name: 'op', type: 'enum', doc: 'and|or|not.' },
    { name: 'terms', type: 'array', doc: 'Operands (truthy coerced).' }
  ]),
  nodeDoc('collect', 'Build an object from named entries.', [{ name: 'entries', type: 'object', doc: 'Key to value map.' }]),
  nodeDoc('list.of', 'Build an array from items.', [{ name: 'items', type: 'array', doc: 'Items.' }]),
  nodeDoc('map', 'Map an inner graph over a list.', [
    { name: 'list', type: 'array|ref', doc: 'List to iterate.' },
    { name: 'element', type: 'node[]', doc: 'Inner graph; @item is the element.' },
    { name: 'elementOutput', type: 'string', doc: 'Inner output node.' }
  ], false),
  nodeDoc('filter', 'Keep elements whose predicate is truthy.', [
    { name: 'list', type: 'array|ref', doc: 'List to filter.' },
    { name: 'predicate', type: 'node[]', doc: 'Predicate graph.' },
    { name: 'predicateOutput', type: 'string', doc: 'Predicate output node.' }
  ], false),
  nodeDoc('reduce', 'Fold a list with an inner step graph.', [
    { name: 'list', type: 'array|ref', doc: 'List to fold.' },
    { name: 'init', type: 'json|ref', doc: 'Initial accumulator.' },
    { name: 'step', type: 'node[]', doc: 'Step graph.' },
    { name: 'stepOutput', type: 'string', doc: 'Step output node.' }
  ], false),
  nodeDoc('find', 'First element whose predicate is truthy.', [
    { name: 'list', type: 'array|ref', doc: 'List to search.' },
    { name: 'predicate', type: 'node[]', doc: 'Predicate graph.' },
    { name: 'predicateOutput', type: 'string', doc: 'Predicate output node.' }
  ], false),
  nodeDoc('sort', 'Stable sort by value or object key.', [
    { name: 'list', type: 'array|ref', doc: 'List to sort.' },
    { name: 'key', type: 'string', doc: 'Object property.' },
    { name: 'order', type: 'enum', doc: 'asc|desc.' }
  ]),
  nodeDoc('slice', 'Array or string slice.', [
    { name: 'list', type: 'array|string|ref', doc: 'Value to slice.' },
    { name: 'offset', type: 'number', doc: 'Start index.' },
    { name: 'limit', type: 'number', doc: 'Max elements.' }
  ]),
  nodeDoc('length', 'Length of a string, array, or object.', [{ name: 'value', type: 'json|ref', doc: 'Value to measure.' }]),
  nodeDoc('branch', 'Value-level conditional.', [
    { name: 'when', type: 'boolean|ref', doc: 'Condition.' },
    { name: 'then', type: 'json|ref', doc: 'Truthy value.' },
    { name: 'otherwise', type: 'json|ref', doc: 'Falsy value.' }
  ]),
  nodeDoc('join', 'Shallow-merge an array of objects.', [
    { name: 'parts', type: 'array', doc: 'Objects to merge.' },
    { name: 'deep', type: 'boolean', doc: 'One-level nested merge.' }
  ]),
  nodeDoc('delay', 'Bounded delay descriptor (timer capability).', [
    { name: 'ms', type: 'number|ref', doc: 'Requested delay, clamped by grant.' }
  ], false),
  nodeDoc('http-loopback', 'Loopback request descriptor (net-loopback capability).', [
    { name: 'url', type: 'string|ref', doc: 'URL under a granted prefix.' },
    { name: 'method', type: 'enum', doc: 'GET|POST.' },
    { name: 'body', type: 'json|ref', doc: 'Request body.' },
    { name: 'maxBytes', type: 'number', doc: 'Response cap.' }
  ], false),
  nodeDoc('emit-event', 'Publish a topic event (events capability).', [
    { name: 'topic', type: 'string', doc: 'Granted topic.' },
    { name: 'payload', type: 'json|ref', doc: 'Event payload.' }
  ], false),
  nodeDoc('tool-call', 'Call a whitelisted host tool (tools capability).', [
    { name: 'tool', type: 'string', doc: 'Host tool name.' },
    { name: 'args', type: 'json|ref', doc: 'Arguments object.' }
  ], false),
  nodeDoc('storage.get', 'Read a namespaced key (storage capability).', [{ name: 'key', type: 'string|ref', doc: 'Granted key.' }], false),
  nodeDoc('storage.put', 'Write a namespaced key (storage capability).', [
    { name: 'key', type: 'string|ref', doc: 'Granted key.' },
    { name: 'value', type: 'json|ref', doc: 'Value.' }
  ], false),
  nodeDoc('storage.delete', 'Delete a namespaced key (storage capability).', [{ name: 'key', type: 'string|ref', doc: 'Granted key.' }], false),
  nodeDoc('storage.list', 'List namespaced keys (storage capability).', [{ name: 'prefix', type: 'string', doc: 'Optional sub-prefix.' }], false),
  nodeDoc('secret.resolve', 'Resolve a listed ref (secrets-ref capability).', [{ name: 'ref', type: 'string', doc: 'Granted ref.' }], false),
  nodeDoc('fail', 'Terminate the invocation with an error.', [
    { name: 'message', type: 'string|ref', doc: 'Error message.' },
    { name: 'code', type: 'string', doc: 'Optional error code.' }
  ], false)
]);

export interface GraphIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface GraphValidationContext {
  readonly maxNodes: number;
  readonly maxInnerDepth: number;
  readonly depth: number;
  readonly allowItem: boolean;
  readonly allowAcc: boolean;
}

export const TOP_LEVEL_GRAPH_CONTEXT: GraphValidationContext = Object.freeze({
  maxNodes: 512, maxInnerDepth: 8, depth: 0, allowItem: false, allowAcc: false
});

const NODE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function validateGraphNodes(
  nodes: readonly OpNode[], output: string, context: GraphValidationContext
): readonly GraphIssue[] {
  const issues: GraphIssue[] = [];
  const issue = (path: string, code: string, message: string): void => { issues.push({ path, code, message }); };

  if (nodes.length === 0) {
    issue('$', 'empty', 'graph has no nodes');
    return issues;
  }
  if (nodes.length > context.maxNodes) issue('$', 'too_large', `graph has ${nodes.length} nodes > budget ${context.maxNodes}`);
  if (context.depth > context.maxInnerDepth) issue('$', 'too_deep', `inner graph depth ${context.depth} > budget ${context.maxInnerDepth}`);

  const ids = new Set<string>();
  nodes.forEach((node, index) => {
    const path = `nodes[${index}]`;
    if (typeof node.id !== 'string' || !NODE_ID_RE.test(node.id)) {
      issue(`${path}.id`, 'bad_id', `node id '${String(node.id)}' must be a lowercase [a-z0-9._-] slug`);
      return;
    }
    if (ids.has(node.id)) issue(`${path}.id`, 'duplicate', `duplicate node id '${node.id}'`);
    ids.add(node.id);
    if (!OP_KINDS.includes(node.kind)) {
      issue(`${path}.kind`, 'unknown_node', `unknown node kind '${String(node.kind)}'`);
      return;
    }
    issues.push(...validateParams(node, `${path}.params`));
  });

  if (!ids.has(output)) issue('output', 'missing_output', `output references '${output}' which is not a node id in this graph`);

  const edges = new Map<string, string[]>();
  for (const node of nodes) {
    const refs = collectRefs(node.params as unknown as JsonValue, new Set<string>());
    edges.set(node.id, [...refs].filter((ref) => ids.has(ref)));
  }
  for (const cycle of findCycles(ids, edges)) issue('nodes', 'cycle', `reference cycle: ${cycle.join(' -> ')}`);

  nodes.forEach((node) => {
    const inner = innerGraphOf(node);
    if (inner === null || !isJsonArray(inner.nodes)) return;
    issues.push(...validateGraphNodes(
      inner.nodes as unknown as readonly OpNode[],
      typeof inner.output === 'string' ? inner.output : '',
      { ...context, depth: context.depth + 1, allowItem: true, allowAcc: node.kind === 'reduce' }
    ));
  });
  return issues;
}

function innerGraphOf(node: OpNode): { readonly nodes: JsonValue; readonly output: JsonValue } | null {
  const params = node.params as unknown as Record<string, JsonValue>;
  switch (node.kind) {
    case 'map': case 'filter': case 'find':
      return { nodes: params['element'] ?? params['predicate'] ?? null, output: params['elementOutput'] ?? params['predicateOutput'] ?? null };
    case 'reduce':
      return { nodes: params['step'] ?? null, output: params['stepOutput'] ?? null };
    default:
      return null;
  }
}

function findCycles(ids: Set<string>, edges: Map<string, string[]>): string[][] {
  const cycles: string[][] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (id: string): void => {
    const current = state.get(id);
    if (current === 'done') return;
    if (current === 'visiting') {
      const start = stack.indexOf(id);
      if (start >= 0) cycles.push([...stack.slice(start), id]);
      return;
    }
    state.set(id, 'visiting');
    stack.push(id);
    for (const next of edges.get(id) ?? []) if (ids.has(next)) visit(next);
    stack.pop();
    state.set(id, 'done');
  };
  for (const id of ids) visit(id);
  return cycles;
}

function isRefLike(value: unknown): boolean { return isOpRef(value); }

function requireAtom(params: Record<string, unknown>, key: string, path: string, issues: GraphIssue[], doc: string): void {
  if (params[key] === undefined) issues.push({ path: `${path}.${key}`, code: 'missing', message: `${doc} is required` });
}

function requireString(params: Record<string, unknown>, key: string, path: string, issues: GraphIssue[], doc: string): void {
  const value = params[key];
  if (!isRefLike(value) && typeof value !== 'string') {
    issues.push({ path: `${path}.${key}`, code: 'bad_type', message: `${doc} must be a string or a ref` });
  }
}

function requireNumber(params: Record<string, unknown>, key: string, path: string, issues: GraphIssue[], doc: string): void {
  const value = params[key];
  if (!isRefLike(value) && typeof value !== 'number') {
    issues.push({ path: `${path}.${key}`, code: 'bad_type', message: `${doc} must be a number or a ref` });
  }
}

function requireEnum<T extends string>(params: Record<string, unknown>, key: string, allowed: readonly T[], path: string, issues: GraphIssue[]): void {
  const value = params[key];
  if (!isRefLike(value) && (typeof value !== 'string' || !allowed.includes(value as T))) {
    issues.push({ path: `${path}.${key}`, code: 'bad_enum', message: `${key} must be one of: ${allowed.join(' | ')}` });
  }
}

function optionalNumber(params: Record<string, unknown>, key: string, path: string, issues: GraphIssue[]): void {
  const value = params[key];
  if (value === undefined) return;
  if (!isRefLike(value) && typeof value !== 'number') {
    issues.push({ path: `${path}.${key}`, code: 'bad_type', message: `${key} must be a number when present` });
  }
}

function optionalBoolean(params: Record<string, unknown>, key: string, path: string, issues: GraphIssue[]): void {
  const value = params[key];
  if (value === undefined) return;
  if (!isRefLike(value) && typeof value !== 'boolean') {
    issues.push({ path: `${path}.${key}`, code: 'bad_type', message: `${key} must be a boolean when present` });
  }
}

function requireNodeList(params: Record<string, unknown>, key: string, path: string, issues: GraphIssue[]): void {
  if (!isJsonArray(params[key])) issues.push({ path: `${path}.${key}`, code: 'missing', message: `${key} must be an array of nodes` });
}

function requireInnerOutput(params: Record<string, unknown>, key: string, path: string, issues: GraphIssue[]): void {
  const value = params[key];
  if (typeof value !== 'string' || value.length === 0) {
    issues.push({ path: `${path}.${key}`, code: 'missing', message: `${key} must name the inner graph's output node` });
  }
}

export function validateParams(node: OpNode, path: string): readonly GraphIssue[] {
  const issues: GraphIssue[] = [];
  const params = node.params as unknown as Record<string, unknown>;
  switch (node.kind) {
    case 'const':
      if (params['value'] === undefined) issues.push({ path: `${path}.value`, code: 'missing', message: 'const.value is required' });
      break;
    case 'input':
      if (params['path'] !== undefined && !isRefLike(params['path']) && typeof params['path'] !== 'string') {
        issues.push({ path: `${path}.path`, code: 'bad_type', message: 'input.path must be a string when present' });
      }
      break;
    case 'template': requireString(params, 'template', path, issues, 'template'); break;
    case 'text.stats': requireAtom(params, 'text', path, issues, 'text.stats.text'); break;
    case 'text.split':
      requireAtom(params, 'text', path, issues, 'text.split.text');
      requireString(params, 'separator', path, issues, 'text.split.separator');
      optionalBoolean(params, 'trim', path, issues);
      optionalBoolean(params, 'dropEmpty', path, issues);
      break;
    case 'text.join':
      requireAtom(params, 'parts', path, issues, 'text.join.parts');
      requireString(params, 'separator', path, issues, 'text.join.separator');
      break;
    case 'text.replace':
      requireAtom(params, 'text', path, issues, 'text.replace.text');
      requireString(params, 'find', path, issues, 'text.replace.find');
      requireString(params, 'replace', path, issues, 'text.replace.replace');
      optionalBoolean(params, 'all', path, issues);
      break;
    case 'math.arith':
      requireEnum(params, 'op', ['add', 'sub', 'mul', 'div', 'min', 'max', 'pow'], path, issues);
      requireNumber(params, 'a', path, issues, 'math.arith.a');
      requireNumber(params, 'b', path, issues, 'math.arith.b');
      break;
    case 'math.round':
      requireNumber(params, 'value', path, issues, 'math.round.value');
      optionalNumber(params, 'decimals', path, issues);
      break;
    case 'compare':
      requireEnum(params, 'op', ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'startsWith', 'endsWith', 'in'], path, issues);
      requireAtom(params, 'a', path, issues, 'compare.a');
      requireAtom(params, 'b', path, issues, 'compare.b');
      break;
    case 'logic':
      requireEnum(params, 'op', ['and', 'or', 'not'], path, issues);
      if (!isJsonArray(params['terms'])) issues.push({ path: `${path}.terms`, code: 'missing', message: 'logic.terms must be an array' });
      break;
    case 'collect':
      if (!isJsonObject(params['entries'])) issues.push({ path: `${path}.entries`, code: 'missing', message: 'collect.entries must be an object' });
      break;
    case 'list.of':
      if (!isJsonArray(params['items'])) issues.push({ path: `${path}.items`, code: 'missing', message: 'list.of.items must be an array' });
      break;
    case 'map':
      requireAtom(params, 'list', path, issues, 'map.list');
      requireNodeList(params, 'element', path, issues);
      requireInnerOutput(params, 'elementOutput', path, issues);
      break;
    case 'filter':
      requireAtom(params, 'list', path, issues, 'filter.list');
      requireNodeList(params, 'predicate', path, issues);
      requireInnerOutput(params, 'predicateOutput', path, issues);
      break;
    case 'reduce':
      requireAtom(params, 'list', path, issues, 'reduce.list');
      requireAtom(params, 'init', path, issues, 'reduce.init');
      requireNodeList(params, 'step', path, issues);
      requireInnerOutput(params, 'stepOutput', path, issues);
      break;
    case 'find':
      requireAtom(params, 'list', path, issues, 'find.list');
      requireNodeList(params, 'predicate', path, issues);
      requireInnerOutput(params, 'predicateOutput', path, issues);
      break;
    case 'sort':
      requireAtom(params, 'list', path, issues, 'sort.list');
      if (params['key'] !== undefined && !isRefLike(params['key']) && typeof params['key'] !== 'string') {
        issues.push({ path: `${path}.key`, code: 'bad_type', message: 'sort.key must be a string when present' });
      }
      if (params['order'] !== undefined && !isRefLike(params['order']) && params['order'] !== 'asc' && params['order'] !== 'desc') {
        issues.push({ path: `${path}.order`, code: 'bad_enum', message: "sort.order must be 'asc' or 'desc'" });
      }
      break;
    case 'slice':
      requireAtom(params, 'list', path, issues, 'slice.list');
      optionalNumber(params, 'offset', path, issues);
      optionalNumber(params, 'limit', path, issues);
      break;
    case 'length': requireAtom(params, 'value', path, issues, 'length.value'); break;
    case 'branch':
      requireAtom(params, 'when', path, issues, 'branch.when');
      requireAtom(params, 'then', path, issues, 'branch.then');
      requireAtom(params, 'otherwise', path, issues, 'branch.otherwise');
      break;
    case 'join':
      if (!isJsonArray(params['parts'])) issues.push({ path: `${path}.parts`, code: 'missing', message: 'join.parts must be an array' });
      optionalBoolean(params, 'deep', path, issues);
      break;
    case 'delay': requireNumber(params, 'ms', path, issues, 'delay.ms'); break;
    case 'http-loopback':
      requireAtom(params, 'url', path, issues, 'http-loopback.url');
      if (params['method'] !== undefined && !isRefLike(params['method']) && params['method'] !== 'GET' && params['method'] !== 'POST') {
        issues.push({ path: `${path}.method`, code: 'bad_enum', message: "http-loopback.method must be 'GET' or 'POST'" });
      }
      optionalNumber(params, 'maxBytes', path, issues);
      break;
    case 'emit-event':
      requireString(params, 'topic', path, issues, 'emit-event.topic');
      requireAtom(params, 'payload', path, issues, 'emit-event.payload');
      break;
    case 'tool-call':
      requireString(params, 'tool', path, issues, 'tool-call.tool');
      requireAtom(params, 'args', path, issues, 'tool-call.args');
      break;
    case 'storage.get': case 'storage.delete':
      requireAtom(params, 'key', path, issues, `${node.kind}.key`);
      break;
    case 'storage.put':
      requireAtom(params, 'key', path, issues, 'storage.put.key');
      requireAtom(params, 'value', path, issues, 'storage.put.value');
      break;
    case 'storage.list':
      if (params['prefix'] !== undefined && !isRefLike(params['prefix']) && typeof params['prefix'] !== 'string') {
        issues.push({ path: `${path}.prefix`, code: 'bad_type', message: 'storage.list.prefix must be a string when present' });
      }
      break;
    case 'secret.resolve': requireString(params, 'ref', path, issues, 'secret.resolve.ref'); break;
    case 'fail': requireAtom(params, 'message', path, issues, 'fail.message'); break;
  }
  return issues;
}

export function planGraph(nodes: readonly OpNode[], output: string): Result<readonly OpNode[], PluginFailure> {
  const byId = new Map<string, OpNode>();
  for (const node of nodes) byId.set(node.id, node);
  if (byId.size !== nodes.length) {
    return { ok: false, error: pluginError(PLUGIN_ERROR_CODES.graphInvalid, 'graph contains duplicate node ids') };
  }
  if (!byId.has(output)) {
    return { ok: false, error: pluginError(PLUGIN_ERROR_CODES.graphInvalid, `output references unknown node '${output}'`) };
  }

  const edges = new Map<string, string[]>();
  for (const node of nodes) {
    const refs = collectRefs(node.params as unknown as JsonValue, new Set<string>());
    edges.set(node.id, [...refs].filter((ref) => byId.has(ref)));
  }

  const done = new Set<string>();
  const visiting = new Set<string>();
  const order: OpNode[] = [];
  const visit = (id: string): PluginFailure | null => {
    if (done.has(id)) return null;
    if (visiting.has(id)) return pluginError(PLUGIN_ERROR_CODES.graphInvalid, `reference cycle involving node '${id}'`);
    visiting.add(id);
    for (const dependency of edges.get(id) ?? []) {
      const failure = visit(dependency);
      if (failure !== null) return failure;
    }
    visiting.delete(id);
    done.add(id);
    const node = byId.get(id);
    if (node !== undefined) order.push(node);
    return null;
  };
  for (const node of nodes) {
    const failure = visit(node.id);
    if (failure !== null) return { ok: false, error: failure };
  }
  if (!done.has(output)) {
    return { ok: false, error: pluginError(PLUGIN_ERROR_CODES.graphInvalid, `output node '${output}' is unreachable`) };
  }
  return { ok: true, value: order };
}

export function validatePluginGraph(graph: PluginGraph, maxNodes: number, maxInnerDepth: number): readonly GraphIssue[] {
  return validateGraphNodes(graph.nodes, graph.output, {
    maxNodes, maxInnerDepth, depth: 0, allowItem: false, allowAcc: false
  });
}

export const KNOWN_PARAMS: Readonly<Record<OpNode['kind'], readonly string[]>> = Object.freeze({
  const: ['value'], input: ['path'], template: ['template'], 'text.stats': ['text'],
  'text.split': ['text', 'separator', 'trim', 'dropEmpty'], 'text.join': ['parts', 'separator'],
  'text.replace': ['text', 'find', 'replace', 'all'], 'math.arith': ['op', 'a', 'b'],
  'math.round': ['value', 'decimals'], compare: ['op', 'a', 'b'], logic: ['op', 'terms'],
  collect: ['entries'], 'list.of': ['items'], map: ['list', 'element', 'elementOutput'],
  filter: ['list', 'predicate', 'predicateOutput'], reduce: ['list', 'init', 'step', 'stepOutput'],
  find: ['list', 'predicate', 'predicateOutput'], sort: ['list', 'key', 'order'],
  slice: ['list', 'offset', 'limit'], length: ['value'], branch: ['when', 'then', 'otherwise'],
  join: ['parts', 'deep'], delay: ['ms'], 'http-loopback': ['url', 'method', 'body', 'maxBytes'],
  'emit-event': ['topic', 'payload'], 'tool-call': ['tool', 'args', 'timeoutMs'],
  'storage.get': ['key'], 'storage.put': ['key', 'value'], 'storage.delete': ['key'],
  'storage.list': ['prefix'], 'secret.resolve': ['ref'], fail: ['message', 'code']
});

export function opParamsOf(node: OpNode): OpParams { return node.params; }
