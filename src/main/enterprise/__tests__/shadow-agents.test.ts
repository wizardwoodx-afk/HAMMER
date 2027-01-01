/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/shadow-agents.test.ts
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import { ShadowAgentScanner, type DiscoveredAccount } from '../observability/shadow-agents.js';
import { AgentIdentityRegistry } from '../security/identity/nhi.js';
import { AuditLog } from '../security/audit/audit-log.js';

function account(overrides: Partial<DiscoveredAccount>): DiscoveredAccount {
  return {
    accountId: 'acct-1', source: 'idp', externalName: 'svc-report-bot', scopes: ['report:read'],
    lastUsedAtMs: Date.now(), ownerSubjectId: 'sub-1', tenantId: 't1', discoveredAtMs: Date.now(),
    ...overrides,
  };
}

test('shadow scanner classifies account verdicts correctly', () => {
  const registry = new AgentIdentityRegistry();
  const audit = new AuditLog();
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't1', parentAgentId: null });
  const sub = registry.register({
    tier: 'sub', name: 'svc-report-bot', role: 'worker', tenantId: 't1',
    parentAgentId: (main as { identity: { agentId: string } }).identity.agentId,
  });
  assert.ok(sub.ok);
  const scanner = new ShadowAgentScanner(registry, audit);

  const findings = scanner.scan([
    account({}),                                    // matches NHI name -> managed
    account({ accountId: 'acct-2', externalName: 'ghost-bot', ownerSubjectId: null }), // orphaned
    account({ accountId: 'acct-3', externalName: 'sleepy-bot', lastUsedAtMs: Date.now() - 90 * 24 * 3600 * 1000 }), // dormant
    account({ accountId: 'acct-4', externalName: 'admin-bot', scopes: ['admin:*'] }), // overprivileged
  ]);
  const byName = new Map(findings.map((f) => [f.account.externalName, f.verdict]));
  assert.equal(byName.get('svc-report-bot'), 'managed');
  assert.equal(byName.get('ghost-bot'), 'orphaned');
  assert.equal(byName.get('sleepy-bot'), 'dormant');
  assert.equal(byName.get('admin-bot'), 'overprivileged');
  const summary = scanner.summary();
  assert.ok(summary.orphaned >= 1);
  const items = scanner.remediationItems();
  assert.ok(items.every((i) => i.workItem.requiresApproval === true));
});

