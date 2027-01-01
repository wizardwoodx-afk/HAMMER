/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/integration/ibmContextforge.int.test.ts
 *
 * Full-pipeline integration test for the ibmContextforge connector: NHI registry,
 * OBO authority, policy engine, masking, gateway execution and audit.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { AgentIdentityRegistry } from '../../security/identity/nhi.js';
import { OboAuthority } from '../../security/identity/obo.js';
import { PolicyEngine, type PolicyRule } from '../../security/authz/policy-engine.js';
import { AuditLog } from '../../security/audit/audit-log.js';
import { ToolGateway } from '../../agents/tool-gateway.js';
import { registerIbmContextforge } from '../../connectors/ibmContextforge/register.js';
import { buildIbmContextforgePolicyPack } from '../../connectors/ibmContextforge/policy.js';
import { buildIbmContextforgeTools } from '../../connectors/ibmContextforge/tools.js';
import { makeContextSourceRow } from '../../connectors/ibmContextforge/scenarios.js';
import type { HumanPrincipal } from '../../core/types.js';

/** Viewer principal: read access to ibmContextforge. */
const viewer: HumanPrincipal = {
  subjectId: 'sub-viewer', displayName: 'Viewer', email: 'viewer@example',
  tenantId: 't1', groups: ['contextforge-viewer'],
  attributes: { department: 'ops' },
  authenticatedAt: new Date().toISOString(), amr: ['oidc'],
};

/** Principal with no ibmContextforge roles at all. */
const outsider: HumanPrincipal = {
  ...viewer, subjectId: 'sub-outsider', groups: ['random-role'],
};

function bootGateway() {
  const audit = new AuditLog();
  const registry = new AgentIdentityRegistry();
  const policy = new PolicyEngine();
  const obo = new OboAuthority(randomBytes(32), 'kek-test');
  const gateway = new ToolGateway(registry, obo, policy, audit);
  registerIbmContextforge(gateway, policy, audit);
  return { audit, registry, policy, obo, gateway };
}

function registerAgentWithToken(args: {
  registry: AgentIdentityRegistry;
  obo: OboAuthority;
  gateway: ToolGateway;
  principal: HumanPrincipal;
}) {
  const { registry, obo, gateway, principal } = args;
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't1', parentAgentId: null });
  assert.ok(main.ok);
  const mainId = (main as { identity: { agentId: string } }).identity.agentId;
  const sub = registry.register({ tier: 'sub', name: 'test-worker', role: 'worker', tenantId: 't1', parentAgentId: mainId });
  assert.ok(sub.ok);
  const agentId = (sub as { identity: { agentId: string } }).identity.agentId;
  const token = obo.mint({
    subjectId: principal.subjectId, agentId, audience: 'ibmContextforge',
    scopes: ['ibmContextforge:read', 'ibmContextforge:analyze'], ttlMs: 60_000, tenantId: 't1',
  });
  gateway.bindOboToken(agentId, 'ibmContextforge', token.accessTokenRef);
  return agentId;
}

test('ibmContextforge: authorized viewer can list ContextSource through the full pipeline', async () => {
  const { audit, registry, obo, gateway } = bootGateway();
  const agentId = registerAgentWithToken({ registry, obo, gateway, principal: viewer });
  const result = await gateway.call({
    agentId, toolId: 'ibmContextforge.context_source.list', params: { agentId, limit: 10 },
    principal: viewer, sandboxProfile: 'none', costCenter: 'test:ibmContextforge',
  });
  assert.equal(result.ok, true, 'viewer list call must succeed: ' + (result.ok ? '' : result.detail));
  // The audit log must contain the tool call record.
  const records = audit.query({ category: 'tool-call' });
  assert.ok(records.length >= 1, 'tool call must be audited');
  const ourRecord = records.find((r) => r.action === 'ibmContextforge.context_source.list');
  assert.ok(ourRecord, 'audit record for ibmContextforge.context_source.list expected');
  // Cost attribution is attached.
  if (result.ok) {
    assert.ok(result.invocation.costUsd >= 0);
    assert.equal(result.invocation.toolId, 'ibmContextforge.context_source.list');
  }
});

test('ibmContextforge: outsider without the role is denied at query time', async () => {
  const { audit, registry, obo, gateway } = bootGateway();
  const agentId = registerAgentWithToken({ registry, obo, gateway, principal: outsider });
  const result = await gateway.call({
    agentId, toolId: 'ibmContextforge.context_source.list', params: { agentId, limit: 5 },
    principal: outsider, sandboxProfile: 'none', costCenter: 'test:ibmContextforge',
  });
  assert.equal(result.ok, false, 'outsider must not read ibmContextforge');
  if (!result.ok) assert.equal(result.code, 'POLICY_DENIED');
  const denied = audit.query({ category: 'tool-call' }).find((r) => r.outcome === 'denied');
  assert.ok(denied, 'denial must be audited');
});

test('ibmContextforge: agent without OBO token cannot invoke tools', async () => {
  const { audit, registry, policy, obo, gateway } = bootGateway();
  // Registered agent, but NO token bound.
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't1', parentAgentId: null });
  const sub = registry.register({
    tier: 'sub', name: 'tokenless', role: 'worker', tenantId: 't1',
    parentAgentId: (main as { identity: { agentId: string } }).identity.agentId,
  });
  assert.ok(sub.ok);
  const result = await gateway.call({
    agentId: (sub as { identity: { agentId: string } }).identity.agentId,
    toolId: 'ibmContextforge.context_source.list', params: { limit: 5 },
    principal: viewer, sandboxProfile: 'none', costCenter: 'test',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'OBO_FAILED');
});

test('ibmContextforge: revoked agent NHI is refused even with a valid token', async () => {
  const { registry, obo, gateway } = bootGateway();
  const agentId = registerAgentWithToken({ registry, obo, gateway, principal: viewer });
  registry.revokeSubtree(agentId, 'test revocation');
  const result = await gateway.call({
    agentId, toolId: 'ibmContextforge.context_source.list', params: { agentId, limit: 5 },
    principal: viewer, sandboxProfile: 'none', costCenter: 'test',
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'AGENT_NOT_ALIVE');
});

test('ibmContextforge: connector executors return analysis results with compute verdicts', async () => {
  const { audit, registry, obo, gateway, policy } = bootGateway();
  const agentId = registerAgentWithToken({ registry, obo, gateway, principal: viewer });
  // Find a custom analysis tool from the ibmContextforge registry.
  const tools = Object.getOwnPropertyNames(gateway).length; // gateway shape sanity
  assert.ok(tools > 0);
  const analysisToolId = 'ibmContextforge.sources_without_rls';
  const result = await gateway.call({
    agentId, toolId: analysisToolId,
    params: { agentId, query: JSON.stringify({ threshold: 0 }) },
    principal: viewer, sandboxProfile: 'none', costCenter: 'test:ibmContextforge',
  });
  if (result.ok) {
    const output = result.output as Record<string, unknown>;
    assert.ok(typeof output.flaggedCount === 'number');
    assert.ok(Array.isArray(output.sample));
    assert.equal(output.kind, 'sources_without_rls');
  } else {
    // Analysis tools may be denied by policy for this tier — verify it is
    // a POLICY_DENIED, never an internal error.
    assert.equal(result.code, 'POLICY_DENIED');
  }
});

test('ibmContextforge: policy pack integrates with the engine (rules resolve and decide)', () => {
  const engine = new PolicyEngine();
  const pack = buildIbmContextforgePolicyPack();
  engine.installAll(pack);
  const listTool = buildIbmContextforgeTools().find((t) => t.toolId === 'ibmContextforge.context_source.list');
  assert.ok(listTool, 'list tool must exist');
  const dataClass = listTool.emitsDataClasses[0] ?? 'internal';
  const decision = engine.decide({
    principal: viewer,
    toolId: 'ibmContextforge.context_source.list',
    action: 'read',
    resource: { connector: 'ibmContextforge', entity: 'context_source', dataClass, residency: 'any' },
    environment: { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'any', channel: 'api', agentTier: 'sub' },
  });
  assert.notEqual(decision.effect, 'deny', 'viewer role must read ibmContextforge');
  const writeDecision = engine.decide({
    principal: viewer,
    toolId: 'ibmContextforge.context_source.update',
    action: 'write',
    resource: { connector: 'ibmContextforge', entity: 'context_source', dataClass, residency: 'any' },
    environment: { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'any', channel: 'api', agentTier: 'sub' },
  });
  // Viewer is not a write role: denied; operator would carry approval.
  if (writeDecision.effect === 'deny') {
    assert.match(writeDecision.explanation, /policy/i);
  } else {
    assert.equal(engine.requiredApprovalTier(writeDecision), 'high');
  }
});

test('ibmContextforge: seeded rows flow through transforms with dedup', async () => {
  const { transformContextSourceBatch } = await import('../../connectors/ibmContextforge/transforms.js');
  const raws = [
    makeContextSourceRow({ sourceId: 'R-1' }) as unknown as Record<string, unknown>,
    makeContextSourceRow({ sourceId: 'R-1' }) as unknown as Record<string, unknown>,
    makeContextSourceRow({ sourceId: 'R-2' }) as unknown as Record<string, unknown>,
  ];
  const transformed = transformContextSourceBatch(raws);
  assert.equal(transformed.length, 2, 'duplicate rows must be deduped by key');
});
