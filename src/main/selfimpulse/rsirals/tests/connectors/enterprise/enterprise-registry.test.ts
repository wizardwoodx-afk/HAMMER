/**
 * Enterprise barrel + registry wiring (REQUIRED coverage): all nine platforms
 * register on the core ConnectorRegistry, capability rows are discoverable,
 * opt-in platforms (whatsapp-cloud, notion-enterprise) stay disabled by
 * default, and every factory instantiates through the composition root with
 * the injected offline transports — proving the barrel loads stand-alone with
 * its intentionally-colliding helper names kept in namespaces.
 */
import { describe, expect, it } from 'vitest';
import { ConnectorRegistry } from '../../../src/connectors/core/registry/registry.js';
import { BotTokenProvider } from '../../../src/connectors/core/auth/bot-token.js';
import {
  enterpriseConnectorRegistrations,
  enterpriseDefaultConfigs,
  enterpriseMetadata,
  registerEnterpriseConnectors,
} from '../../../src/connectors/enterprise/index.js';
import { FakeEnterpriseClient, FakeTokenClient, HmacTestSigner, ManualClock } from './helpers.js';

const NINE = ['github-enterprise', 'google-workspace', 'hubspot', 'jira', 'msgraph', 'notion-enterprise', 'salesforce', 'slack-enterprise', 'whatsapp-cloud'];

describe('enterprise barrel + registry wiring', () => {
  it('registers all nine platforms and returns their ids', () => {
    const registry = new ConnectorRegistry();
    const registered = registerEnterpriseConnectors(registry);
    expect([...registered].sort()).toEqual(NINE);
    for (const id of NINE) {
      expect(registry.has(id)).toBe(true);
      expect(registry.capabilities(id, 'enterprise')).toBeDefined();
      expect(registry.capabilities(id, 'enterprise').dataRecords !== undefined).toBe(true);
      expect(registry.capabilities(id, 'enterprise').sendMessages !== undefined).toBe(true);
    }
  });

  it('keeps the ToS-sensitive and allowlist-gated platforms opt-in', () => {
    const registrations = enterpriseConnectorRegistrations();
    expect(registrations['whatsapp-cloud']!.enabledByDefault).toBe(false);
    expect(registrations['notion-enterprise']!.enabledByDefault).toBe(false);
    for (const id of NINE.filter((i) => i !== 'whatsapp-cloud' && i !== 'notion-enterprise')) {
      expect(registrations[id]!.enabledByDefault).toBe(true);
    }
  });

  it('exposes nine metadata descriptors and default configs for each platform', () => {
    const metadata = enterpriseMetadata();
    expect(metadata).toHaveLength(9);
    for (const m of metadata) {
      expect(m.mode).toBe('enterprise');
      expect(m.authKinds.length).toBeGreaterThan(0);
      expect(m.features.length).toBeGreaterThan(0);
    }
    const configs = enterpriseDefaultConfigs();
    expect(Object.keys(configs).sort()).toEqual(NINE);
  });

  it('instantiates every platform through the composition root (offline transports)', () => {
    const registry = new ConnectorRegistry();
    registerEnterpriseConnectors(registry);
    const clock = new ManualClock();
    const http = new FakeEnterpriseClient();
    const signer = new HmacTestSigner('registry-test-key');
    const tokenClient = new FakeTokenClient();
    const botAuth = new BotTokenProvider({ providerId: 'bot:enterprise-test', platformId: 'test', token: 'registry-token' });

    const transports = { http, clock: clock.now, tokenClient };
    const sleepClock = { now: clock.now, sleep: clock.sleep };
    const authConfig = { botToken: 'registry-token' };
    const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
      ['msgraph', { entraTenantId: 't', clientId: 'c', clientSecret: 's' }, { transports }],
      ['google-workspace', { serviceAccountEmail: 'sa@p.iam.gserviceaccount.com', defaultDelegatedUser: 'a@corp.test' }, { signer, transports }],
      ['slack-enterprise', { orgId: 'T-ORG', signingSecret: 'signing' }, { authConfig, transports }],
      ['whatsapp-cloud', { phoneNumberId: '1', wabaId: '2', appSecret: 'as', verifyToken: 'vt' }, { authConfig, transports }],
      ['salesforce', { consumerKey: 'ck', apiUser: 'u@corp.test' }, { signer, transports: { http, tokenClient, clock: sleepClock } }],
      ['hubspot', { clientId: 'c', clientSecret: 's', refreshToken: 'r', webhookSecret: 'w', portalId: '1' }, { transports }],
      ['jira', { webhookSecret: 'w', userEmail: 'bot@corp.test', apiToken: 'tok' }, { transports }],
      ['github-enterprise', { appId: 1, org: 'acme', webhookSecret: 'w' }, { signer, transports }],
      ['notion-enterprise', { clientId: 'c', clientSecret: 's', refreshToken: 'r' }, { transports }],
    ];

    for (const [id, base, extra] of cases) {
      const config = { ...base, ...(extra['signer'] !== undefined ? { signer: extra['signer'] } : {}), transports: extra['transports'] };
      const connector = registry.create(id, 'enterprise', {
        config,
        // opt-in platforms (whatsapp-cloud, notion-enterprise) flip on here too
        enabled: true,
        authProvider: extra['authConfig'] === undefined ? botAuth : undefined,
        authConfig: extra['authConfig'] as Record<string, unknown> | undefined,
      });
      expect(connector.mode).toBe('enterprise');
      expect(connector.metadata.platformId).toBe(id);
      expect(connector.capabilities).toBeDefined();
      // personal suite untouched: enterprise ids never leak into it
      expect(connector.metadata.mode).not.toBe('personal');
    }
    expect(registry.instanceKeys().length).toBe(9);
  });

  it('throws for disabled-by-default platforms until explicitly enabled', () => {
    const registry = new ConnectorRegistry();
    registerEnterpriseConnectors(registry);
    const config = {
      config: { clientId: 'c', clientSecret: 's', refreshToken: 'r', transports: { http: new FakeEnterpriseClient(), clock: new ManualClock().now, tokenClient: new FakeTokenClient() } },
      authProvider: new BotTokenProvider({ providerId: 'bot:x', platformId: 'test', token: 't' }),
    };
    expect(() => registry.create('notion-enterprise', 'enterprise', config)).toThrow(/disabled by configuration/);
    const enabled = registry.create('notion-enterprise', 'enterprise', { ...config, enabled: true });
    expect(enabled.metadata.platformId).toBe('notion-enterprise');
  });

  it('exposes per-platform default config examples with real auth-ish placeholders', () => {
    const defaults = enterpriseDefaultConfigs();
    expect(defaults['msgraph']!.entraTenantId).toMatch(/^[0-9a-f-]{36}$/);
    expect(defaults['salesforce']!.apiUser).toContain('@');
    expect(defaults['whatsapp-cloud']!.appSecret).toBeTypeOf('string');
    expect(defaults['notion-enterprise']!.allowedDatabases).toEqual([]);
  });
});
