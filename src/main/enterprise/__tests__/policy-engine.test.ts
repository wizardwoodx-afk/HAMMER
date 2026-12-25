/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/policy-engine.test.ts
 *
 * Part of the platform test suite. Runs with 'node --test dist/__tests__/'.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import {
  PolicyEngine, evaluateCondition, BASELINE_POLICY_PACK,
  type PolicyRule, type AuthorizationRequest,
} from '../security/authz/policy-engine.js';
import type { HumanPrincipal } from '../core/types.js';

const principal: HumanPrincipal = {
  subjectId: 'sub-1', displayName: 'Priya Raman', email: 'priya@corp.example',
  tenantId: 't1', groups: ['finance-analyst'],
  attributes: { department: 'finance', region: 'eu', clearance: 'phi-approved' },
  authenticatedAt: new Date().toISOString(), amr: ['oidc'],
};

function request(overrides: Partial<AuthorizationRequest> = {}): AuthorizationRequest {
  return {
    principal,
    toolId: 'sap.invoice.list',
    action: 'read',
    resource: { connector: 'sap', entity: 'invoice', dataClass: 'financial', residency: 'eu' },
    environment: { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'eu', channel: 'api', agentTier: 'sub' },
    ...overrides,
  };
}

test('baseline pack denies credentials class for everyone', () => {
  const engine = new PolicyEngine();
  engine.installAll(BASELINE_POLICY_PACK);
  const decision = engine.decide(request({
    resource: { connector: 'vault', entity: 'secret', dataClass: 'credentials', residency: 'eu' },
  }));
  assert.equal(decision.effect, 'deny');
});

test('finance roles read financial data with masking obligations', () => {
  const engine = new PolicyEngine();
  engine.installAll(BASELINE_POLICY_PACK);
  const decision = engine.decide(request());
  assert.notEqual(decision.effect, 'deny');
  const maskedFields = engine.parseFieldMaskObligation(decision);
  assert.ok(maskedFields.includes('iban'), 'iban must be masked');
  assert.ok(maskedFields.includes('accountNumber'), 'accountNumber must be masked');
});

test('row filter scopes records to principal region', () => {
  const engine = new PolicyEngine();
  engine.installAll(BASELINE_POLICY_PACK);
  const decision = engine.decide(request());
  const rows = [
    { region: 'eu', amount: 100 },
    { region: 'us', amount: 200 },
    { region: 'eu', amount: 300 },
  ];
  const filtered = engine.filterRows(decision, rows as Record<string, unknown>[], principal, {
    tenantId: 't1', nowMs: Date.now(), residencyRegion: 'eu', channel: 'api', agentTier: 'sub',
  });
  assert.equal(filtered.length, 2);
  assert.ok(filtered.every((r) => r['region'] === 'eu'));
});

test('field projection removes denied fields at query time', () => {
  const engine = new PolicyEngine();
  engine.installAll([{
    ruleId: 'test.field-allowlist',
    description: 'only public fields',
    effect: 'allow',
    tools: ['sap.*'],
    actions: ['read'],
    roles: [],
    allowedFields: ['invoiceId', 'currency'],
    dataClasses: ['financial'],
    obligations: [],
    priority: 10,
    enabled: true,
  }]);
  const decision = engine.decide(request());
  const projected = engine.projectRecord(decision, { invoiceId: 'I-1', currency: 'EUR', amount: 42, iban: 'DE89370400440532013000' });
  assert.equal(Object.keys(projected).sort().join(','), 'currency,invoiceId');
});

test('tenant isolation is enforced before any rule matches', () => {
  const engine = new PolicyEngine();
  const decision = engine.decide(request({
    environment: { tenantId: 'OTHER', nowMs: Date.now(), residencyRegion: 'eu', channel: 'api', agentTier: 'sub' },
  }));
  assert.equal(decision.effect, 'deny');
  assert.match(decision.explanation, /tenant/);
});

test('unknown tool/action combination is denied by default', () => {
  const engine = new PolicyEngine();
  const decision = engine.decide(request());
  assert.equal(decision.effect, 'deny');
});

test('ABAC condition evaluator handles and/or/not/comparisons', () => {
  const resource = { connector: 'x', entity: 'y', dataClass: 'internal' as const, residency: 'eu' };
  const env = { tenantId: 't1', nowMs: Date.now(), residencyRegion: 'eu', channel: 'api' as const, agentTier: 'sub' as const };
  assert.equal(evaluateCondition("principal.attributes.department == 'finance'", principal, resource, env), true);
  assert.equal(evaluateCondition("principal.attributes.department != 'finance'", principal, resource, env), false);
  assert.equal(evaluateCondition("principal.attributes.region == 'eu' and principal.attributes.clearance == 'phi-approved'", principal, resource, env), true);
  assert.equal(evaluateCondition("not (principal.attributes.region == 'us')", principal, resource, env), true);
  assert.equal(evaluateCondition("principal.groups in 'finance-analyst'", principal, resource, env), true);
  assert.equal(evaluateCondition("principal.email contains 'priya'", principal, resource, env), true);
  assert.equal(evaluateCondition("principal.displayName startsWith 'Priya'", principal, resource, env), true);
  assert.equal(evaluateCondition("principal.email matches '^priya'", principal, resource, env), true);
});

test('malformed ABAC conditions throw (fail closed at the engine)', () => {
  const engine = new PolicyEngine();
  engine.installAll([{
    ruleId: 'bad.condition',
    description: 'broken condition never grants',
    effect: 'allow',
    tools: ['sap.*'],
    actions: ['read'],
    roles: [],
    allowedFields: null,
    dataClasses: ['financial'],
    condition: 'this is ) not valid',
    obligations: [],
    priority: 50,
    enabled: true,
  }]);
  const decision = engine.decide(request());
  assert.equal(decision.effect, 'deny');
});

test('write actions carry approval obligations', () => {
  const engine = new PolicyEngine();
  engine.installAll(BASELINE_POLICY_PACK);
  const decision = engine.decide(request({ action: 'write', toolId: 'sap.invoice.update' }));
  assert.equal(engine.requiredApprovalTier(decision), 'high');
});

test('deny beats allow regardless of priority', () => {
  const engine = new PolicyEngine();
  const rules: PolicyRule[] = [
    { ruleId: 'allow.all', description: 'allow', effect: 'allow', tools: ['*'], actions: ['read'], roles: [], allowedFields: null, dataClasses: ['internal'], obligations: [], priority: 10, enabled: true },
    { ruleId: 'deny.secret', description: 'deny', effect: 'deny', tools: ['sap.*'], actions: ['read'], roles: [], allowedFields: [], dataClasses: ['internal'], obligations: [], priority: 1, enabled: true },
  ];
  engine.installAll(rules);
  assert.equal(engine.decide(request()).effect, 'deny');
});
