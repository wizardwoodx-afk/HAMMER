// Sandboxed runtime surface for operation graphs. The sandbox is a descriptor
// plus a deterministic dataflow interpreter: graphs are JSON data, there is no
// eval, no code loading, no timers, and no network. Every privileged node is
// checked against a live grant and reaches the outside world only through an
// injected port supplied by the caller.

import { budgetError, type ResourceBudget } from './budgets';
import { PLUGIN_ERROR_CODES, pluginError } from './errors';
import type { PluginFailure, Result } from './errors';
import { getPath, jsonByteLength, mapRefs } from './json';
import { planGraph, validatePluginGraph } from './operations';
import {
  delayAllowed, loopbackUrlAllowed, publishAllowed, secretAllowed,
  storageKeyAllowed, toolAllowed
} from './permissions';
import type {
  CapabilityGrant, CapabilityName, CapabilityScope, JsonObject, JsonValue,
  OpKind, OpNode, PluginGraph
} from './types';
import { OP_KIND_CAPABILITY } from './types';

export interface SandboxDescriptor {
  readonly pluginId: string;
  readonly graph: string;
  readonly executionModel: 'dataflow';
  readonly evalOrder: readonly string[];
  readonly capabilities: readonly CapabilityName[];
  readonly privilegedKinds: readonly OpKind[];
  readonly budget: ResourceBudget;
  readonly effectPorts: readonly string[];
  readonly nodeCount: number;
  readonly guarantees: readonly string[];
}

export const SANDBOX_GUARANTEES: readonly string[] = Object.freeze([
  'no code execution: graphs are interpreted data, never evaluated',
  'no process spawn, filesystem access, or direct network access',
  'no wall-clock waiting: delay nodes produce descriptors only',
  'no authority without an active, narrowed capability grant',
  'bounded steps, wall clock, input/output bytes, and collection sizes'
]);

export interface SandboxDescriptorInput {
  readonly pluginId: string;
  readonly graph: PluginGraph;
  readonly grants: readonly CapabilityGrant[];
  readonly budget: ResourceBudget;
}

export function describeSandbox(input: SandboxDescriptorInput): Result<SandboxDescriptor, PluginFailure> {
  const issues = validatePluginGraph(input.graph, input.budget.maxGraphNodes, input.budget.maxInnerDepth);
  if (issues.length > 0) {
    return {
      ok: false,
      error: pluginError(PLUGIN_ERROR_CODES.graphInvalid, issues.map((issue) => `${issue.path}: ${issue.message}`).join('; '))
    };
  }
  const plan = planGraph(input.graph.nodes, input.graph.output);
  if (!plan.ok) return plan;

  const active = input.grants.filter((grant) => grant.status === 'active');
  const held = new Set<CapabilityName>(active.map((grant) => grant.capability));
  const privileged = new Set<OpKind>();
  for (const node of plan.value) {
    const required = OP_KIND_CAPABILITY[node.kind];
    if (required === null) continue;
    privileged.add(node.kind);
    if (!held.has(required)) {
      return {
        ok: false,
        error: pluginError(
          PLUGIN_ERROR_CODES.permissionMissing,
          `node '${node.id}' uses '${node.kind}', which requires the '${required}' capability`
        )
      };
    }
  }

  const effectPorts = [...new Set(
    [...privileged].map((kind) => EFFECT_PORT_FOR[kind]).filter((port): port is string => port !== null)
  )].sort();

  return {
    ok: true,
    value: {
      pluginId: input.pluginId,
      graph: input.graph.name,
      executionModel: 'dataflow',
      evalOrder: plan.value.map((node) => node.id),
      capabilities: [...held].sort(),
      privilegedKinds: [...privileged].sort(),
      budget: input.budget,
      effectPorts,
      nodeCount: plan.value.length,
      guarantees: [...SANDBOX_GUARANTEES]
    }
  };
}

const EFFECT_PORT_FOR: Readonly<Partial<Record<OpKind, string>>> = Object.freeze({
  delay: 'timer', 'http-loopback': 'loopback', 'emit-event': 'events', 'tool-call': 'tools',
  'storage.get': 'storage', 'storage.put': 'storage', 'storage.delete': 'storage',
  'storage.list': 'storage', 'secret.resolve': 'secrets'
});

// ---------------------------------------------------------------------------
// Injected ports — all synchronous and side-effect free from the sandbox's
// point of view. The host decides what each port actually does.
// ---------------------------------------------------------------------------

export interface LoopbackCall {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly body: JsonValue | null;
  readonly maxBytes: number;
}

export interface StoragePort {
  get(key: string): Result<JsonValue, PluginFailure>;
  put(key: string, value: JsonValue): Result<void, PluginFailure>;
  delete(key: string): Result<void, PluginFailure>;
  list(prefix: string): readonly string[];
}

export interface SandboxPorts {
  readonly now: () => number;
  readonly loopback?: (call: LoopbackCall) => Result<JsonValue, PluginFailure>;
  readonly tools?: (tool: string, args: JsonObject) => Result<JsonValue, PluginFailure>;
  readonly storage?: StoragePort;
  readonly emit?: (topic: string, payload: JsonValue) => void;
  readonly secrets?: (ref: string) => Result<boolean, PluginFailure>;
}

export interface EffectInvocation {
  readonly kind: OpKind;
  readonly detail: JsonObject;
}

export interface GraphRunResult {
  readonly result: JsonValue;
  readonly stepsUsed: number;
  readonly wallClockMs: number;
  readonly effects: readonly EffectInvocation[];
  readonly outputBytes: number;
  readonly inputBytes: number;
}

export interface SandboxInvocation {
  readonly graph: PluginGraph;
  readonly input: JsonValue;
  readonly budget: ResourceBudget;
  readonly grants: readonly CapabilityGrant[];
  readonly ports: SandboxPorts;
}

interface Meter {
  stepsUsed: number;
  httpRequests: number;
  readonly startedAt: number;
  readonly budget: ResourceBudget;
  readonly ports: SandboxPorts;
  readonly scopes: Map<CapabilityName, CapabilityScope>;
  readonly effects: EffectInvocation[];
}

interface Scope {
  readonly values: Map<string, JsonValue>;
  readonly input: JsonValue;
  item: JsonValue | undefined;
  acc: JsonValue | undefined;
}

class SandboxAbort extends Error {
  readonly failure: PluginFailure;
  constructor(failure: PluginFailure) {
    super(failure.message);
    this.name = 'SandboxAbort';
    this.failure = failure;
  }
}

function abort(code: string, message: string): never {
  throw new SandboxAbort(pluginError(code, message));
}

function chargeStep(meter: Meter): void {
  meter.stepsUsed += 1;
  if (meter.stepsUsed > meter.budget.maxSteps) {
    const failure = budgetError('steps', meter.stepsUsed, meter.budget.maxSteps);
    abort(failure.code, failure.message);
  }
}

function checkWallClock(meter: Meter): void {
  const elapsed = meter.ports.now() - meter.startedAt;
  if (elapsed > meter.budget.wallClockMs) {
    const failure = budgetError('wall_clock', elapsed, meter.budget.wallClockMs);
    abort(failure.code, failure.message);
  }
}

function requireScope<T extends CapabilityScope>(
  meter: Meter, capability: CapabilityName, kind: OpKind
): Extract<CapabilityScope, { capability: T['capability'] }> {
  const scope = meter.scopes.get(capability);
  if (scope === undefined || scope.capability !== capability) {
    abort(PLUGIN_ERROR_CODES.permissionMissing, `node '${kind}' requires a '${capability}' grant`);
  }
  return scope as Extract<CapabilityScope, { capability: T['capability'] }>;
}

export function runGraph(invocation: SandboxInvocation): Result<GraphRunResult, PluginFailure> {
  const { graph, input, budget, grants, ports } = invocation;
  const plan = planGraph(graph.nodes, graph.output);
  if (!plan.ok) return plan;

  const inputBytes = jsonByteLength(input);
  if (inputBytes > budget.maxInputBytes) {
    return {
      ok: false,
      error: pluginError(PLUGIN_ERROR_CODES.inputTooLarge, `input is ${inputBytes} bytes > cap ${budget.maxInputBytes}`)
    };
  }

  const active = grants.filter((grant) => grant.status === 'active');
  const scopes = new Map<CapabilityName, CapabilityScope>(
    active.map((grant) => [grant.capability, grant.scope])
  );
  const meter: Meter = {
    stepsUsed: 0, httpRequests: 0, startedAt: ports.now(), budget,
    ports, scopes, effects: []
  };
  const scope: Scope = { values: new Map<string, JsonValue>(), input, item: undefined, acc: undefined };

  try {
    for (const node of plan.value) {
      checkWallClock(meter);
      chargeStep(meter);
      scope.values.set(node.id, evaluateNode(node, scope, meter));
    }
    const result = scope.values.get(graph.output);
    if (result === undefined) {
      return {
        ok: false,
        error: pluginError(PLUGIN_ERROR_CODES.graphInvalid, `output node '${graph.output}' produced no value`)
      };
    }
    const outputBytes = jsonByteLength(result);
    if (outputBytes > budget.maxOutputBytes) {
      return {
        ok: false,
        error: pluginError(
          PLUGIN_ERROR_CODES.outputTooLarge,
          `result is ${outputBytes} bytes > cap ${budget.maxOutputBytes} — aggregate before returning`
        )
      };
    }
    return {
      ok: true,
      value: {
        result, stepsUsed: meter.stepsUsed,
        wallClockMs: Math.max(0, ports.now() - meter.startedAt),
        effects: [...meter.effects], inputBytes, outputBytes
      }
    };
  } catch (error) {
    if (error instanceof SandboxAbort) return { ok: false, error: error.failure };
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: pluginError(PLUGIN_ERROR_CODES.nodeFailed, `interpreter failure: ${message}`) };
  }
}

function resolveAtom(atom: JsonValue, scope: Scope, meter: Meter, depth: number): JsonValue {
  return mapRefs(atom, (ref) => resolveRef(ref, scope, meter, depth));
}

function resolveRef(ref: string, scope: Scope, meter: Meter, depth: number): JsonValue {
  if (depth > meter.budget.maxInnerDepth) {
    const failure = budgetError('depth', depth, meter.budget.maxInnerDepth);
    abort(failure.code, failure.message);
  }
  if (ref === '@input') return scope.input;
  if (ref.startsWith('@input.')) {
    const value = getPath(scope.input, ref.slice('@input.'.length));
    if (value === undefined) abort(PLUGIN_ERROR_CODES.unknownRef, `ref '${ref}' — input path missing`);
    return value;
  }
  if (ref === '@item' || ref.startsWith('@item.')) {
    if (scope.item === undefined) abort(PLUGIN_ERROR_CODES.unknownRef, `ref '${ref}' used outside an inner graph`);
    if (ref === '@item') return scope.item;
    const value = getPath(scope.item, ref.slice('@item.'.length));
    if (value === undefined) abort(PLUGIN_ERROR_CODES.unknownRef, `ref '${ref}' — item path missing`);
    return value;
  }
  if (ref === '@acc' || ref.startsWith('@acc.')) {
    if (scope.acc === undefined) abort(PLUGIN_ERROR_CODES.unknownRef, `ref '${ref}' used outside a reduce step`);
    if (ref === '@acc') return scope.acc;
    const value = getPath(scope.acc, ref.slice('@acc.'.length));
    if (value === undefined) abort(PLUGIN_ERROR_CODES.unknownRef, `ref '${ref}' — acc path missing`);
    return value;
  }
  const value = scope.values.get(ref);
  if (value === undefined) abort(PLUGIN_ERROR_CODES.unknownRef, `ref '${ref}' — no such node in scope`);
  return value;
}

function isTruthy(value: JsonValue): boolean {
  if (value === null || value === false) return false;
  if (value === 0 || value === '') return false;
  if (Array.isArray(value) && value.length === 0) return false;
  return true;
}

function expectString(value: JsonValue, what: string): string {
  if (typeof value !== 'string') abort(PLUGIN_ERROR_CODES.typeMismatch, `${what} must be a string`);
  return value;
}

function expectNumber(value: JsonValue, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) abort(PLUGIN_ERROR_CODES.typeMismatch, `${what} must be a finite number`);
  return value;
}

function expectArray(value: JsonValue, what: string): readonly JsonValue[] {
  if (!Array.isArray(value)) abort(PLUGIN_ERROR_CODES.typeMismatch, `${what} must be an array`);
  return value;
}

function expectObject(value: JsonValue, what: string): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) abort(PLUGIN_ERROR_CODES.typeMismatch, `${what} must be an object`);
  return value as JsonObject;
}

function checkCollection(size: number, meter: Meter): void {
  if (size > meter.budget.maxCollectionSize) {
    const failure = budgetError('collection', size, meter.budget.maxCollectionSize);
    abort(failure.code, failure.message);
  }
}

function comparePrimitives(a: JsonValue, b: JsonValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  return 0;
}

function compareValues(op: string, a: JsonValue, b: JsonValue): boolean {
  switch (op) {
    case 'eq': return canonicalEqual(a, b);
    case 'ne': return !canonicalEqual(a, b);
    case 'gt': case 'gte': case 'lt': case 'lte': {
      if (typeof a === 'number' && typeof b === 'number') {
        if (op === 'gt') return a > b;
        if (op === 'gte') return a >= b;
        if (op === 'lt') return a < b;
        return a <= b;
      }
      if (typeof a === 'string' && typeof b === 'string') {
        if (op === 'gt') return a > b;
        if (op === 'gte') return a >= b;
        if (op === 'lt') return a < b;
        return a <= b;
      }
      return abort(PLUGIN_ERROR_CODES.typeMismatch, `compare.${op} needs two numbers or two strings`);
    }
    case 'contains':
      if (typeof a === 'string' && typeof b === 'string') return a.includes(b);
      if (Array.isArray(a)) return a.some((value) => canonicalEqual(value, b));
      return abort(PLUGIN_ERROR_CODES.typeMismatch, 'compare.contains needs a string or array on the left');
    case 'startsWith':
      if (typeof a === 'string' && typeof b === 'string') return a.startsWith(b);
      return abort(PLUGIN_ERROR_CODES.typeMismatch, 'compare.startsWith needs two strings');
    case 'endsWith':
      if (typeof a === 'string' && typeof b === 'string') return a.endsWith(b);
      return abort(PLUGIN_ERROR_CODES.typeMismatch, 'compare.endsWith needs two strings');
    case 'in':
      if (!Array.isArray(b)) abort(PLUGIN_ERROR_CODES.typeMismatch, 'compare.in needs an array on the right');
      return b.some((value) => canonicalEqual(value, a));
    default:
      abort(PLUGIN_ERROR_CODES.paramInvalid, `unknown compare op '${op}'`);
  }
}

function canonicalEqual(a: JsonValue, b: JsonValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function textStats(text: string): JsonObject {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const sentences = text.split(/[.!?]+(?:\s|$)/).filter((sentence) => sentence.trim().length > 0);
  const wordLengths = words.map((word) => word.length);
  const average = wordLengths.length > 0
    ? Math.round((wordLengths.reduce((a, b) => a + b, 0) / wordLengths.length) * 100) / 100
    : 0;
  return {
    words: words.length, chars: text.length,
    charsNoSpaces: text.replace(/\s/g, '').length,
    sentences: sentences.length, lines: text.split('\n').length,
    paragraphs: text.split(/\n{2,}/).filter((part) => part.trim().length > 0).length,
    avgWordLength: average
  };
}

function evaluateNode(node: OpNode, scope: Scope, meter: Meter): JsonValue {
  const params = node.params as unknown as JsonObject;
  const atom = (key: string): JsonValue => resolveAtom(params[key] as JsonValue, scope, meter, 0);

  switch (node.kind) {
    case 'const': return params['value'] as JsonValue;
    case 'input': {
      if (params['path'] === undefined) return scope.input;
      const path = expectString(atom('path'), 'input.path');
      const value = getPath(scope.input, path);
      if (value === undefined) abort(PLUGIN_ERROR_CODES.unknownRef, `input path '${path}' missing`);
      return value;
    }
    case 'template': {
      const template = expectString(atom('template'), 'template');
      return template.replace(/\{\{\s*([A-Za-z0-9._@-]+)\s*\}\}/g, (_match, ref: string) => {
        const value = resolveRef(ref, scope, meter, 0);
        return typeof value === 'string' ? value : JSON.stringify(value);
      });
    }
    case 'text.stats': return textStats(expectString(atom('text'), 'text.stats.text'));
    case 'text.split': {
      const text = expectString(atom('text'), 'text.split.text');
      const separator = expectString(params['separator'] as JsonValue, 'text.split.separator');
      const trim = params['trim'] === undefined ? true : atom('trim') === true;
      const dropEmpty = params['dropEmpty'] === undefined ? true : atom('dropEmpty') === true;
      let parts = text.split(separator);
      if (trim) parts = parts.map((part) => part.trim());
      if (dropEmpty) parts = parts.filter((part) => part.length > 0);
      checkCollection(parts.length, meter);
      return parts;
    }
    case 'text.join': {
      const parts = expectArray(atom('parts'), 'text.join.parts');
      const separator = expectString(params['separator'] as JsonValue, 'text.join.separator');
      const joined = parts.map((part, index) => expectString(part, `text.join.parts[${index}]`)).join(separator);
      if (joined.length > meter.budget.maxOutputBytes) {
        const failure = budgetError('output', joined.length, meter.budget.maxOutputBytes);
        abort(failure.code, failure.message);
      }
      return joined;
    }
    case 'text.replace': {
      const text = expectString(atom('text'), 'text.replace.text');
      const find = expectString(params['find'] as JsonValue, 'text.replace.find');
      const replacement = expectString(params['replace'] as JsonValue, 'text.replace.replace');
      if (find.length === 0) abort(PLUGIN_ERROR_CODES.paramInvalid, 'text.replace.find must not be empty');
      const all = params['all'] === undefined ? true : atom('all') === true;
      return all ? text.split(find).join(replacement) : text.replace(find, replacement);
    }
    case 'math.arith': {
      const op = expectString(params['op'] as JsonValue, 'math.arith.op');
      const a = expectNumber(atom('a'), 'math.arith.a');
      const b = expectNumber(atom('b'), 'math.arith.b');
      switch (op) {
        case 'add': return a + b;
        case 'sub': return a - b;
        case 'mul': return a * b;
        case 'div':
          if (b === 0) abort(PLUGIN_ERROR_CODES.nodeFailed, 'math.arith.div by zero');
          return a / b;
        case 'min': return Math.min(a, b);
        case 'max': return Math.max(a, b);
        case 'pow': return Math.pow(a, b);
        default: abort(PLUGIN_ERROR_CODES.paramInvalid, `unknown arithmetic op '${op}'`);
      }
      break;
    }
    case 'math.round': {
      const value = expectNumber(atom('value'), 'math.round.value');
      const raw = params['decimals'] === undefined ? 0 : expectNumber(atom('decimals'), 'math.round.decimals');
      const decimals = Math.max(0, Math.min(8, Math.floor(raw)));
      const factor = Math.pow(10, decimals);
      return Math.round(value * factor) / factor;
    }
    case 'compare':
      return compareValues(expectString(params['op'] as JsonValue, 'compare.op'), atom('a'), atom('b'));
    case 'logic': {
      const op = expectString(params['op'] as JsonValue, 'logic.op');
      const terms = expectArray(params['terms'] as JsonValue, 'logic.terms')
        .map((term) => isTruthy(resolveAtom(term, scope, meter, 0)));
      if (op === 'and') return terms.every(Boolean);
      if (op === 'or') return terms.some(Boolean);
      if (op === 'not') return !terms.some(Boolean);
      return abort(PLUGIN_ERROR_CODES.paramInvalid, `unknown logic op '${op}'`);
    }
    case 'collect': {
      const entries = expectObject(params['entries'] as JsonValue, 'collect.entries');
      const out: JsonObject = {};
      for (const [key, value] of Object.entries(entries)) out[key] = resolveAtom(value as JsonValue, scope, meter, 0);
      return out;
    }
    case 'list.of':
      return expectArray(params['items'] as JsonValue, 'list.of.items')
        .map((item) => resolveAtom(item, scope, meter, 0));
    case 'map': case 'filter': case 'find': case 'reduce': {
      const list = expectArray(atom('list'), `${node.kind}.list`);
      checkCollection(list.length, meter);
      const innerNodes = params[node.kind === 'reduce' ? 'step' : node.kind === 'map' ? 'element' : 'predicate'] as unknown as readonly OpNode[];
      const outputKey = node.kind === 'reduce' ? 'stepOutput' : node.kind === 'map' ? 'elementOutput' : 'predicateOutput';
      const innerOutput = expectString(params[outputKey] as JsonValue, `${node.kind}.${outputKey}`);
      if (node.kind === 'map') {
        const out: JsonValue[] = [];
        for (const element of list) {
          scope.item = element;
          out.push(runInner(innerNodes, innerOutput, scope, meter));
        }
        scope.item = undefined;
        return out;
      }
      if (node.kind === 'filter') {
        const out: JsonValue[] = [];
        for (const element of list) {
          scope.item = element;
          if (isTruthy(runInner(innerNodes, innerOutput, scope, meter))) out.push(element);
        }
        scope.item = undefined;
        return out;
      }
      if (node.kind === 'find') {
        for (const element of list) {
          scope.item = element;
          if (isTruthy(runInner(innerNodes, innerOutput, scope, meter))) {
            scope.item = undefined;
            return element;
          }
        }
        scope.item = undefined;
        return null;
      }
      let accumulator = atom('init');
      for (const element of list) {
        scope.item = element;
        scope.acc = accumulator;
        accumulator = runInner(innerNodes, innerOutput, scope, meter);
      }
      scope.item = undefined;
      scope.acc = undefined;
      return accumulator;
    }
    case 'sort': {
      const list = expectArray(atom('list'), 'sort.list');
      checkCollection(list.length, meter);
      const order = params['order'] === undefined ? 'asc' : expectString(atom('order'), 'sort.order');
      const key = params['key'] === undefined ? null : expectString(atom('key'), 'sort.key');
      const copy = [...list];
      copy.sort((a, b) => {
        const left = key !== null ? getPath(a, key) ?? null : a;
        const right = key !== null ? getPath(b, key) ?? null : b;
        const comparison = comparePrimitives(left, right);
        return order === 'asc' ? comparison : -comparison;
      });
      return copy;
    }
    case 'slice': {
      const value = atom('list');
      const offset = params['offset'] === undefined ? 0 : Math.max(0, Math.floor(expectNumber(atom('offset'), 'slice.offset')));
      const limit = params['limit'] === undefined ? null : Math.max(0, Math.floor(expectNumber(atom('limit'), 'slice.limit')));
      if (Array.isArray(value)) {
        const sliced = value.slice(offset, limit === null ? undefined : offset + limit);
        checkCollection(sliced.length, meter);
        return sliced;
      }
      if (typeof value === 'string') return limit === null ? value.slice(offset) : value.slice(offset, offset + limit);
      return abort(PLUGIN_ERROR_CODES.typeMismatch, 'slice.list must be an array or string');
    }
    case 'length': {
      const value = atom('value');
      if (typeof value === 'string' || Array.isArray(value)) return value.length;
      if (value !== null && typeof value === 'object') return Object.keys(value as JsonObject).length;
      return abort(PLUGIN_ERROR_CODES.typeMismatch, 'length.value must be a string, array, or object');
    }
    case 'branch': {
      const when = isTruthy(atom('when'));
      return when ? atom('then') : atom('otherwise');
    }
    case 'join': {
      const parts = expectArray(atom('parts'), 'join.parts');
      const deep = params['deep'] === undefined ? false : atom('deep') === true;
      const out: JsonObject = {};
      for (let i = 0; i < parts.length; i++) {
        const part = expectObject(parts[i], `join.parts[${i}]`);
        for (const [key, value] of Object.entries(part)) {
          if (deep && typeof out[key] === 'object' && out[key] !== null && !Array.isArray(out[key]) &&
              typeof value === 'object' && value !== null && !Array.isArray(value)) {
            out[key] = { ...(out[key] as JsonObject), ...(value as JsonObject) };
          } else {
            out[key] = value;
          }
        }
      }
      return out;
    }
    case 'delay': {
      const scopeValue = requireScope<Extract<CapabilityScope, { capability: 'timer' }>>(meter, 'timer', node.kind);
      const requested = Math.floor(expectNumber(atom('ms'), 'delay.ms'));
      if (!delayAllowed(scopeValue, requested)) {
        abort(PLUGIN_ERROR_CODES.delayTooLong, `delay ${requested}ms exceeds the timer grant (${scopeValue.maxDelayMs}ms)`);
      }
      meter.effects.push({ kind: 'delay', detail: { requestedMs: requested, executed: false } });
      return { delayedMs: requested };
    }
    case 'http-loopback': {
      const scopeValue = requireScope<Extract<CapabilityScope, { capability: 'net-loopback' }>>(meter, 'net-loopback', node.kind);
      meter.httpRequests += 1;
      if (meter.httpRequests > scopeValue.maxRequestsPerInvoke) {
        abort(PLUGIN_ERROR_CODES.requestQuotaExceeded, `loopback quota exceeded: ${scopeValue.maxRequestsPerInvoke} per invocation`);
      }
      const url = expectString(atom('url'), 'http-loopback.url');
      if (!loopbackUrlAllowed(scopeValue, url)) abort(PLUGIN_ERROR_CODES.urlNotAllowed, `url '${url.slice(0, 128)}' is not inside the loopback allowlist`);
      const method = params['method'] === undefined ? 'GET' : expectString(atom('method'), 'http-loopback.method');
      if (method !== 'GET' && method !== 'POST') abort(PLUGIN_ERROR_CODES.paramInvalid, 'http-loopback.method must be GET or POST');
      const maxBytes = params['maxBytes'] === undefined ? 65_536 : Math.max(1, Math.min(262_144, Math.floor(expectNumber(atom('maxBytes'), 'http-loopback.maxBytes'))));
      const body = params['body'] === undefined ? null : atom('body');
      meter.effects.push({ kind: 'http-loopback', detail: { url, method, maxBytes } });
      if (meter.ports.loopback === undefined) {
        abort(PLUGIN_ERROR_CODES.permissionDenied, 'no loopback port was supplied by the host');
      }
      const result = meter.ports.loopback({ url, method, body, maxBytes });
      if (!result.ok) abort(result.error.code, `loopback call failed: ${result.error.message}`);
      return result.value;
    }
    case 'emit-event': {
      const scopeValue = requireScope<Extract<CapabilityScope, { capability: 'events' }>>(meter, 'events', node.kind);
      const topic = expectString(params['topic'] as JsonValue, 'emit-event.topic');
      if (!publishAllowed(scopeValue, topic)) abort(PLUGIN_ERROR_CODES.topicNotAllowed, `topic '${topic}' is not inside the publish patterns`);
      const payload = atom('payload');
      meter.effects.push({ kind: 'emit-event', detail: { topic } });
      meter.ports.emit?.(topic, payload);
      return { emitted: topic };
    }
    case 'tool-call': {
      const scopeValue = requireScope<Extract<CapabilityScope, { capability: 'tools' }>>(meter, 'tools', node.kind);
      const tool = expectString(params['tool'] as JsonValue, 'tool-call.tool');
      if (!toolAllowed(scopeValue, tool)) abort(PLUGIN_ERROR_CODES.toolNotWhitelisted, `tool '${tool}' is not whitelisted`);
      const args = expectObject(atom('args'), 'tool-call.args');
      meter.effects.push({ kind: 'tool-call', detail: { tool } });
      if (meter.ports.tools === undefined) abort(PLUGIN_ERROR_CODES.permissionDenied, 'no tool port was supplied by the host');
      const result = meter.ports.tools(tool, args);
      if (!result.ok) abort(result.error.code, `tool '${tool}' failed: ${result.error.message}`);
      return result.value;
    }
    case 'storage.get': case 'storage.put': case 'storage.delete': case 'storage.list': {
      const scopeValue = requireScope<Extract<CapabilityScope, { capability: 'storage' }>>(meter, 'storage', node.kind);
      const port = meter.ports.storage;
      if (port === undefined) abort(PLUGIN_ERROR_CODES.permissionDenied, 'no storage port was supplied by the host');
      if (node.kind === 'storage.list') {
        const prefix = params['prefix'] === undefined ? '' : expectString(atom('prefix'), 'storage.list.prefix');
        if (prefix.length > 0 && !storageKeyAllowed(scopeValue, `${prefix}x`)) {
          abort(PLUGIN_ERROR_CODES.namespaceEscape, `prefix '${prefix}' escapes the granted namespace`);
        }
        const keys = port.list(prefix).slice(0, meter.budget.maxCollectionSize);
        meter.effects.push({ kind: node.kind, detail: { prefix } });
        return keys;
      }
      const key = expectString(atom('key'), `${node.kind}.key`);
      if (!storageKeyAllowed(scopeValue, key)) abort(PLUGIN_ERROR_CODES.namespaceEscape, `key '${key.slice(0, 64)}' escapes the granted namespace`);
      if (node.kind === 'storage.get') {
        meter.effects.push({ kind: node.kind, detail: { key } });
        const fetched = port.get(key);
        if (!fetched.ok) abort(fetched.error.code, fetched.error.message);
        return fetched.value;
      }
      if (node.kind === 'storage.delete') {
        meter.effects.push({ kind: node.kind, detail: { key } });
        port.delete(key);
        return { deleted: true, key };
      }
      const value = atom('value');
      meter.effects.push({ kind: node.kind, detail: { key } });
      port.put(key, value);
      return { stored: true, key };
    }
    case 'secret.resolve': {
      const scopeValue = requireScope<Extract<CapabilityScope, { capability: 'secrets-ref' }>>(meter, 'secrets-ref', node.kind);
      const ref = expectString(params['ref'] as JsonValue, 'secret.resolve.ref');
      if (!secretAllowed(scopeValue, ref)) abort(PLUGIN_ERROR_CODES.secretNotListed, `ref '${ref}' is not in the granted refs`);
      const resolution = meter.ports.secrets?.(ref);
      const available = resolution === undefined ? false : resolution.ok && resolution.value === true;
      meter.effects.push({ kind: node.kind, detail: { ref, available } });
      return { ref, available };
    }
    case 'fail': {
      const message = atom('message');
      const code = params['code'] === undefined ? PLUGIN_ERROR_CODES.nodeFailed : expectString(params['code'] as JsonValue, 'fail.code');
      abort(code, typeof message === 'string' ? message : JSON.stringify(message));
    }
  }
}

function runInner(innerNodes: readonly OpNode[], innerOutput: string, outer: Scope, meter: Meter): JsonValue {
  const plan = planGraph(innerNodes, innerOutput);
  if (!plan.ok) throw new SandboxAbort(plan.error);
  const inner: Scope = {
    values: outer.values, input: outer.input, item: outer.item, acc: outer.acc
  };
  for (const node of plan.value) {
    checkWallClock(meter);
    chargeStep(meter);
    inner.values.set(node.id, evaluateNode(node, inner, meter));
  }
  const value = inner.values.get(innerOutput);
  if (value === undefined) abort(PLUGIN_ERROR_CODES.graphInvalid, `inner output '${innerOutput}' produced no value`);
  return value;
}
