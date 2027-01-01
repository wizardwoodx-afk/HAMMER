// ============================================================================
// Plugin contract vocabulary.
// ----------------------------------------------------------------------------
// Plugins are data: a manifest plus declarative operation graphs. The host
// validates the data, scopes capabilities through grants, and interprets the
// graphs under a resource budget. Nothing here loads code, spawns processes,
// or touches the network or filesystem.
// ============================================================================

import type { RiskLevel } from '../shared/plan';

export type JsonValue = null | string | number | boolean | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue | undefined }
export type Millis = number;

export type PluginSlug = string;
export type PluginVersion = string;

export type PluginState = 'installed' | 'active' | 'disabled' | 'quarantined' | 'uninstalled';
export const PLUGIN_STATES: readonly PluginState[] = Object.freeze([
  'installed', 'active', 'disabled', 'quarantined', 'uninstalled'
]);

export type PluginTrust = 'bundled' | 'verified' | 'community';
export const PLUGIN_TRUSTS: readonly PluginTrust[] = Object.freeze(['bundled', 'verified', 'community']);

// ---------------------------------------------------------------------------
// Capability requests and grants
// ---------------------------------------------------------------------------

export type CapabilityName =
  | 'storage' | 'timer' | 'net-loopback' | 'tools' | 'events' | 'secrets-ref';
export const CAPABILITY_NAMES: readonly CapabilityName[] = Object.freeze([
  'storage', 'timer', 'net-loopback', 'tools', 'events', 'secrets-ref'
]);

export type CapabilityRequest =
  | { readonly capability: 'storage'; readonly namespace: string; readonly maxEntries?: number }
  | { readonly capability: 'timer'; readonly maxDelayMs: number; readonly maxPending?: number }
  | { readonly capability: 'net-loopback'; readonly urlPrefixes: readonly string[]; readonly maxRequestsPerInvoke?: number }
  | { readonly capability: 'tools'; readonly allow: readonly string[] }
  | { readonly capability: 'events'; readonly publish: readonly string[]; readonly subscribe: readonly string[] }
  | { readonly capability: 'secrets-ref'; readonly refs: readonly string[] };

export type CapabilityScope =
  | { readonly capability: 'storage'; readonly namespace: string; readonly maxEntries: number }
  | { readonly capability: 'timer'; readonly maxDelayMs: number; readonly maxPending: number }
  | { readonly capability: 'net-loopback'; readonly urlPrefixes: readonly string[]; readonly maxRequestsPerInvoke: number }
  | { readonly capability: 'tools'; readonly allow: readonly string[] }
  | { readonly capability: 'events'; readonly publish: readonly string[]; readonly subscribe: readonly string[] }
  | { readonly capability: 'secrets-ref'; readonly refs: readonly string[] };

export type GrantStatus = 'active' | 'revoked' | 'expired';
export const GRANT_STATUSES: readonly GrantStatus[] = Object.freeze(['active', 'revoked', 'expired']);

export interface CapabilityGrant {
  readonly id: string;
  readonly pluginId: PluginSlug;
  readonly capability: CapabilityName;
  readonly scope: CapabilityScope;
  readonly grantedAt: Millis;
  readonly expiresAt: Millis | null;
  readonly status: GrantStatus;
  readonly grantedBy: string;
  readonly note: string | null;
}

export type GrantVerdict = 'missing' | 'exact' | 'narrowed' | 'broadened' | 'expired' | 'revoked';
export const GRANT_VERDICTS: readonly GrantVerdict[] = Object.freeze([
  'missing', 'exact', 'narrowed', 'broadened', 'expired', 'revoked'
]);

export interface CapabilityDiff {
  readonly capability: CapabilityName;
  readonly verdict: GrantVerdict;
  readonly requested: CapabilityRequest | null;
  readonly granted: CapabilityGrant | null;
  readonly detail: string;
}

// ---------------------------------------------------------------------------
// Operation graphs
// ---------------------------------------------------------------------------

export interface OpRef { readonly ref: string }

export function isOpRef(value: unknown): value is OpRef {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === 'ref' && typeof (value as { ref?: unknown }).ref === 'string';
}

export type OpAtom = JsonValue;

export type OpKind =
  | 'const' | 'input' | 'template'
  | 'text.stats' | 'text.split' | 'text.join' | 'text.replace'
  | 'math.arith' | 'math.round' | 'compare' | 'logic'
  | 'collect' | 'list.of' | 'map' | 'filter' | 'reduce' | 'find'
  | 'sort' | 'slice' | 'length' | 'branch' | 'join'
  | 'delay' | 'http-loopback' | 'emit-event' | 'tool-call'
  | 'storage.get' | 'storage.put' | 'storage.delete' | 'storage.list'
  | 'secret.resolve' | 'fail';

export const OP_KINDS: readonly OpKind[] = Object.freeze([
  'const', 'input', 'template', 'text.stats', 'text.split', 'text.join', 'text.replace',
  'math.arith', 'math.round', 'compare', 'logic', 'collect', 'list.of', 'map', 'filter',
  'reduce', 'find', 'sort', 'slice', 'length', 'branch', 'join', 'delay', 'http-loopback',
  'emit-event', 'tool-call', 'storage.get', 'storage.put', 'storage.delete', 'storage.list',
  'secret.resolve', 'fail'
] as readonly OpKind[]);

export const OP_KIND_CAPABILITY: Readonly<Record<OpKind, CapabilityName | null>> = Object.freeze({
  const: null, input: null, template: null,
  'text.stats': null, 'text.split': null, 'text.join': null, 'text.replace': null,
  'math.arith': null, 'math.round': null, compare: null, logic: null,
  collect: null, 'list.of': null, map: null, filter: null, reduce: null, find: null,
  sort: null, slice: null, length: null, branch: null, join: null,
  delay: 'timer', 'http-loopback': 'net-loopback', 'emit-event': 'events',
  'tool-call': 'tools', 'storage.get': 'storage', 'storage.put': 'storage',
  'storage.delete': 'storage', 'storage.list': 'storage',
  'secret.resolve': 'secrets-ref', fail: null
});

export type OpParams =
  | { readonly kind: 'const'; readonly value: JsonValue }
  | { readonly kind: 'input'; readonly path?: string }
  | { readonly kind: 'template'; readonly template: string }
  | { readonly kind: 'text.stats'; readonly text: OpAtom }
  | { readonly kind: 'text.split'; readonly text: OpAtom; readonly separator: string; readonly trim?: boolean; readonly dropEmpty?: boolean }
  | { readonly kind: 'text.join'; readonly parts: OpAtom; readonly separator: string }
  | { readonly kind: 'text.replace'; readonly text: OpAtom; readonly find: string; readonly replace: string; readonly all?: boolean }
  | { readonly kind: 'math.arith'; readonly op: 'add' | 'sub' | 'mul' | 'div' | 'min' | 'max' | 'pow'; readonly a: OpAtom; readonly b: OpAtom }
  | { readonly kind: 'math.round'; readonly value: OpAtom; readonly decimals?: number }
  | { readonly kind: 'compare'; readonly op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'startsWith' | 'endsWith' | 'in'; readonly a: OpAtom; readonly b: OpAtom }
  | { readonly kind: 'logic'; readonly op: 'and' | 'or' | 'not'; readonly terms: readonly OpAtom[] }
  | { readonly kind: 'collect'; readonly entries: Readonly<Record<string, OpAtom>> }
  | { readonly kind: 'list.of'; readonly items: readonly OpAtom[] }
  | { readonly kind: 'map'; readonly list: OpAtom; readonly element: readonly OpNode[]; readonly elementOutput: string }
  | { readonly kind: 'filter'; readonly list: OpAtom; readonly predicate: readonly OpNode[]; readonly predicateOutput: string }
  | { readonly kind: 'reduce'; readonly list: OpAtom; readonly init: OpAtom; readonly step: readonly OpNode[]; readonly stepOutput: string }
  | { readonly kind: 'find'; readonly list: OpAtom; readonly predicate: readonly OpNode[]; readonly predicateOutput: string }
  | { readonly kind: 'sort'; readonly list: OpAtom; readonly key?: string; readonly order?: 'asc' | 'desc' }
  | { readonly kind: 'slice'; readonly list: OpAtom; readonly offset?: number; readonly limit?: number }
  | { readonly kind: 'length'; readonly value: OpAtom }
  | { readonly kind: 'branch'; readonly when: OpAtom; readonly then: OpAtom; readonly otherwise: OpAtom }
  | { readonly kind: 'join'; readonly parts: readonly OpAtom[]; readonly deep?: boolean }
  | { readonly kind: 'delay'; readonly ms: OpAtom }
  | { readonly kind: 'http-loopback'; readonly url: OpAtom; readonly method?: 'GET' | 'POST'; readonly body?: OpAtom; readonly maxBytes?: number }
  | { readonly kind: 'emit-event'; readonly topic: string; readonly payload: OpAtom }
  | { readonly kind: 'tool-call'; readonly tool: string; readonly args: OpAtom; readonly timeoutMs?: number }
  | { readonly kind: 'storage.get'; readonly key: OpAtom }
  | { readonly kind: 'storage.put'; readonly key: OpAtom; readonly value: OpAtom }
  | { readonly kind: 'storage.delete'; readonly key: OpAtom }
  | { readonly kind: 'storage.list'; readonly prefix?: string }
  | { readonly kind: 'secret.resolve'; readonly ref: string }
  | { readonly kind: 'fail'; readonly message: OpAtom; readonly code?: string };

export interface OpNode {
  readonly id: string;
  readonly kind: OpKind;
  readonly params: OpParams;
}

export interface PluginGraph {
  readonly name: string;
  readonly description: string;
  readonly nodes: readonly OpNode[];
  readonly output: string;
}

// ---------------------------------------------------------------------------
// Manifest and bundle
// ---------------------------------------------------------------------------

export interface ParamSpec {
  readonly name: string;
  readonly type: 'string' | 'number' | 'boolean' | 'enum' | 'path' | 'json' | 'url' | 'secret_ref';
  readonly description: string;
  readonly required: boolean;
  readonly enumValues?: readonly string[];
}

export interface PluginToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly riskClass: RiskLevel;
  readonly readOnly: boolean;
  readonly graph: string;
  readonly parameters: readonly ParamSpec[];
  readonly category?: string;
  readonly latencyHint?: 'instant' | 'fast' | 'slow' | 'long';
}

export interface PluginManifest {
  readonly id: PluginSlug;
  readonly version: PluginVersion;
  readonly displayName: string;
  readonly description: string;
  readonly author: string;
  readonly homepage?: string;
  readonly capabilities: readonly CapabilityRequest[];
  readonly compat: { readonly engine: string };
  readonly entry: {
    readonly kind: 'op-graph';
    readonly main: string;
    readonly onActivate?: string;
    readonly onDeactivate?: string;
    readonly onMessage?: string;
  };
  readonly tools: readonly PluginToolDeclaration[];
  readonly tags?: readonly string[];
  readonly budgets?: Readonly<Record<string, number>>;
}

export interface PluginBundle {
  readonly manifest: PluginManifest;
  readonly graphs: readonly PluginGraph[];
}

export interface PluginRecord {
  readonly id: PluginSlug;
  readonly version: PluginVersion;
  readonly state: PluginState;
  readonly trust: PluginTrust;
  readonly manifest: PluginManifest;
  readonly graphs: readonly PluginGraph[];
}

export interface PluginToolSurface {
  readonly pluginId: PluginSlug;
  readonly declaration: PluginToolDeclaration;
  readonly fullName: string;
  readonly riskClass: RiskLevel;
  readonly requiresApproval: 'never' | 'once' | 'always';
}

export interface BudgetReport {
  readonly stepsUsed: number;
  readonly wallClockMs: number;
  readonly outputBytes: number;
  readonly inputBytes: number;
}
