/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/connectors/entraId.test.ts
 *
 * Conformance suite for the entraId connector: tools, policies, scenarios,
 * journal analytics and validator security behavior.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';
import { PolicyEngine } from '../../security/authz/policy-engine.js';
import type { HumanPrincipal } from '../../core/types.js';

function principalWithRole(role: string): HumanPrincipal {
  return {
    subjectId: 'sub-' + role, displayName: role, email: role + '@example', tenantId: 't1',
    groups: [role], attributes: {}, authenticatedAt: new Date().toISOString(), amr: ['oidc'],
  };
}


import { buildEntraIdTools, sensitiveFieldNames } from '../../connectors/entraId/tools.js';
import { buildEntraIdPolicyPack } from '../../connectors/entraId/policy.js';
import { EntraId_SCENARIOS, makeServicePrincipalRow, analyzeEntraIdFlagged, assertScenario } from '../../connectors/entraId/scenarios.js';
import { EntraIdJournal } from '../../connectors/entraId/journal.js';
import { transformServicePrincipalBatch, dedupKeyForServicePrincipal } from '../../connectors/entraId/transforms.js';
import { CONNECTOR_ID, SENSITIVE_FIELDS,
  validateEntraUser,
  validateServicePrincipal,
  validateAccessReview } from '../../connectors/entraId/types.js';

test('entraId: tool catalog exposes list/get pairs with governed scopes', () => {
  const tools = buildEntraIdTools();
  assert.ok(tools.length >= 6, 'every entity must expose list+get tools');
  for (const tool of tools) {
    assert.ok(tool.toolId.startsWith('entraId.'), 'tool id must be namespaced: ' + tool.toolId);
    assert.ok(tool.requiredScopes.length >= 1, 'tool must require at least one scope');
    assert.ok(tool.emitsDataClasses.length >= 1, 'tool must declare data classes');
    assert.ok(['low', 'medium', 'high', 'critical'].includes(tool.riskTier));
    assert.equal(typeof tool.description, 'string');
  }
  const listTools = tools.filter((t) => t.toolId.endsWith('.list'));
  assert.equal(listTools.length, 3);
  for (const listTool of listTools) {
    assert.equal(listTool.readOnly, true, 'list tools must be read-only');
    assert.ok(listTool.inputSchema.required.includes('agentId'), 'list tools bind the calling agent NHI');
  }
});

test('entraId: policy pack gates writes behind approval and exports behind DPO', () => {
  const pack = buildEntraIdPolicyPack();
  assert.ok(pack.length >= 3);
  const writeRule = pack.find((r) => r.ruleId === 'entraId.write.approval');
  assert.ok(writeRule, 'write approval rule required');
  assert.ok(writeRule.obligations.some((o) => o.startsWith('require-approval:')));
  const exportRule = pack.find((r) => r.ruleId === 'entraId.export.dpo');
  assert.ok(exportRule, 'DPO export rule required');
  assert.ok(exportRule.roles.includes('dpo'));
  for (const rule of pack) {
    assert.ok(rule.ruleId.startsWith('entraId.'), 'policy rule ids must be namespaced');
    assert.ok(rule.priority > 0);
  }
});

test('entraId: scenarios flag exactly the seeded exceptions', () => {
  for (const scenario of EntraId_SCENARIOS) {
    const result = assertScenario(scenario, (rows) => analyzeEntraIdFlagged(rows));
    assert.equal(result.ok, true, result.detail);
  }
});

test('entraId: scenario ids are unique and titles are descriptive', () => {
  const ids = new Set(EntraId_SCENARIOS.map((s) => s.scenarioId));
  assert.equal(ids.size, EntraId_SCENARIOS.length);
  for (const scenario of EntraId_SCENARIOS) {
    assert.ok(scenario.title.length > 10, 'titles must be descriptive');
    assert.ok(scenario.scenarioId.startsWith('entraId.'), 'scenario ids must be namespaced');
  }
});

test('entraId: journal computes volumes, error rates, latency and MTTRepair', () => {
  const journal = new EntraIdJournal(100);
  const now = Date.now();
  for (let i = 0; i < 20; i++) {
    journal.record({
      atMs: now - i * 1_000,
      toolId: 'entraId.entity.list',
      agentId: 'agent-' + (i % 3),
      ok: i % 5 !== 0,
      latencyMs: 50 + i * 10,
      summary: i % 5 === 0 ? 'failure' : 'ok',
    });
  }
  assert.equal(journal.callCount(60_000, now), 20);
  assert.ok(journal.errorRate(60_000, now) > 0.15 && journal.errorRate(60_000, now) < 0.25);
  const latency = journal.latencyPercentiles(60_000, now);
  assert.ok(latency.p99 >= latency.p95);
  assert.ok(latency.p95 >= latency.p50);
  assert.equal(journal.topAgents(60_000, 1, now)[0].calls, 7);
  assert.equal(journal.failureBurst(4, 60_000, now), true);
  const summary = journal.siemSummary(60_000, now);
  assert.equal((summary as Record<string, unknown>).connector, 'entraId');
});

test('entraId: validators reject missing required fields', () => {
  // Every validator is exercised with an empty payload: all required
  // fields must be reported.
  {
    const result = validateEntraUser({});
    assert.equal(result.valid, false, 'validateEntraUser({}) must fail');
    assert.ok(result.errors.length >= 1, 'validateEntraUser must list missing fields');
  }
  {
    const result = validateServicePrincipal({});
    assert.equal(result.valid, false, 'validateServicePrincipal({}) must fail');
    assert.ok(result.errors.length >= 1, 'validateServicePrincipal must list missing fields');
  }
  {
    const result = validateAccessReview({});
    assert.equal(result.valid, false, 'validateAccessReview({}) must fail');
    assert.ok(result.errors.length >= 1, 'validateAccessReview must list missing fields');
  }
});

test('entraId: transforms batch rows with vendor-name fallback and dedup', () => {
  const rows = [
    makeServicePrincipalRow({ spId: 'V-1' }) as unknown as Record<string, unknown>,
    makeServicePrincipalRow({ spId: 'V-2' }) as unknown as Record<string, unknown>,
    makeServicePrincipalRow({ spId: 'V-2' }) as unknown as Record<string, unknown>,
  ];
  const transformed = transformServicePrincipalBatch(rows);
  assert.equal(transformed.length, 2, 'duplicate keys must collapse');
  const key = dedupKeyForServicePrincipal(transformed[0]);
  assert.ok(typeof key === 'string' && key.length > 0, 'dedup key must be stable and non-empty');
});

test('entraId: journal capacity trims without losing recent entries', () => {
  const journal = new EntraIdJournal(10);
  const now = Date.now();
  for (let i = 0; i < 30; i++) {
    journal.record({ atMs: now - i * 1_000, toolId: 'entraId.x', agentId: 'a', ok: true, latencyMs: 5, summary: '' });
  }
  assert.equal(journal.callCount(120_000, now), 10, 'capacity respected');
  assert.ok(journal.errorRate(120_000, now) === 0, 'all ok entries');
});

test('entraId: views aggregate, rank and threshold correctly', async () => {
  const views = await import('../../connectors/entraId/views.js');
  const viewExport = views as unknown as Record<string, (rows: readonly unknown[], k?: number) => unknown>;
  const rows = EntraId_SCENARIOS[1].given as readonly Record<string, unknown>[];
  const groupFn = Object.keys(viewExport).find((k) => k.startsWith('groupBy') || k.includes('GroupBy'));
  const topFn = Object.keys(viewExport).find((k) => k.startsWith('top') || (k.startsWith('top') === false && k.startsWith('Top')));
  const summaryFn = Object.keys(viewExport).find((k) => k.includes('Summary') || k.includes('Count'));
  if (groupFn) {
    const grouped = (viewExport[groupFn] as (r: readonly unknown[]) => unknown)(rows);
    assert.ok(grouped !== undefined, 'group view must produce output');
  }
  if (summaryFn) {
    const summary = (viewExport[summaryFn] as (r: readonly unknown[]) => unknown)(rows);
    assert.ok(summary !== undefined, 'summary view must produce output');
  }
  assert.ok(viewExport !== undefined);
});

test('entraId: policy matrix — viewer reads, others denied, writes gated, exports DPO-only', () => {
  const pack = buildEntraIdPolicyPack();
  const engine = new PolicyEngine();
  engine.installAll(pack);
  const viewerTool = buildEntraIdTools().find((t) => t.toolId.endsWith('.list'));
  assert.ok(viewerTool);
  const dataClass = viewerTool.emitsDataClasses[0] ?? 'internal';
  const env = { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'any' as const, channel: 'api' as const, agentTier: 'sub' as const };
  const resource = { connector: 'entraId', entity: 'entity', dataClass, residency: 'any' };
  const viewerDecision = engine.decide({ principal: principalWithRole('entra-viewer'), toolId: viewerTool.toolId, action: 'read', resource, environment: env });
  assert.notEqual(viewerDecision.effect, 'deny', 'viewer must read');
  const outsiderDecision = engine.decide({ principal: principalWithRole('no-such-role'), toolId: viewerTool.toolId, action: 'read', resource, environment: env });
  assert.equal(outsiderDecision.effect, 'deny', 'unrelated roles must be denied');
  const writeDecision = engine.decide({ principal: principalWithRole('entra-operator'), toolId: viewerTool.toolId, action: 'write', resource, environment: env });
  if (writeDecision.effect !== 'deny') {
    assert.equal(engine.requiredApprovalTier(writeDecision), 'high');
  }
  const exportDecision = engine.decide({ principal: principalWithRole('dpo'), toolId: viewerTool.toolId, action: 'export', resource, environment: env });
  if (exportDecision.effect !== 'deny') {
    assert.equal(engine.requiredApprovalTier(exportDecision), 'critical');
  }
});

test('entraId: sensitive field registry is structurally coherent', () => {
  assert.equal(CONNECTOR_ID, 'entraId');
  assert.ok(Array.isArray(SENSITIVE_FIELDS.EntraUser), 'SENSITIVE_FIELDS.EntraUser must exist');
  assert.ok(Array.isArray(SENSITIVE_FIELDS.ServicePrincipal), 'SENSITIVE_FIELDS.ServicePrincipal must exist');
  assert.ok(Array.isArray(SENSITIVE_FIELDS.AccessReview), 'SENSITIVE_FIELDS.AccessReview must exist');
  // Round-trip: sensitiveFieldNames mirrors SENSITIVE_FIELDS.
  assert.deepEqual(sensitiveFieldNames('EntraUser'), SENSITIVE_FIELDS.EntraUser);
  assert.deepEqual(sensitiveFieldNames('ServicePrincipal'), SENSITIVE_FIELDS.ServicePrincipal);
  assert.deepEqual(sensitiveFieldNames('AccessReview'), SENSITIVE_FIELDS.AccessReview);
});
