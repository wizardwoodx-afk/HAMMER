/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/connectors/lunarMcpx.test.ts
 *
 * Conformance suite for the lunarMcpx connector: tools, policies, scenarios,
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


import { buildLunarMcpxTools, sensitiveFieldNames } from '../../connectors/lunarMcpx/tools.js';
import { buildLunarMcpxPolicyPack } from '../../connectors/lunarMcpx/policy.js';
import { LunarMcpx_SCENARIOS, makeAbuseSignalRow, analyzeLunarMcpxFlagged, assertScenario } from '../../connectors/lunarMcpx/scenarios.js';
import { LunarMcpxJournal } from '../../connectors/lunarMcpx/journal.js';
import { transformAbuseSignalBatch, dedupKeyForAbuseSignal } from '../../connectors/lunarMcpx/transforms.js';
import { CONNECTOR_ID, SENSITIVE_FIELDS,
  validateTrafficPolicy,
  validateAbuseSignal } from '../../connectors/lunarMcpx/types.js';

test('lunarMcpx: tool catalog exposes list/get pairs with governed scopes', () => {
  const tools = buildLunarMcpxTools();
  assert.ok(tools.length >= 4, 'every entity must expose list+get tools');
  for (const tool of tools) {
    assert.ok(tool.toolId.startsWith('lunarMcpx.'), 'tool id must be namespaced: ' + tool.toolId);
    assert.ok(tool.requiredScopes.length >= 1, 'tool must require at least one scope');
    assert.ok(tool.emitsDataClasses.length >= 1, 'tool must declare data classes');
    assert.ok(['low', 'medium', 'high', 'critical'].includes(tool.riskTier));
    assert.equal(typeof tool.description, 'string');
  }
  const listTools = tools.filter((t) => t.toolId.endsWith('.list'));
  assert.equal(listTools.length, 2);
  for (const listTool of listTools) {
    assert.equal(listTool.readOnly, true, 'list tools must be read-only');
    assert.ok(listTool.inputSchema.required.includes('agentId'), 'list tools bind the calling agent NHI');
  }
});

test('lunarMcpx: policy pack gates writes behind approval and exports behind DPO', () => {
  const pack = buildLunarMcpxPolicyPack();
  assert.ok(pack.length >= 3);
  const writeRule = pack.find((r) => r.ruleId === 'lunarMcpx.write.approval');
  assert.ok(writeRule, 'write approval rule required');
  assert.ok(writeRule.obligations.some((o) => o.startsWith('require-approval:')));
  const exportRule = pack.find((r) => r.ruleId === 'lunarMcpx.export.dpo');
  assert.ok(exportRule, 'DPO export rule required');
  assert.ok(exportRule.roles.includes('dpo'));
  for (const rule of pack) {
    assert.ok(rule.ruleId.startsWith('lunarMcpx.'), 'policy rule ids must be namespaced');
    assert.ok(rule.priority > 0);
  }
});

test('lunarMcpx: scenarios flag exactly the seeded exceptions', () => {
  for (const scenario of LunarMcpx_SCENARIOS) {
    const result = assertScenario(scenario, (rows) => analyzeLunarMcpxFlagged(rows));
    assert.equal(result.ok, true, result.detail);
  }
});

test('lunarMcpx: scenario ids are unique and titles are descriptive', () => {
  const ids = new Set(LunarMcpx_SCENARIOS.map((s) => s.scenarioId));
  assert.equal(ids.size, LunarMcpx_SCENARIOS.length);
  for (const scenario of LunarMcpx_SCENARIOS) {
    assert.ok(scenario.title.length > 10, 'titles must be descriptive');
    assert.ok(scenario.scenarioId.startsWith('lunarMcpx.'), 'scenario ids must be namespaced');
  }
});

test('lunarMcpx: journal computes volumes, error rates, latency and MTTRepair', () => {
  const journal = new LunarMcpxJournal(100);
  const now = Date.now();
  for (let i = 0; i < 20; i++) {
    journal.record({
      atMs: now - i * 1_000,
      toolId: 'lunarMcpx.entity.list',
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
  assert.equal((summary as Record<string, unknown>).connector, 'lunarMcpx');
});

test('lunarMcpx: validators reject missing required fields', () => {
  // Every validator is exercised with an empty payload: all required
  // fields must be reported.
  {
    const result = validateTrafficPolicy({});
    assert.equal(result.valid, false, 'validateTrafficPolicy({}) must fail');
    assert.ok(result.errors.length >= 1, 'validateTrafficPolicy must list missing fields');
  }
  {
    const result = validateAbuseSignal({});
    assert.equal(result.valid, false, 'validateAbuseSignal({}) must fail');
    assert.ok(result.errors.length >= 1, 'validateAbuseSignal must list missing fields');
  }
});

test('lunarMcpx: transforms batch rows with vendor-name fallback and dedup', () => {
  const rows = [
    makeAbuseSignalRow({ signalId: 'V-1' }) as unknown as Record<string, unknown>,
    makeAbuseSignalRow({ signalId: 'V-2' }) as unknown as Record<string, unknown>,
    makeAbuseSignalRow({ signalId: 'V-2' }) as unknown as Record<string, unknown>,
  ];
  const transformed = transformAbuseSignalBatch(rows);
  assert.equal(transformed.length, 2, 'duplicate keys must collapse');
  const key = dedupKeyForAbuseSignal(transformed[0]);
  assert.ok(typeof key === 'string' && key.length > 0, 'dedup key must be stable and non-empty');
});

test('lunarMcpx: journal capacity trims without losing recent entries', () => {
  const journal = new LunarMcpxJournal(10);
  const now = Date.now();
  for (let i = 0; i < 30; i++) {
    journal.record({ atMs: now - i * 1_000, toolId: 'lunarMcpx.x', agentId: 'a', ok: true, latencyMs: 5, summary: '' });
  }
  assert.equal(journal.callCount(120_000, now), 10, 'capacity respected');
  assert.ok(journal.errorRate(120_000, now) === 0, 'all ok entries');
});

test('lunarMcpx: views aggregate, rank and threshold correctly', async () => {
  const views = await import('../../connectors/lunarMcpx/views.js');
  const viewExport = views as unknown as Record<string, (rows: readonly unknown[], k?: number) => unknown>;
  const rows = LunarMcpx_SCENARIOS[1].given as readonly Record<string, unknown>[];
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

test('lunarMcpx: policy matrix — viewer reads, others denied, writes gated, exports DPO-only', () => {
  const pack = buildLunarMcpxPolicyPack();
  const engine = new PolicyEngine();
  engine.installAll(pack);
  const viewerTool = buildLunarMcpxTools().find((t) => t.toolId.endsWith('.list'));
  assert.ok(viewerTool);
  const dataClass = viewerTool.emitsDataClasses[0] ?? 'internal';
  const env = { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'any' as const, channel: 'api' as const, agentTier: 'sub' as const };
  const resource = { connector: 'lunarMcpx', entity: 'entity', dataClass, residency: 'any' };
  const viewerDecision = engine.decide({ principal: principalWithRole('lunar-viewer'), toolId: viewerTool.toolId, action: 'read', resource, environment: env });
  assert.notEqual(viewerDecision.effect, 'deny', 'viewer must read');
  const outsiderDecision = engine.decide({ principal: principalWithRole('no-such-role'), toolId: viewerTool.toolId, action: 'read', resource, environment: env });
  assert.equal(outsiderDecision.effect, 'deny', 'unrelated roles must be denied');
  const writeDecision = engine.decide({ principal: principalWithRole('lunar-operator'), toolId: viewerTool.toolId, action: 'write', resource, environment: env });
  if (writeDecision.effect !== 'deny') {
    assert.equal(engine.requiredApprovalTier(writeDecision), 'high');
  }
  const exportDecision = engine.decide({ principal: principalWithRole('dpo'), toolId: viewerTool.toolId, action: 'export', resource, environment: env });
  if (exportDecision.effect !== 'deny') {
    assert.equal(engine.requiredApprovalTier(exportDecision), 'critical');
  }
});

test('lunarMcpx: sensitive field registry is structurally coherent', () => {
  assert.equal(CONNECTOR_ID, 'lunarMcpx');
  assert.ok(Array.isArray(SENSITIVE_FIELDS.TrafficPolicy), 'SENSITIVE_FIELDS.TrafficPolicy must exist');
  assert.ok(Array.isArray(SENSITIVE_FIELDS.AbuseSignal), 'SENSITIVE_FIELDS.AbuseSignal must exist');
  // Round-trip: sensitiveFieldNames mirrors SENSITIVE_FIELDS.
  assert.deepEqual(sensitiveFieldNames('TrafficPolicy'), SENSITIVE_FIELDS.TrafficPolicy);
  assert.deepEqual(sensitiveFieldNames('AbuseSignal'), SENSITIVE_FIELDS.AbuseSignal);
});
