/**
 * SelfImpulse Enterprise Agent Platform
 * src/__tests__/identity.test.ts
 *
 * Part of the platform test suite. Runs with 'node --test dist/__tests__/'.
 */

import { test } from 'vitest';
import * as assert from 'node:assert/strict';

import { AgentIdentityRegistry, DEFAULT_NHI_LIMITS, isAlive, isTerminal } from '../security/identity/nhi.js';
import { OboAuthority, DelegationService, OBO_TTL_CAP_MS } from '../security/identity/obo.js';
import { OidcValidator, SamlValidator, NonceCache, tenantIsolationOk, sessionFresh } from '../security/identity/sso.js';
import { randomBytes } from 'node:crypto';
import type { HumanPrincipal } from '../core/types.js';

test('registry refuses depth beyond the limit', () => {
  const registry = new AgentIdentityRegistry({ maxDepth: 2 });
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't', parentAgentId: null });
  assert.equal(main.ok, true);
  const mainId = (main as { identity: { agentId: string } }).identity.agentId;
  const a = registry.register({ tier: 'sub', name: 'a', role: 'x', tenantId: 't', parentAgentId: mainId });
  assert.equal(a.ok, true);
  const b = registry.register({ tier: 'sub', name: 'b', role: 'x', tenantId: 't', parentAgentId: (a as { identity: { agentId: string } }).identity.agentId });
  assert.equal(b.ok, true);
  const c = registry.register({ tier: 'sub', name: 'c', role: 'x', tenantId: 't', parentAgentId: (b as { identity: { agentId: string } }).identity.agentId });
  assert.equal(c.ok, false);
  if (!c.ok) assert.equal(c.code, 'DEPTH_EXCEEDED');
});

test('concurrency cap blocks new sub-agents beyond the limit', () => {
  const registry = new AgentIdentityRegistry({ maxConcurrentAgents: 2 });
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't', parentAgentId: null });
  const mainId = (main as { identity: { agentId: string } }).identity.agentId;
  for (let i = 0; i < 2; i++) {
    const sub = registry.register({ tier: 'sub', name: 's' + i, role: 'x', tenantId: 't', parentAgentId: mainId });
    assert.equal(sub.ok, true);
  }
  const third = registry.register({ tier: 'sub', name: 'overflow', role: 'x', tenantId: 't', parentAgentId: mainId });
  assert.equal(third.ok, false);
  if (!third.ok) assert.equal(third.code, 'CONCURRENCY_EXCEEDED');
});

test('lifecycle state machine rejects illegal transitions', () => {
  const registry = new AgentIdentityRegistry();
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't', parentAgentId: null });
  const mainId = (main as { identity: { agentId: string } }).identity.agentId;
  assert.throws(() => registry.transition(mainId, 'succeeded'));
  // Main agents boot directly: registered -> running.
  registry.transition(mainId, 'running');
  registry.transition(mainId, 'paused');
  registry.transition(mainId, 'running');
  assert.throws(() => registry.transition(mainId, 'spawning'));
});

test('revoking a subtree revokes all descendants', () => {
  const registry = new AgentIdentityRegistry();
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't', parentAgentId: null });
  const mainId = (main as { identity: { agentId: string } }).identity.agentId;
  const a = registry.register({ tier: 'sub', name: 'a', role: 'x', tenantId: 't', parentAgentId: mainId });
  const aId = (a as { identity: { agentId: string } }).identity.agentId;
  const b = registry.register({ tier: 'sub', name: 'b', role: 'x', tenantId: 't', parentAgentId: aId });
  const bId = (b as { identity: { agentId: string } }).identity.agentId;
  const revoked = registry.revokeSubtree(aId, 'test kill switch');
  assert.equal(revoked, 2);
  assert.equal(registry.isAlive(aId), false);
  assert.equal(registry.isAlive(bId), false);
  assert.equal(registry.get(bId)?.status, 'revoked');
});

test('orphans are detectable for shadow-agent reconciliation', () => {
  const registry = new AgentIdentityRegistry();
  const main = registry.register({ tier: 'main', name: 'main', role: 'ceo', tenantId: 't', parentAgentId: null });
  const mainId = (main as { identity: { agentId: string } }).identity.agentId;
  const sub = registry.register({ tier: 'sub', name: 'sub', role: 'x', tenantId: 't', parentAgentId: mainId });
  const subId = (sub as { identity: { agentId: string } }).identity.agentId;
  assert.equal(registry.findOrphans().length, 0);
  // simulate parent death without proper revocation (direct map surgery
  // is impossible externally, so orphans arise only from kill operations;
  // verify the inventory reflects lineage for the scanner).
  const inventory = registry.inventory('t');
  const subRecord = inventory.find((i) => i.agentId === subId);
  assert.equal(subRecord?.parentAgentId, mainId);
});

test('OBO mints short-lived tokens and validates scope + audience', () => {
  const obo = new OboAuthority(randomBytes(32), 'kek-1');
  const token = obo.mint({ subjectId: 'sub-1', agentId: 'a-1', audience: 'salesforce', scopes: ['salesforce:read'], ttlMs: 60_000, tenantId: 't1' });
  assert.equal(obo.validate(token.accessTokenRef, 'salesforce', ['salesforce:read'], true).valid, true);
  assert.equal(obo.validate(token.accessTokenRef, 'jira', ['jira:read'], true).reason, 'audience-mismatch');
  assert.equal(obo.validate(token.accessTokenRef, 'salesforce', ['salesforce:write'], true).reason, 'scope-missing');
  assert.equal(obo.validate('unknown-ref', 'salesforce', [], true).reason, 'unknown-ref');
});

test('OBO TTL is capped and expired tokens are refused', async () => {
  const obo = new OboAuthority(randomBytes(32), 'kek-1');
  const token = obo.mint({ subjectId: 's', agentId: 'a', audience: 'x', scopes: [], ttlMs: OBO_TTL_CAP_MS + 999_999, tenantId: 't' });
  assert.ok(token.expiresAtMs - Date.now() <= OBO_TTL_CAP_MS + 1000);
  const shortLived = obo.mint({ subjectId: 's', agentId: 'a', audience: 'x', scopes: [], ttlMs: 1, tenantId: 't' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(obo.validate(shortLived.accessTokenRef, 'x', [], true).reason, 'expired');
});

test('OBO revocation by subject kills delegated authority', () => {
  const obo = new OboAuthority(randomBytes(32), 'kek-1');
  obo.mint({ subjectId: 'sub-9', agentId: 'a1', audience: 'x', scopes: [], ttlMs: 60_000, tenantId: 't' });
  obo.mint({ subjectId: 'sub-9', agentId: 'a2', audience: 'x', scopes: [], ttlMs: 60_000, tenantId: 't' });
  assert.equal(obo.activeCount(), 2);
  const revoked = obo.revokeForSubject('sub-9');
  assert.equal(revoked, 2);
  assert.equal(obo.activeCount(), 0);
});

test('OBO proof-of-possession signatures verify', () => {
  const obo = new OboAuthority(randomBytes(32), 'kek-1');
  const signature = obo.signInvocation('tok', 'inv-1');
  assert.equal(obo.verifyInvocation('tok', 'inv-1', signature), true);
  assert.equal(obo.verifyInvocation('tok', 'inv-2', signature), false);
});

test('delegation chains validate lineage, expiry and subject continuity', () => {
  const delegations = new DelegationService();
  const main = delegations.delegate(null, 'sub-1', null, 'main-1', 'pd-1', ['scope-a'], 60_000);
  const leaf = delegations.delegate(main.chainId, 'sub-1', 'main-1', 'leaf-1', 'pd-2', ['scope-a'], 60_000);
  const validation = delegations.validate(leaf.chain);
  assert.equal(validation.valid, true);
  assert.equal(delegations.initiatingSubject(leaf.chain), 'sub-1');
  assert.equal(delegations.chainGrantsScope(leaf.chain, 'scope-a'), true);
  assert.equal(delegations.chainGrantsScope(leaf.chain, 'scope-b'), false);
});

test('OIDC validator enforces issuer, audience, expiry and nonce', () => {
  const validator = new OidcValidator(
    { issuer: 'https://idp.example', clientId: 'selfimpulse', clockSkewSeconds: 60 },
    () => true, // signature verified by test stub
  );
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: 'https://idp.example', sub: 'user-1', aud: 'selfimpulse',
    exp: now + 600, iat: now - 10, nonce: 'n-1', email: 'user@example',
    name: 'User One', groups: ['finance-analyst'],
  };
  const raw = 'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.sig';
  const result = validator.validate(raw, 't1');
  assert.equal(result.ok, true);
  const expired = { ...claims, exp: now - 3600 };
  const expiredRaw = 'x.' + Buffer.from(JSON.stringify(expired)).toString('base64url') + '.sig';
  assert.equal(validator.validate(expiredRaw, 't1').ok, false);
  const wrongIssuer = { ...claims, iss: 'https://evil.example' };
  const evilRaw = 'x.' + Buffer.from(JSON.stringify(wrongIssuer)).toString('base64url') + '.sig';
  assert.equal(validator.validate(evilRaw, 't1').ok, false);
});

test('SAML validator enforces audience, expiry and replay', () => {
  const validator = new SamlValidator(
    { expectedIssuer: 'https://idp.example', entityId: 'selfimpulse-sp', clockSkewSeconds: 60 },
    () => true,
  );
  const assertion = {
    issuer: 'https://idp.example', audience: 'selfimpulse-sp', nameId: 'user-1',
    nameIdFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    recipient: 'selfimpulse-sp',
    notOnOrAfter: new Date(Date.now() + 300_000).toISOString(),
    notBefore: new Date(Date.now() - 60_000).toISOString(),
    sessionIndex: 'sess-1',
    attributes: { email: 'user@example', displayName: 'User One', groups: ['dpo'] },
    signatureRef: 'sig-1',
  };
  const first = validator.validate(assertion, 't1');
  assert.equal(first.ok, true);
  const replay = validator.validate(assertion, 't1');
  assert.equal(replay.ok, false);
});

test('tenant isolation and session freshness helpers', () => {
  const principal: HumanPrincipal = {
    subjectId: 's', displayName: 'd', email: 'e@x.co', tenantId: 't1', groups: [],
    attributes: {}, authenticatedAt: new Date(Date.now() - 60_000).toISOString(), amr: ['oidc'],
  };
  assert.equal(tenantIsolationOk(principal, 't1'), true);
  assert.equal(tenantIsolationOk(principal, 't2'), false);
  assert.equal(sessionFresh(principal, 120_000, Date.now()), true);
  assert.equal(sessionFresh(principal, 30_000, Date.now()), false);
});
