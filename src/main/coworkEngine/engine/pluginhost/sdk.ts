// The SDK contract, exported as data. Every section is derived from the live
// tables the host enforces, so the published contract cannot drift from the
// runtime: a node kind or capability added to the tables appears here without
// editing this file.

import { BUDGET_HARD_CAPS, DEFAULT_BUDGET } from './budgets';
import { PLUGIN_ERROR_CODES } from './errors';
import { CAPABILITY_CATALOG, SCOPE_CLAMP_TABLE, ALL_GRANT_VERDICTS } from './permissions';
import { NODE_CATALOG } from './operations';
import { SANDBOX_GUARANTEES } from './sandbox';
import type { JsonObject, JsonValue } from './types';
import { CAPABILITY_NAMES, OP_KINDS, PLUGIN_STATES } from './types';

export const PLUGIN_SDK_VERSION = '1.0.0';

export const MANIFEST_TEMPLATE: JsonObject = Object.freeze({
  id: 'my-plugin',
  version: '1.0.0',
  displayName: 'My Plugin',
  description: 'What this plugin does.',
  author: 'your-name',
  capabilities: [{ capability: 'storage', namespace: 'my-plugin.' }],
  compat: { engine: '>=1.0.0 <2.0.0' },
  entry: { kind: 'op-graph', main: 'main' },
  tools: [{
    name: 'greet',
    description: 'Return a greeting for the given name.',
    riskClass: 'low',
    readOnly: true,
    graph: 'greet',
    parameters: [{ name: 'name', type: 'string', description: 'Who to greet.', required: true }]
  }],
  tags: ['example'],
  budgets: { maxSteps: 512, wallClockMs: 3000 }
} as JsonObject);

export function buildSdkExport(examples: readonly JsonObject[] = []): JsonObject {
  return {
    meta: {
      name: 'Plugin SDK',
      version: PLUGIN_SDK_VERSION,
      grammar: {
        pluginId: "[a-z][a-z0-9-]{1,63} — reserved: 'host'",
        graphOrToolName: 'lowercase [a-z0-9-] segments joined by dots',
        version: 'semver 2.0.0 (MAJOR.MINOR.PATCH[-pre])',
        engineRange: "comparator groups: '^1.2.3', '>=1 <2', '*', '||' alternatives"
      },
      philosophy: 'plugins are data: a manifest plus declarative operation graphs interpreted under grants and budgets'
    },
    manifestTemplate: MANIFEST_TEMPLATE,
    capabilities: {
      names: [...CAPABILITY_NAMES],
      catalog: CAPABILITY_NAMES.map((name) => {
        const meta = CAPABILITY_CATALOG[name];
        return {
          name: meta.name, displayName: meta.displayName, description: meta.description,
          grantDoc: meta.grantDoc, riskClass: meta.riskClass, requiresApproval: meta.requiresApproval
        };
      }),
      scopeClamps: SCOPE_CLAMP_TABLE,
      verdicts: [...ALL_GRANT_VERDICTS]
    },
    operations: {
      catalog: NODE_CATALOG.map((entry) => ({
        kind: entry.kind, capability: entry.capability, summary: entry.summary,
        pure: entry.pure, params: entry.params.map((param) => ({ ...param }))
      })),
      kinds: [...OP_KINDS],
      refSyntax: "params embed { ref: '<nodeId>' | '@input' | '@item' | '@acc' } wrappers; dotted paths dig into objects"
    },
    budgets: {
      defaults: DEFAULT_BUDGET,
      hardCaps: BUDGET_HARD_CAPS,
      note: 'manifest budgets are requests; the host clamps every dimension to the hard caps'
    },
    runtime: {
      executionModel: 'dataflow',
      guarantees: [...SANDBOX_GUARANTEES],
      lifecycle: [...PLUGIN_STATES]
    },
    errors: Object.values(PLUGIN_ERROR_CODES),
    examples: [...examples] as unknown as JsonValue[],
    bestPractices: [
      'Request the narrowest capability scopes that work; grants are reviewed against requests.',
      'Keep graphs small and split responsibilities across graphs and tools.',
      'Aggregate inside the graph before returning — output bytes are capped.',
      'Secret refs are availability probes; values stay in the host layer.',
      'Pin loopback ports in urlPrefixes.'
    ]
  };
}
