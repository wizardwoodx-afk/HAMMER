/**
 * Personal barrel + registry + safety integration (REQUIRED coverage): all
 * five messaging connectors registered on the core ConnectorRegistry
 * (factories, capabilities, descriptors, WhatsApp opt-in enablement),
 * registry-driven instantiation with a full message round-trip, the safety
 * gate fail-closed (policy-denied sends blocked with a hash-chained audit
 * line; no-gate configurations block too), inbound PII scanning through the
 * safety bridge, rate-limit queueing (429 → wait → retry + audited
 * ratelimit.hit), and health aggregation through the core HealthRegistry.
 * Fully offline: scripted PlatformClient + injected transports.
 */
import { describe, expect, it } from 'vitest';
import {
  messagingConnectorRegistrations,
  messagingMetadata,
  registerMessagingConnectors,
} from '../../../src/connectors/personal/index.js';
import { ConnectorRegistry } from '../../../src/connectors/core/registry/registry.js';
import { BotTokenProvider } from '../../../src/connectors/core/auth/bot-token.js';
import { ConnectorPolicyDeniedError } from '../../../src/connectors/core/errors/index.js';
import type { ChannelConnector } from '../../../src/connectors/core/ports.js';
import { HealthRegistry } from '../../../src/core/health/health.js';
import {
  ALLOW_ALL_POLICY,
  DENY_SENDS_POLICY,
  auditFor,
  auditLines,
  connectorHarness,
  flush,
  safetyHarness,
  FakePlatformClient,
  type ConnectorHarness,
  type SafetyHarness,
} from './helpers.js';
import { TelegramConnector } from '../../../src/connectors/personal/telegram/connector.js';
import { CONNECTOR_TOPICS } from '../../../src/connectors/core/schemas/events.js';

const T0 = 1_700_000_000_000;

/** Bot API ok envelope. */
function ok(result: unknown): Record<string, unknown> {
  return { ok: true, result };
}

interface RegistryFixture extends ConnectorHarness {
  registry: ConnectorRegistry;
  safety: SafetyHarness;
  http: FakePlatformClient;
  events: ConnectorHarness['events'];
}

/** A registry with all five messaging platforms + a telegram HTTP script. */
function registryFixture(policy = ALLOW_ALL_POLICY): RegistryFixture {
  const registry = new ConnectorRegistry({ now: () => T0 });
  const ids = registerMessagingConnectors(registry);
  expect(ids.sort()).toEqual(['discord', 'matrix', 'slack', 'telegram', 'whatsapp']);
  const http = new FakePlatformClient();
  http.stub('POST', '/getMe', ok({ id: 9001, is_bot: true, username: 'rsirals_bot', first_name: 'Rsirals' }));
  http.stub('POST', '/getUpdates', ok([]));
  http.route('POST', '/sendMessage', () => ({ json: ok({ message_id: 77, date: Math.floor(T0 / 1000), chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' }, text: null }) }));
  const safety = safetyHarness({ policy, now: () => T0 });
  const base = connectorHarness('telegram', { botToken: '11:AAtelegr4m' }, { http, safety });
  return { ...base, registry, safety, http };
}

describe('personal messaging registry', () => {
  it('registers all five platforms with capabilities + descriptors', () => {
    const registry = new ConnectorRegistry();
    registerMessagingConnectors(registry);
    for (const [id, reg] of Object.entries(messagingConnectorRegistrations())) {
      expect(registry.has(id)).toBe(true);
      expect(reg.modes).toEqual(['personal']);
      expect(reg.capabilities.sendMessages).toBe(true);
      expect(reg.capabilities.receiveMessages).toBe(true);
    }
    // platform-specific capability facts stay honest
    expect(registry.capabilities('discord', 'personal').maxMessageLength).toBe(2000);
    expect(registry.capabilities('telegram', 'personal').maxMessageLength).toBe(4096);
    expect(registry.capabilities('slack', 'personal').maxMessageLength).toBe(4000);
    expect(registry.capabilities('matrix', 'personal').reactions).toBe(true);
    expect(registry.capabilities('whatsapp', 'personal').presence).toBe(true);
    // descriptors cover every platform with the ToS banner on whatsapp
    const meta = new Map(messagingMetadata().map((m) => [m.platformId, m]));
    expect([...meta.keys()].sort()).toEqual(['discord', 'matrix', 'slack', 'telegram', 'whatsapp']);
    expect(meta.get('whatsapp')!.features).toContain('tos-risk:unofficial-bridge');
    expect(meta.get('slack')!.authKinds).toContain('bot-token');
  });

  it('WhatsApp is opt-in only (ToS risk); explicit enablement works', () => {
    const registry = new ConnectorRegistry();
    registerMessagingConnectors(registry);
    expect(registry.isEnabled('whatsapp', 'personal')).toBe(false);
    expect(() => registry.create('whatsapp', 'personal', { config: {} })).toThrow(/disabled by configuration/);
    const auth = new BotTokenProvider({ providerId: 'bot:whatsapp', platformId: 'whatsapp', token: 'tok' });
    const connector = registry.create('whatsapp', 'personal', { config: { bridgeBase: 'http://127.0.0.1:8225' }, enabled: true, authProvider: auth });
    expect(connector.metadata.platformId).toBe('whatsapp');
    // re-disabled after the instance override disappears
    expect(registry.isEnabled('whatsapp', 'personal')).toBe(false);
  });

  it('registry-driven instantiation round-trips a telegram message end to end', async () => {
    const fx = registryFixture();
    const auth = new BotTokenProvider({ providerId: 'bot:telegram', platformId: 'telegram', token: '11:AAtelegr4m' });
    const connector = fx.registry.create('telegram', 'personal', {
      config: {
        botToken: '11:AAtelegr4m',
        transports: { http: fx.http, clock: fx.clock },
        safety: fx.safety.ports,
      },
      authProvider: auth,
      onEvent: (event) => fx.events.push(event),
    });
    await fx.registry.connect(fx.registry.instanceKeys('telegram')[0]!);
    const channel = connector as ChannelConnector;
    const result = await channel.sendMessage({ channelId: '501', text: 'registry hello', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null });
    expect(result.messageId).toBe('77');
    expect(fx.events.find((e) => e.type === 'message.sent')).toBeDefined();
    // the send was audited (allow path)
    const sends = await auditFor(fx.safety, 'connector.send');
    expect(sends.at(-1)).toMatchObject({ outcome: 'success' });
    // inbound traffic flows onto the core EventBus through the safety bridge
    let servedInbound = false;
    fx.http.route('POST', '/getUpdates', () => {
      if (servedInbound) return { json: ok([]) };
      servedInbound = true;
      return {
        json: ok([{
          update_id: 101,
          message: {
            message_id: 5,
            date: Math.floor(T0 / 1000),
            chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' },
            from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
            text: 'registry inbound',
          },
        }]),
      };
    });
    await flush(8);
    expect(fx.events.find((e) => e.type === 'message.received')).toMatchObject({ message: { text: 'registry inbound' } });
    expect(fx.safety.busEvents.some((e) => e.topic === CONNECTOR_TOPICS.messageReceived)).toBe(true);
    await fx.registry.disconnectAll();
  });

  it('health aggregation wires one probe per live connector', async () => {
    const fx = registryFixture();
    const auth = new BotTokenProvider({ providerId: 'bot:telegram', platformId: 'telegram', token: '11:AAtelegr4m' });
    fx.registry.create('telegram', 'personal', {
      config: { botToken: '11:AAtelegr4m', transports: { http: fx.http, clock: fx.clock }, safety: fx.safety.ports },
      authProvider: auth,
    });
    const key = fx.registry.instanceKeys('telegram')[0]!;
    await fx.registry.connect(key);
    const health = new HealthRegistry();
    const probes = fx.registry.registerHealthProbes(health);
    expect(probes).toEqual([`connector.${key.replaceAll(':', '.')}`]);
    const report = await health.runAll?.() ?? null;
    void report;
    const aggregated = await fx.registry.healthAll();
    expect(aggregated).toEqual([{ instanceKey: key, status: 'healthy', detail: 'bot 9001' }]);
    await fx.registry.disconnectAll();
  });
});

describe('safety gate: policy-denied sends blocked + audited', () => {
  it('a deny rule blocks the send before any HTTP call and writes an audit line', async () => {
    const fx = registryFixture(DENY_SENDS_POLICY);
    const telegram = new TelegramConnector({
      instanceId: 'telegram:personal:1',
      auth: new BotTokenProvider({ providerId: 'bot:telegram', platformId: 'telegram', token: '11:AAtelegr4m' }),
      config: { botToken: '11:AAtelegr4m', transports: { http: fx.http, clock: fx.clock }, safety: fx.safety.ports },
      emit: (event) => fx.events.push(event),
    });
    await telegram.connect();
    await expect(telegram.sendMessage({ channelId: '501', text: 'blocked by policy', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null })).rejects.toThrow(ConnectorPolicyDeniedError);
    // no platform call happened and no message.sent was published
    expect(fx.http.recorded('POST', '/sendMessage')).toHaveLength(0);
    expect(fx.events.find((e) => e.type === 'message.sent')).toBeUndefined();
    expect(fx.safety.busEvents.some((e) => e.topic === CONNECTOR_TOPICS.messageSent)).toBe(false);
    // the denial is in the hash-chained audit log with the matched rule
    const denied = await auditFor(fx.safety, 'connector.send');
    expect(denied.at(-1)).toMatchObject({ outcome: 'denied' });
    const action = denied.at(-1)!['action'] as { params: Record<string, unknown> };
    expect(action.params).toMatchObject({ action: 'connector.telegram.sendMessage', effect: 'deny', matchedRule: 'deny-sends' });
    await telegram.disconnect();
  });

  it('fail-closed: a connector without a policy gate blocks every outbound action', async () => {
    const fx = registryFixture();
    const safety = safetyHarness({ policy: ALLOW_ALL_POLICY });
    const noGate = { auditSink: safety.audit, bus: safety.bus }; // policyGate deliberately absent
    const telegram = new TelegramConnector({
      instanceId: 'telegram:personal:2',
      auth: new BotTokenProvider({ providerId: 'bot:telegram', platformId: 'telegram', token: '11:AAtelegr4m' }),
      config: { botToken: '11:AAtelegr4m', transports: { http: fx.http, clock: fx.clock }, safety: noGate },
      emit: () => undefined,
    });
    await telegram.connect();
    await expect(telegram.sendMessage({ channelId: '501', text: 'no gate', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null })).rejects.toThrow(/no policy gate configured/);
    expect(fx.http.recorded('POST', '/sendMessage')).toHaveLength(0);
    await telegram.disconnect();
  });

  it('inbound messages run the PII scan and store the redacted text', async () => {
    const fx = registryFixture();
    const piiScan = {
      detect: (text: string) => (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text) ? [{ category: 'email', start: text.indexOf('@') - 4, end: text.length }] : []),
      redact: (text: string) => ({ text: text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/, '[REDACTED EMAIL]'), redacted: /@[\w-]+\.[\w.]+/.test(text) ? 1 : 0 }),
    };
    const safety = safetyHarness({ policy: ALLOW_ALL_POLICY });
    const withPii = { ...safety.ports, piiScan };
    const telegram = new TelegramConnector({
      instanceId: 'telegram:personal:3',
      auth: new BotTokenProvider({ providerId: 'bot:telegram', platformId: 'telegram', token: '11:AAtelegr4m' }),
      config: { botToken: '11:AAtelegr4m', transports: { http: fx.http, clock: fx.clock }, safety: withPii },
      emit: (event) => fx.events.push(event),
    });
    await telegram.connect();
    let servedInbound = false;
    fx.http.route('POST', '/getUpdates', () => {
      if (servedInbound) return { json: ok([]) };
      servedInbound = true;
      return {
        json: ok([{
          update_id: 101,
          message: {
            message_id: 5,
            date: Math.floor(T0 / 1000),
            chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' },
            from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
            text: 'reach me at alice@example.com anytime',
          },
        }]),
      };
    });
    await flush(8);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.text).toBe('reach me at [REDACTED EMAIL] anytime');
    // the receive was audited (on the PII harness wired into the connector)
    const receives = await auditFor(safety, 'connector.receive');
    expect(receives.at(-1)).toMatchObject({ outcome: 'success' });
    await telegram.disconnect();
  });

  it('the audit trail stays token-free (redaction on detail objects)', async () => {
    const fx = registryFixture();
    const telegram = new TelegramConnector({
      instanceId: 'telegram:personal:4',
      auth: new BotTokenProvider({ providerId: 'bot:telegram', platformId: 'telegram', token: '11:AAtelegr4m' }),
      config: { botToken: '11:AAtelegr4m', transports: { http: fx.http, clock: fx.clock }, safety: fx.safety.ports },
      emit: (event) => fx.events.push(event),
    });
    await telegram.connect();
    await telegram.sendMessage({ channelId: '501', text: 'audit me', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null });
    const lines = await auditLines(fx.safety);
    const raw = JSON.stringify(lines);
    expect(raw).not.toContain('11:AAtelegr4m'); // the bot token never lands in the audit log
    await telegram.disconnect();
  });
});

describe('rate-limit queueing across the registry connector', () => {
  it('a 429 queues behind the wait, retries the user message and audits the hit', async () => {
    const fx = registryFixture();
    let calls = 0;
    fx.http.route('POST', '/sendMessage', () => {
      calls++;
      if (calls === 1) return { status: 429, headers: { 'retry-after': '1' }, json: { ok: false, description: 'Too Many Requests: retry after 1' } };
      return { json: ok({ message_id: 78, date: Math.floor(T0 / 1000), chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' }, text: null }) };
    });
    const telegram = new TelegramConnector({
      instanceId: 'telegram:personal:5',
      auth: new BotTokenProvider({ providerId: 'bot:telegram', platformId: 'telegram', token: '11:AAtelegr4m' }),
      config: { botToken: '11:AAtelegr4m', transports: { http: fx.http, clock: fx.clock }, safety: fx.safety.ports },
      emit: (event) => fx.events.push(event),
    });
    await telegram.connect();
    const result = await telegram.sendMessage({ channelId: '501', text: 'queued behind the limit', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null });
    expect(calls).toBe(2); // limited once, retried in place
    expect(result.messageId).toBe('78');
    // the rate-limit hit reached the event stream + the audit log
    expect(fx.events.find((e) => e.type === 'ratelimit.hit')).toMatchObject({ platform: 'telegram' });
    const hits = await auditFor(fx.safety, 'connector.ratelimit.hit');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ outcome: 'denied' });
    // the queue advanced the injected clock by the server-provided wait
    expect(fx.clock.now()).toBeGreaterThanOrEqual(T0 + 1000);
    await telegram.disconnect();
  });
});
