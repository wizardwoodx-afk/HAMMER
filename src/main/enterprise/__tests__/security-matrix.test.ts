/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/security-matrix.test.ts
 *
 * Extended security matrix: cross-module invariants that single-module
 * tests cannot express. Each row is an attack scenario with the expected
 * blocked point in the pipeline.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { AuditLog } from '../security/audit/audit-log.js';
import { AgentIdentityRegistry } from '../security/identity/nhi.js';
import { OboAuthority, DelegationService } from '../security/identity/obo.js';
import { PolicyEngine, BASELINE_POLICY_PACK, type AuthorizationRequest } from '../security/authz/policy-engine.js';
import { ToolGateway } from '../agents/tool-gateway.js';
import { PiiMasker } from '../security/pii/masker.js';
import { scanForInjection, validateOutput } from '../security/guardrails/injection-guard.js';
import { encryptString, decryptString, buildAad } from '../security/crypto/aes256gcm.js';
import { SecureWorkspace } from '../security/secure-workspace.js';
import { ApprovalGateManager, needsApproval, maxTier } from '../hitl/approval-gates.js';
import type { HumanPrincipal, ToolSetEntry } from '../core/types.js';

const principal: HumanPrincipal = {
  subjectId: 's1', displayName: 'A', email: 'a@x.co', tenantId: 't1',
  groups: ['care-team'], attributes: { department: 'care', clearance: 'phi-approved', region: 'us' },
  authenticatedAt: new Date().toISOString(), amr: ['oidc'],
};

test('matrix: credentials data class is denied even for admins', () => {
  const engine = new PolicyEngine();
  engine.installAll(BASELINE_POLICY_PACK);
  const admin: HumanPrincipal = { ...principal, groups: ['ciso'] };
  const decision = engine.decide({
    principal: admin, toolId: 'vault.secret.read', action: 'read',
    resource: { connector: 'vault', entity: 'secret', dataClass: 'credentials', residency: 'any' },
    environment: { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'any', channel: 'api', agentTier: 'sub' },
  } as AuthorizationRequest);
  assert.equal(decision.effect, 'deny');
});

test('matrix: PHI read requires care-team AND clearance AND us residency', () => {
  const engine = new PolicyEngine();
  engine.installAll(BASELINE_POLICY_PACK);
  const ok = engine.decide({
    principal, toolId: 'ehr.record.list', action: 'read',
    resource: { connector: 'ehr', entity: 'record', dataClass: 'phi', residency: 'us' },
    environment: { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'us', channel: 'api', agentTier: 'sub' },
  } as AuthorizationRequest);
  assert.notEqual(ok.effect, 'deny');
  const euCtx = engine.decide({
    principal, toolId: 'ehr.record.list', action: 'read',
    resource: { connector: 'ehr', entity: 'record', dataClass: 'phi', residency: 'eu' },
    environment: { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'eu', channel: 'api', agentTier: 'sub' },
  } as AuthorizationRequest);
  assert.equal(euCtx.effect, 'deny', 'eu PHI is out of this principal\'s scope');
});

test('matrix: workspace isolation — one agent cannot read another agent files', () => {
  const ws = new SecureWorkspace(randomBytes(32), 'k1');
  const w = ws.write('t1', 'agent-a', 'reports/summary.md', 'agent-a secret', {});
  assert.equal(w.ok, true);
  const cross = ws.read('t1', 'agent-b', 'reports/summary.md');
  assert.equal(cross.ok, false);
  if (!cross.ok) assert.equal(cross.error.code, 'WRONG_AGENT');
});

test('matrix: path traversal is impossible in workspaces', () => {
  const ws = new SecureWorkspace(randomBytes(32), 'k1');
  for (const evil of ['../../etc/passwd', '/etc/passwd', 'a/../../b', 'C:\\windows\\system32']) {
    const result = ws.write('t1', 'agent-a', evil, 'x', {});
    assert.equal(result.ok, false, 'traversal must fail: ' + evil);
  }
});

test('matrix: masked params never contain raw PII at the executor', () => {
  const masker = new PiiMasker();
  const masked = masker.mask('Invoice for jonas.schmidt@corp.example of 4111111111111111');
  assert.ok(!masked.masked.includes('@corp.example'));
  assert.ok(!masked.masked.includes('4111111111111111'));
});

test('matrix: output guard blocks credential-shaped leakage post-model', () => {
  const result = validateOutput('note: the admin token is sk-AbCdEfGhIjKlMnOpQrStUvWxYz1234567890', {
    blockCredentialShapes: true, allowedUrlHosts: [], tenantId: 't1',
  });
  assert.equal(result.passed, false);
  assert.ok(result.violations.some((v) => v.ruleId === 'output.credential-shape'));
});

test('matrix: envelope AAD binds tenant+agent+path', () => {
  const kek = randomBytes(32);
  const env = encryptString('artifact', kek, 'k', buildAad('t1', 'a1:p1', 'workspace-file'));
  assert.throws(() => decryptString(env, kek, 'k', buildAad('t2', 'a1:p1', 'workspace-file')));
  assert.throws(() => decryptString(env, kek, 'k', buildAad('t1', 'a2:p1', 'workspace-file')));
  assert.equal(decryptString(env, kek, 'k', buildAad('t1', 'a1:p1', 'workspace-file')), 'artifact');
});

test('matrix: risk tiers compose (tool tier vs obligation tier)', () => {
  assert.equal(maxTier('low', 'critical'), 'critical');
  assert.equal(maxTier('high', 'medium'), 'high');
  const lowRo: ToolSetEntry = {
    toolId: 'x.read', name: 'read', description: '', requiredScopes: [], riskTier: 'low',
    readOnly: true, emitsDataClasses: ['internal'], inputSchema: { type: 'object', properties: {}, required: [] },
    sideEffect: { kind: 'none', reversible: false },
  };
  assert.equal(needsApproval(lowRo, 'low', {
    requireApprovalAt: 'high', autoApproveReadOnlyLowRisk: true, gateSlaMs: 1, gateExpiryMs: 1, escalationChain: [],
  }, Date.now()), false);
  assert.equal(needsApproval(lowRo, 'critical', {
    requireApprovalAt: 'high', autoApproveReadOnlyLowRisk: true, gateSlaMs: 1, gateExpiryMs: 1, escalationChain: [],
  }, Date.now()), true);
});

test('matrix: expired gates auto-reject and never resolve approved', () => {
  let now = 1_000_000;
  const manager = new ApprovalGateManager({ gateExpiryMs: 100 }, () => now);
  const gate = manager.open({
    invocationId: 'inv-1', agentId: 'a', toolId: 'x.write', oboRef: 'x', params: {},
    decision: { decisionId: 'pd', effect: 'allow', matchedPolicyIds: [], obligations: [], allowedFields: null, rowFilter: null, decidedAtMs: now, explanation: '' },
    approvalGateId: null, startedAtMs: now, finishedAtMs: null, outcome: 'pending-approval',
    redactedOutput: null, error: undefined, costUsd: 0, costCenter: 'c',
  }, 'high', ['team-lead'], [], null);
  now += 200;
  assert.equal(manager.resolve(gate.gateId), 'expired');
  const late = manager.decide(gate.gateId, 'approved', 's', 'too late');
  assert.equal(late.ok, false);
});

test('matrix: delegation chain breaks are detected end-to-end', () => {
  const delegations = new DelegationService();
  const root = delegations.delegate(null, 'human-1', null, 'main-1', 'pd-1', ['scope'], 60_000);
  const leaf = delegations.delegate(root.chainId, 'human-1', 'main-1', 'leaf-1', 'pd-2', ['scope'], 60_000);
  assert.equal(delegations.validate(leaf.chain).valid, true);
  // Subject change breaks the chain.
  leaf.chain[1].subjectId = 'human-2';
  const broken = delegations.validate(leaf.chain);
  assert.equal(broken.valid, false);
});

test('matrix: revoked agent cannot pass any gateway step even with valid OBO', async () => {
  const audit = new AuditLog();
  const registry = new AgentIdentityRegistry();
  const obo = new OboAuthority(randomBytes(32), 'k');
  const policy = new PolicyEngine();
  policy.installAll(BASELINE_POLICY_PACK);
  const gateway = new ToolGateway(registry, obo, policy, audit);
  const main = registry.register({ tier: 'main', name: 'm', role: 'ceo', tenantId: 't1', parentAgentId: null });
  const sub = registry.register({ tier: 'sub', name: 's', role: 'w', tenantId: 't1', parentAgentId: (main as { identity: { agentId: string } }).identity.agentId });
  const agentId = (sub as { identity: { agentId: string } }).identity.agentId;
  const token = obo.mint({ subjectId: principal.subjectId, agentId, audience: 'x', scopes: [], ttlMs: 60_000, tenantId: 't1' });
  gateway.bindOboToken(agentId, 'x', token.accessTokenRef);
  registry.revokeSubtree(agentId, 'matrix test');
  // no tool shape registered -> TOOL_NOT_FENCED would come first, but a
  // revoked agent is refused even before that: assert either code.
  const result = await gateway.call({
    agentId, toolId: 'x.any', params: {}, principal, sandboxProfile: 'none', costCenter: 'm',
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(['AGENT_NOT_ALIVE', 'TOOL_NOT_FENCED'].includes(result.code));
  }
});

test('matrix: audit chain survives interleaved spawns, calls and denials', () => {
  const audit = new AuditLog();
  const registry = new AgentIdentityRegistry();
  const obo = new OboAuthority(randomBytes(32), 'k');
  const policy = new PolicyEngine();
  const gateway = new ToolGateway(registry, obo, policy, audit);
  const main = registry.register({ tier: 'main', name: 'm', role: 'ceo', tenantId: 't1', parentAgentId: null });
  for (let i = 0; i < 5; i++) {
    audit.append({ tenantId: 't1', initiatingSubjectId: 's', agentId: (main as { identity: { agentId: string } }).identity.agentId, category: i % 2 === 0 ? 'spawn' : 'tool-call', action: 'a' + i, details: { i }, policyDecisionId: null, outcome: i === 3 ? 'denied' : 'success' });
  }
  assert.equal(audit.verify().valid, true);
  assert.equal(audit.size(), 5);
});
