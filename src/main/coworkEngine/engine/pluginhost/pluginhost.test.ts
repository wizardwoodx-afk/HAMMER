// Behavioral tests for the in-house plugin contract. Every assertion exercises
// real validation, grant, budget, descriptor, interpreter or adapter output —
// no mocks of the module under test.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ToolRegistryImpl } from '../tools/registry';
import { DEFAULT_BUDGET, resolveBudget, BUDGET_HARD_CAPS } from './budgets';
import {
  activeSurfaces, bridgeAdapters, engineIncompatible, incompatibleRecords, parseAdapterName,
  registerAdapters, toToolDefinition, validateArgs
} from './bridge';
import { PLUGIN_ERROR_CODES } from './errors';
import { canonicalJson, topicMatches, prefixMatches } from './json';
import { isValidPluginId, namespaceEscapeIssue, sequentialIdFactory } from './ids';
import { validateBundle, validateManifest, canonicalManifestJson } from './manifest';
import { planGraph, validateGraphNodes, TOP_LEVEL_GRAPH_CONTEXT, NODE_CATALOG } from './operations';
import {
  createMemoryGrantStore, createPermissionService, narrowScope,
  compareScopeToRequest, storageKeyAllowed, publishAllowed, toolAllowed
} from './permissions';
import { buildSdkExport, PLUGIN_SDK_VERSION } from './sdk';
import { engineRangeSatisfies, versionSatisfies } from './semver';
import { describeSandbox, runGraph } from './sandbox';
import type { CapabilityGrant, JsonValue, OpNode, PluginGraph, PluginManifest, PluginRecord } from './types';
import { OP_KINDS } from './types';

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: 'word-count',
    version: '1.2.0',
    displayName: 'Word Count',
    description: 'Counts words in supplied text.',
    author: 'example',
    capabilities: [{ capability: 'storage', namespace: 'word-count.', maxEntries: 50 }],
    compat: { engine: '>=1.0.0 <2.0.0' },
    entry: { kind: 'op-graph', main: 'main' },
    tools: [{
      name: 'count', description: 'Count words.', riskClass: 'medium', readOnly: true,
      graph: 'main', parameters: [{ name: 'text', type: 'string', description: 'Input text.', required: true }]
    }],
    ...overrides
  };
}

function node(id: string, kind: OpNode['kind'], params: Record<string, unknown>): OpNode {
  return { id, kind, params: { kind, ...params } as OpNode['params'] };
}

function graph(nodes: readonly OpNode[], output = 'out'): PluginGraph {
  return { name: 'main', description: '', nodes, output };
}

function grantsFor(pluginId: string, m: PluginManifest): CapabilityGrant[] {
  const store = createMemoryGrantStore();
  const service = createPermissionService({ store, now: () => 1_000, newId: sequentialIdFactory(1) });
  const result = service.grantAllRequested(m, { grantedBy: 'test' });
  if (!result.ok) throw new Error(result.error.message);
  return [...result.value].map((grant) => ({ ...grant, pluginId }));
}

describe('plugin manifest validation', () => {
  it('accepts a complete manifest and returns the typed value', () => {
    const result = validateManifest(manifest() as unknown as JsonValue);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.manifest.id).toBe('word-count');
  });

  it('collects identity errors in one pass instead of failing on the first', () => {
    const invalid = { ...manifest(), id: 'Host', version: 'not-semver', displayName: '' };
    const result = validateManifest(invalid as unknown as JsonValue);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const codes = result.issues.map((issue) => issue.code);
      expect(codes).toEqual(expect.arrayContaining(['bad_slug', 'bad_semver', 'too_short']));
      expect(result.issues.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('rejects malformed capability requests but accepts risky-but-valid ones', () => {
    const bad = validateManifest({
      ...manifest(),
      capabilities: [
        { capability: 'storage', namespace: 'other-plugin.' },
        { capability: 'net-loopback', urlPrefixes: ['http://0.0.0.0/'] }
      ]
    } as unknown as JsonValue);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      const codes = bad.issues.map((issue) => issue.code);
      expect(codes).toContain('namespace_escape');
      expect(codes).toContain('not_loopback');
    }
    const valid = validateManifest({
      ...manifest(), capabilities: [{ capability: 'net-loopback', urlPrefixes: ['http://127.0.0.1:8420/'] }]
    } as unknown as JsonValue);
    expect(valid.ok).toBe(true);
  });

  it('validates manifest and graphs together, including cross-references and capability gating', () => {
    const withGraph = {
      manifest: manifest({
        tools: [{ ...manifest().tools[0], graph: 'missing' }]
      }),
      graphs: [graph([node('out', 'tool-call', { tool: 'host.count', args: {} })])]
    };
    const result = validateBundle(withGraph as unknown as { manifest: JsonValue; graphs: JsonValue });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const codes = result.issues.map((issue) => issue.code);
      expect(codes).toContain('entry_missing');
      expect(codes).toContain('capability_missing');
    }
  });

  it('refuses a manifest whose engine range excludes this host', () => {
    const incompatible = validateManifest(
      manifest({ compat: { engine: '>=2.0.0' } }) as unknown as JsonValue
    );
    expect(incompatible.ok).toBe(false);
    if (!incompatible.ok) {
      expect(incompatible.issues.map((issue) => issue.code)).toContain(PLUGIN_ERROR_CODES.engineIncompatible);
    }
    const accepted = validateManifest(
      manifest({ compat: { engine: '^1.0.0' } }) as unknown as JsonValue
    );
    expect(accepted.ok).toBe(true);
    const overridden = validateManifest(manifest() as unknown as JsonValue, { engineVersion: '2.0.0' });
    expect(overridden.ok).toBe(false);
  });

  it('refuses a bundle when the engine range excludes this host', () => {
    const bundle = {
      manifest: manifest({ compat: { engine: '>=9.0.0' } }),
      graphs: [graph([node('out', 'const', { value: 1 })])]
    };
    const result = validateBundle(bundle as unknown as { manifest: JsonValue; graphs: JsonValue });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((issue) => issue.code)).toContain(PLUGIN_ERROR_CODES.engineIncompatible);
    }
  });

  it('canonicalizes manifests so key order never changes the digest input', () => {
    const a = canonicalManifestJson(manifest());
    const b = canonicalManifestJson({ ...manifest(), tools: [...manifest().tools] } as PluginManifest);
    expect(a).toBe(b);
    expect(canonicalJson({ b: 1, a: [2, 1] } as never)).toBe('{"a":[2,1],"b":1}');
  });
});

describe('capability permission scopes', () => {
  it('narrows numeric fields down to host clamps', () => {
    const scope = narrowScope({ capability: 'timer', maxDelayMs: 999_999, maxPending: 999 });
    expect(scope).toEqual({ capability: 'timer', maxDelayMs: 60_000, maxPending: 16 });
    const storage = narrowScope({ capability: 'storage', namespace: 'p.', maxEntries: 999_999 });
    expect(storage).toEqual({ capability: 'storage', namespace: 'p.', maxEntries: 50_000 });
  });

  it('refuses to grant a capability the manifest never requested', () => {
    const service = createPermissionService({
      store: createMemoryGrantStore(), now: () => 0, newId: sequentialIdFactory(1)
    });
    const result = service.grant('word-count', 'events', manifest(), { grantedBy: 'test' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(PLUGIN_ERROR_CODES.permissionMissing);
  });

  it('reports exact, narrowed, missing and revoked verdicts on review', () => {
    const store = createMemoryGrantStore();
    const service = createPermissionService({ store, now: () => 100, newId: sequentialIdFactory(1) });
    const granted = service.grantAllRequested(
      manifest({ capabilities: [
        { capability: 'storage', namespace: 'word-count.', maxEntries: 99_999 },
        { capability: 'timer', maxDelayMs: 500 }
      ] }),
      { grantedBy: 'test' }
    );
    expect(granted.ok).toBe(true);
    if (!granted.ok) return;
    const review = service.review('word-count', manifest({
      capabilities: [
        { capability: 'storage', namespace: 'word-count.', maxEntries: 99_999 },
        { capability: 'timer', maxDelayMs: 500 },
        { capability: 'events', publish: ['x'], subscribe: [] }
      ]
    }));
    const verdicts = new Map(review.diffs.map((diff) => [diff.capability, diff.verdict]));
    expect(verdicts.get('storage')).toBe('narrowed');
    expect(verdicts.get('timer')).toBe('exact');
    expect(verdicts.get('events')).toBe('missing');

    service.revoke(granted.value[0].id);
    const afterRevoke = service.review('word-count', manifest());
    expect(afterRevoke.diffs.find((diff) => diff.capability === 'storage')?.verdict).toBe('revoked');
    expect(service.activeGrants('word-count').some((grant) => grant.capability === 'storage')).toBe(false);
  });

  it('detects a broadened grant during scope comparison', () => {
    const comparison = compareScopeToRequest(
      { capability: 'tools', allow: ['host.a'] },
      { capability: 'tools', allow: ['host.a', 'host.b'] }
    );
    expect(comparison.verdict).toBe('broadened');
  });

  it('enforces namespace, topic and tool allowlists at evaluation time', () => {
    expect(storageKeyAllowed({ capability: 'storage', namespace: 'p.', maxEntries: 10 }, 'p.key')).toBe(true);
    expect(storageKeyAllowed({ capability: 'storage', namespace: 'p.', maxEntries: 10 }, 'q.key')).toBe(false);
    expect(topicMatches('meeting.notes.*', 'meeting.notes.draft')).toBe(true);
    expect(topicMatches('meeting.notes.*', 'meeting.other')).toBe(false);
    expect(publishAllowed({ capability: 'events', publish: ['meeting.#'], subscribe: [] }, 'meeting.notes.draft')).toBe(true);
    expect(toolAllowed({ capability: 'tools', allow: ['host.count'] }, 'host.other')).toBe(false);
    expect(prefixMatches(['http://127.0.0.1:8420/'], 'http://127.0.0.1:8420/x')).toBe(true);
  });

  it('validates identifier grammar and namespace ownership', () => {
    expect(isValidPluginId('word-count')).toBe(true);
    expect(isValidPluginId('host')).toBe(false);
    expect(isValidPluginId('Bad')).toBe(false);
    expect(namespaceEscapeIssue('word-count', 'word-count.')).toBeNull();
    expect(namespaceEscapeIssue('word-count', 'word-count.extra.')).not.toBeNull();
  });
});

describe('budgets and operation graphs', () => {
  it('clamps manifest requests to hard caps and never raises them', () => {
    expect(resolveBudget({ maxSteps: 999_999 })).toEqual({ ...DEFAULT_BUDGET, maxSteps: BUDGET_HARD_CAPS.maxSteps });
    expect(resolveBudget(null)).toEqual(DEFAULT_BUDGET);
  });

  it('plans nodes in dependency order and rejects reference cycles', () => {
    const ordered = planGraph([
      node('out', 'math.arith', { op: 'add', a: { ref: 'a' }, b: { ref: 'b' } }),
      node('a', 'const', { value: 1 }),
      node('b', 'const', { value: 2 })
    ], 'out');
    expect(ordered.ok).toBe(true);
    if (ordered.ok) expect(ordered.value.map((item) => item.id)).toEqual(['a', 'b', 'out']);

    const cyclic = planGraph([
      node('a', 'const', { value: { ref: 'b' } }),
      node('b', 'const', { value: { ref: 'a' } })
    ], 'a');
    expect(cyclic.ok).toBe(false);
  });

  it('reports graph shape problems with paths', () => {
    const issues = validateGraphNodes([
      node('x', 'unknown-kind' as OpNode['kind'], {}),
      node('x', 'const', {})
    ], 'missing', TOP_LEVEL_GRAPH_CONTEXT);
    const codes = issues.map((issue) => issue.code);
    expect(codes).toContain('unknown_node');
    expect(codes).toContain('duplicate');
    expect(codes).toContain('missing_output');
  });

  it('denies a graph when its step budget is exhausted', () => {
    const many = graph([
      node('n1', 'const', { value: 1 }), node('n2', 'const', { value: 2 }),
      node('n3', 'const', { value: 3 }), node('n4', 'const', { value: 4 }),
      node('out', 'const', { value: 5 })
    ]);
    const result = runGraph({
      graph: many, input: null, budget: { ...DEFAULT_BUDGET, maxSteps: 2 },
      grants: [], ports: { now: () => 0 }
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(PLUGIN_ERROR_CODES.stepBudgetExceeded);
  });

  it('enforces input and output byte caps', () => {
    const simple = graph([node('out', 'input', {})]);
    const tooBigInput = runGraph({
      graph: simple, input: { text: 'x'.repeat(100) },
      budget: { ...DEFAULT_BUDGET, maxInputBytes: 4 }, grants: [], ports: { now: () => 0 }
    });
    expect(tooBigInput.ok).toBe(false);
    if (!tooBigInput.ok) expect(tooBigInput.error.code).toBe(PLUGIN_ERROR_CODES.inputTooLarge);

    const bigOutput = graph([node('out', 'const', { value: 'y'.repeat(100) })]);
    const tooBigOutput = runGraph({
      graph: bigOutput, input: null,
      budget: { ...DEFAULT_BUDGET, maxOutputBytes: 4 }, grants: [], ports: { now: () => 0 }
    });
    expect(tooBigOutput.ok).toBe(false);
    if (!tooBigOutput.ok) expect(tooBigOutput.error.code).toBe(PLUGIN_ERROR_CODES.outputTooLarge);
  });

  it('counts wall clock through the injected clock', () => {
    let tick = 0;
    const twoNodes = graph([node('a', 'const', { value: 1 }), node('out', 'const', { value: 2 })]);
    const result = runGraph({
      graph: twoNodes, input: null, budget: { ...DEFAULT_BUDGET, wallClockMs: 5 },
      grants: [], ports: { now: () => tick++ * 10 }
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(PLUGIN_ERROR_CODES.wallClockExceeded);
  });
});

describe('sandbox descriptor and dataflow interpretation', () => {
  it('describes a graph without executing code', () => {
    const m = manifest();
    const g = graph([node('out', 'text.stats', { text: { ref: '@input.text' } })]);
    const result = describeSandbox({ pluginId: m.id, graph: g, grants: grantsFor(m.id, m), budget: DEFAULT_BUDGET });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const descriptor = result.value;
    expect(descriptor.executionModel).toBe('dataflow');
    expect(descriptor.evalOrder).toEqual(['out']);
    expect(descriptor.privilegedKinds).toEqual([]);
    expect(descriptor.effectPorts).toEqual([]);
    expect(descriptor.guarantees.some((line) => line.includes('no code execution'))).toBe(true);
    expect(descriptor.budget).toEqual(DEFAULT_BUDGET);
  });

  it('refuses to describe privileged nodes without a matching grant', () => {
    const g = graph([node('out', 'tool-call', { tool: 'host.count', args: {} })]);
    const result = describeSandbox({ pluginId: 'word-count', graph: g, grants: [], budget: DEFAULT_BUDGET });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe(PLUGIN_ERROR_CODES.permissionMissing);
  });

  it('lists effect ports and capabilities when grants are present', () => {
    const m = manifest({
      capabilities: [
        { capability: 'tools', allow: ['host.count'] },
        { capability: 'events', publish: ['word.count.*'], subscribe: [] }
      ]
    });
    const g = graph([
      node('a', 'tool-call', { tool: 'host.count', args: {} }),
      node('out', 'emit-event', { topic: 'word.count.done', payload: { ref: 'a' } })
    ]);
    const result = describeSandbox({ pluginId: m.id, graph: g, grants: grantsFor(m.id, m), budget: DEFAULT_BUDGET });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.capabilities).toEqual(['events', 'tools']);
    expect(result.value.effectPorts).toEqual(['events', 'tools']);
    expect(result.value.privilegedKinds).toEqual(['emit-event', 'tool-call']);
  });

  it('interprets pure dataflow deterministically, including inner graphs', () => {
    const g = graph([
      node('split', 'text.split', { text: { ref: '@input.text' }, separator: ' ' }),
      node('out', 'map', {
        list: { ref: 'split' },
        element: [node('len', 'length', { value: { ref: '@item' } })],
        elementOutput: 'len'
      })
    ]);
    const invocation = {
      graph: g, input: { text: 'ab c de' }, budget: DEFAULT_BUDGET, grants: [], ports: { now: () => 0 }
    };
    const first = runGraph(invocation);
    const second = runGraph(invocation);
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.value.result).toEqual([2, 1, 2]);
      expect(first.value.result).toEqual(second.value.result);
      expect(first.value.stepsUsed).toBe(5);
      expect(first.value.effects).toEqual([]);
    }
  });

  it('rechecks grants at run time and records effect descriptors only', () => {
    const m = manifest({ capabilities: [
      { capability: 'timer', maxDelayMs: 100 },
      { capability: 'tools', allow: ['host.count'] }
    ] });
    const g = graph([
      node('delay', 'delay', { ms: 90 }),
      node('out', 'tool-call', { tool: 'host.count', args: { text: 'hi' } })
    ]);
    const denied = runGraph({
      graph: g, input: null, budget: DEFAULT_BUDGET, grants: [], ports: { now: () => 0 }
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe(PLUGIN_ERROR_CODES.permissionMissing);

    const allowed = runGraph({
      graph: g, input: null, budget: DEFAULT_BUDGET, grants: grantsFor(m.id, m),
      ports: { now: () => 0, tools: () => ({ ok: true, value: { words: 1 } }) }
    });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.value.effects.map((effect) => effect.kind)).toEqual(['delay', 'tool-call']);
      expect(allowed.value.result).toEqual({ words: 1 });
    }
  });
});

describe('tool bridge and SDK', () => {
  function record(state: PluginRecord['state'] = 'active', trust: PluginRecord['trust'] = 'bundled'): PluginRecord {
    return {
      id: 'word-count', version: '1.2.0', state, trust, manifest: manifest(), graphs: []
    };
  }

  it('never surfaces or bridges a plugin whose engine range excludes the host', () => {
    const compatible = record();
    const incompatible = {
      ...record(),
      id: 'retired-plugin',
      manifest: manifest({ compat: { engine: '>=2.0.0' } })
    };
    expect(activeSurfaces([compatible, incompatible])).toHaveLength(1);
    expect(bridgeAdapters([compatible, incompatible])).toHaveLength(1);
    expect(engineIncompatible(incompatible)).toBe(true);
    expect(engineIncompatible(compatible)).toBe(false);
    const failures = incompatibleRecords([compatible, incompatible]);
    expect(failures).toHaveLength(1);
    expect(failures[0].code).toBe(PLUGIN_ERROR_CODES.engineIncompatible);
  });

  it('surfaces only active plugins with namespaced tool names and clamped policy', () => {
    const surfaces = activeSurfaces([record(), record('disabled'), record('active', 'community')]);
    expect(surfaces).toHaveLength(2);
    expect(surfaces[0].fullName).toBe('plugin.word-count.count');
    expect(surfaces[0].requiresApproval).toBe('never');
    expect(surfaces[0].riskClass).toBe('low');
    expect(surfaces[1].requiresApproval).toBe('once');
    expect(surfaces[1].riskClass).toBe('low');
  });

  it('validates arguments before an adapter invokes anything', () => {
    const adapter = bridgeAdapters([record()])[0];
    expect(validateArgs(adapter.declaration, { text: 'hello' }).ok).toBe(true);
    const missing = validateArgs(adapter.declaration, {});
    const unknown = validateArgs(adapter.declaration, { text: 'hi', extra: 1 });
    expect(missing.ok).toBe(false);
    expect(unknown.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe(PLUGIN_ERROR_CODES.argsInvalid);
  });

  it('produces pure invocation descriptors by default and honors an injected port', () => {
    const defaultAdapter = bridgeAdapters([record()])[0];
    const descriptor = defaultAdapter.invoke({ text: 'hello' });
    expect(descriptor.ok && (descriptor.value as { dispatched?: boolean }).dispatched === false).toBe(true);

    const invoked: string[] = [];
    const adapter = bridgeAdapters([record()], (pluginId, graphName) => {
      invoked.push(`${pluginId}:${graphName}`);
      return { ok: true, value: { words: 2 } };
    })[0];
    expect(adapter.invoke({ text: 'a b' })).toEqual({ ok: true, value: { words: 2 } });
    expect(invoked).toEqual(['word-count:main']);
  });

  it('registers adapters into the engine tool registry', async () => {
    const registry = new ToolRegistryImpl();
    const adapters = bridgeAdapters([record()]);
    const outcomes = registerAdapters({ register: (adapter) => registry.register(toToolDefinition(adapter, z.object({ text: z.string() }))) }, adapters);
    expect(outcomes).toHaveLength(1);
    expect(registry.size()).toBe(1);
    expect(registry.get('plugin.word-count.count')?.name).toBe('plugin.word-count.count');

    const result = await registry.get('plugin.word-count.count')!.execute({ text: 'hello' }, {
      runId: 'r1', workspaceRoot: '.', principal: 'test',
      authorization: { mode: 'readonly', decidedAt: 'now' }, log: console
    });
    expect(result.ok).toBe(true);
    expect(parseAdapterName(adapters[0].fullName)).toEqual({ pluginId: 'word-count', toolName: 'count' });
  });

  it('exports the SDK contract from the live tables', () => {
    const sdk = buildSdkExport([{ id: 'word-count', summary: 'Word counting.' }]);
    const meta = sdk['meta'] as unknown as Record<string, unknown>;
    expect(meta['version']).toBe(PLUGIN_SDK_VERSION);
    const operations = sdk['operations'] as unknown as { kinds: readonly string[]; catalog: readonly unknown[] };
    const capabilities = sdk['capabilities'] as unknown as { names: readonly string[] };
    expect(operations.kinds).toEqual([...OP_KINDS]);
    expect(operations.catalog).toHaveLength(NODE_CATALOG.length);
    expect(capabilities.names).toContain('storage');
    expect(capabilities.names).toContain('secrets-ref');
  });

  it('checks engine compatibility ranges with fail-closed semantics', () => {
    expect(versionSatisfies('1.5.0', '>=1.0.0 <2.0.0')).toBe(true);
    expect(versionSatisfies('2.1.0', '>=1.0.0 <2.0.0')).toBe(false);
    expect(versionSatisfies('not-a-version', '*')).toBe(false);
    expect(engineRangeSatisfies('>=1.0.0 <2.0.0')).toBe(true);
    expect(engineRangeSatisfies('>=2.0.0')).toBe(false);
    expect(engineRangeSatisfies('nonsense')).toBe(false);
  });
});
