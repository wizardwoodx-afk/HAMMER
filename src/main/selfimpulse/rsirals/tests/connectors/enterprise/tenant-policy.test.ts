/**
 * Tenant context + TenantPolicyGate + residency routing (REQUIRED coverage):
 * tenant parsing, per-tenant clientState derivation/verification (cross-tenant
 * replay rejected), data-residency endpoint routing + host enforcement, the
 * strict enterprise gate (read-only/isolated profiles deny write-scoped
 * actions; strict/isolated deny out-of-residency hosts), and tenant stamp
 * propagation into audit events through the enterprise bridge.
 */
import { describe, expect, it } from 'vitest';
import {
  TenantPolicyGate,
  actionScope,
  clientStateFor,
  defaultTenant,
  hostAllowedForResidency,
  parseTenantContext,
  resolveEndpoint,
  tenantAuditStamp,
  tenantSubject,
  verifyClientState,
  type EndpointRegistry,
} from '../../../src/connectors/enterprise/tenant.js';
import { authorizeTenantAction, buildEnterpriseSafetyBridge, EnterpriseEventFanout } from '../../../src/connectors/enterprise/safety.js';
import { ConnectorPolicyDeniedError } from '../../../src/connectors/core/errors/index.js';
import { PolicyEngine } from '../../../src/safety/policy/engine.js';
import { ALLOW_ALL_POLICY, safetyHarness, testTenant } from './helpers.js';

const ENDPOINTS: EndpointRegistry = {
  default: 'https://graph.microsoft.com/v1.0',
  regions: { eu: 'https://graph.microsoft.eu/v1.0' },
};

describe('tenant context', () => {
  it('parses a valid tenant and defaults the optional fields', () => {
    const tenant = parseTenantContext({ tenantId: 't-1', workspaceId: 'ws-1' });
    expect(tenant).not.toBeNull();
    expect(tenant!.tenantId).toBe('t-1');
    expect(tenant!.dataResidency).toBe('global');
    expect(tenant!.policyProfile).toBe('standard');
  });

  it('rejects malformed tenants (null → callers treat as unscoped)', () => {
    expect(parseTenantContext({ tenantId: '' })).toBeNull();
    expect(parseTenantContext('nope')).toBeNull();
    expect(parseTenantContext(null)).toBeNull();
  });

  it('derives stable per-tenant subjects for rate buckets', () => {
    expect(tenantSubject(testTenant(), 'msgraph')).toBe('msgraph:tenant-1:ws-1');
  });

  it('provides a single-tenant default', () => {
    const tenant = defaultTenant('org-9');
    expect(tenant.tenantId).toBe('default:org-9');
    expect(tenant.workspaceId).toBe('org-9');
  });
});

describe('data-residency routing', () => {
  it('routes global tenants to the default base', () => {
    expect(resolveEndpoint(ENDPOINTS, testTenant({ dataResidency: 'global' }))).toBe(ENDPOINTS.default);
  });

  it('routes eu-pinned tenants to the regional base', () => {
    expect(resolveEndpoint(ENDPOINTS, testTenant({ dataResidency: 'eu' }))).toBe('https://graph.microsoft.eu/v1.0');
  });

  it('falls back to the default when the region has no pin', () => {
    expect(resolveEndpoint(ENDPOINTS, testTenant({ dataResidency: 'apac' }))).toBe(ENDPOINTS.default);
  });

  it('enforces residency on hosts for strict profiles', () => {
    const eu = testTenant({ dataResidency: 'eu' });
    expect(hostAllowedForResidency('graph.microsoft.eu', eu, ENDPOINTS)).toBe(true);
    expect(hostAllowedForResidency('api.graph.microsoft.eu', eu, ENDPOINTS)).toBe(true);
    expect(hostAllowedForResidency('graph.microsoft.com', eu, ENDPOINTS)).toBe(false);
    // global tenants are unrestricted
    expect(hostAllowedForResidency('anything.example', testTenant(), ENDPOINTS)).toBe(true);
  });
});

describe('action scoping + strict enterprise gate', () => {
  it('classifies write-shaped actions', () => {
    expect(actionScope('connector.msgraph.sendMessage')).toBe('write');
    expect(actionScope('connector.salesforce.create')).toBe('write');
    expect(actionScope('connector.salesforce.bulkIngest')).toBe('write');
    expect(actionScope('connector.slack-enterprise.listChannels')).toBe('read');
    expect(actionScope('connector.hubspot.connect')).toBe('read');
  });

  const allowAll = new PolicyEngine(ALLOW_ALL_POLICY);

  it('read-only profiles deny write actions (fail-closed)', () => {
    const gate = new TenantPolicyGate(allowAll, testTenant({ policyProfile: 'read-only' }), ENDPOINTS);
    const decision = gate.evaluate({ kind: 'tool-call', name: 'connector.msgraph.sendMessage', params: {}, subject: 'test' }, 1_700_000_000_000);
    expect(decision.effect).toBe('deny');
    expect(decision.matchedRule).toBe('tenant.read-only');
  });

  it('isolated profiles deny writes AND out-of-residency hosts', () => {
    const gate = new TenantPolicyGate(allowAll, testTenant({ policyProfile: 'isolated', dataResidency: 'eu' }), ENDPOINTS);
    expect(gate.evaluate({ kind: 'tool-call', name: 'connector.x.create', params: {} }).effect).toBe('deny');
    const residency = gate.evaluate({ kind: 'tool-call', name: 'connector.x.list', params: {}, hosts: ['graph.microsoft.com'] });
    expect(residency.effect).toBe('deny');
    expect(residency.matchedRule).toBe('tenant.residency');
    expect(gate.evaluate({ kind: 'tool-call', name: 'connector.x.list', params: {}, hosts: ['graph.microsoft.eu'] }).effect).toBe('allow');
  });

  it('standard profiles fall through to the core policy gate', () => {
    const gate = new TenantPolicyGate(allowAll, testTenant(), ENDPOINTS);
    expect(gate.evaluate({ kind: 'tool-call', name: 'connector.msgraph.sendMessage', params: {} }).effect).toBe('allow');
  });
});

describe('tenant-scoped webhook clientState', () => {
  it('derives a per-tenant secret (tenant-1 ≠ tenant-2)', () => {
    const a = clientStateFor(testTenant({ tenantId: 't-a' }), 'shared-secret');
    const b = clientStateFor(testTenant({ tenantId: 't-b' }), 'shared-secret');
    expect(a).not.toBe(b);
    expect(a.startsWith('rsirals-t-a-')).toBe(true);
  });

  it('verifies timing-safely and rejects empties', () => {
    const expected = clientStateFor(testTenant(), 'shared-secret');
    expect(verifyClientState(expected, expected)).toBe(true);
    expect(verifyClientState(expected, '')).toBe(false);
    expect(verifyClientState(expected, 'rsirals-tenant-2-deadbeef')).toBe(false);
  });
});

describe('tenant propagation into audit events', () => {
  it('stamps the tenant on every audit row through the bridge', async () => {
    const harness = safetyHarness();
    const bridge = buildEnterpriseSafetyBridge({
      platform: 'msgraph',
      config: { safety: harness.ports },
      tenant: testTenant({ tenantId: 'audited-tenant', workspaceId: 'ws-audit' }),
      endpoints: ENDPOINTS,
      now: harness.clock.now,
    });
    await authorizeTenantAction(bridge, testTenant({ tenantId: 'audited-tenant', workspaceId: 'ws-audit' }), {
      name: 'connector.msgraph.sendMessage',
      params: { channelId: 'C1' },
    }, { traceId: 'trace-1' });
    const rows = (await harness.sink.readFrom(0)).map((l) => JSON.parse(l) as { action: { name: string; params: Record<string, unknown> } });
    expect(rows.length).toBeGreaterThan(0);
    const last = rows[rows.length - 1]!;
    const params = last.action.params as Record<string, unknown>;
    expect(params['tenantId']).toBe('audited-tenant');
    expect(params['workspaceId']).toBe('ws-audit');
    expect(params['dataResidency']).toBe('global');
    expect(params['policyProfile']).toBe('standard');
    expect(String(last.action.name)).toBe('connector.send');
  });

  it('blocks policy-denied writes with the typed error (fail-closed)', async () => {
    const harness = safetyHarness();
    const deny = new PolicyEngine({
      policyId: 'deny-writes',
      version: 1,
      defaultEffect: 'deny',
      rules: [{ id: 'deny-all-writes', description: 'test deny', effect: 'deny', scope: { kinds: ['tool-call'] }, priority: 10 }],
    });
    const bridge = buildEnterpriseSafetyBridge({
      platform: 'salesforce',
      config: { safety: { policyGate: deny, auditSink: harness.audit, bus: harness.bus } },
      tenant: testTenant(),
      endpoints: ENDPOINTS,
      now: harness.clock.now,
    });
    await expect(
      authorizeTenantAction(bridge, testTenant(), { name: 'connector.salesforce.create', params: { object: 'Case' } }),
    ).rejects.toBeInstanceOf(ConnectorPolicyDeniedError);
  });

  it('EnterpriseEventFanout fans events to local subscribers and the sink', () => {
    const seen: string[] = [];
    const fanout = new EnterpriseEventFanout({ emit: (event) => seen.push(`ctx:${(event as { type: string }).type}`) });
    const sub = fanout.subscribe((event) => {
      seen.push(`local:${(event as { type: string }).type}`);
    });
    fanout.emit({ type: 'connection.state', state: 'connected', platform: 'msgraph', from: 'disconnected', to: 'connected', at: 1 } as never);
    expect(seen).toEqual(['ctx:connection.state', 'local:connection.state']);
    sub.unsubscribe();
    fanout.emit({ type: 'connection.state', state: 'disconnected', platform: 'msgraph', from: 'connected', to: 'disconnected', at: 2 } as never);
    expect(seen.length).toBe(3);
  });

  it('tenantAuditStamp carries every tenant field', () => {
    const stamp = tenantAuditStamp(testTenant({ dataResidency: 'eu', policyProfile: 'strict' }));
    expect(stamp).toEqual({
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      dataResidency: 'eu',
      policyProfile: 'strict',
    });
  });
});
