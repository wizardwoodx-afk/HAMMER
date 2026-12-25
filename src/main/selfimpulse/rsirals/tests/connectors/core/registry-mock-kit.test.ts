/** Registry + mock-kit + transports: instantiate by id + mode, capability
 * discovery, config-driven enablement, lifecycle + health aggregation into
 * the REAL core HealthRegistry, the in-memory mock channel/data connectors,
 * and the deterministic scripted transports (websocket reconnect, long-poll
 * cursors, webhook HMAC). */
import { describe, expect, it } from 'vitest';
import { ConnectorRegistry } from '../../../src/connectors/core/registry/registry.js';
import { MockChannelConnector, MockDataConnector, mockCapabilities } from '../../../src/connectors/core/mock-kit/mock-connector.js';
import { ScriptedSocket, ScriptedPoller, signDelivery, tamperDelivery } from '../../../src/connectors/core/mock-kit/fake-transport.js';
import { BotTokenProvider } from '../../../src/connectors/core/auth/bot-token.js';
import { HealthRegistry } from '../../../src/core/health/index.js';
import { ConnectorError, ConnectorNotFoundError, ConnectorStateError, ConnectorTransportError } from '../../../src/connectors/core/errors/index.js';
import { ReconnectingWebSocketTransport, WebhookTransport, LongPollTransport, type TransportClock } from '../../../src/connectors/core/connection/transports.js';
import type { ConnectorEvent } from '../../../src/connectors/core/schemas/events.js';

/** Fake clock that yields one macrotask per sleep (loop-safe, instant time). */
function fakeClock(start = 0): TransportClock & { t: number } {
  return {
    t: start,
    now() {
      return this.t;
    },
    async sleep(ms: number) {
      this.t += ms;
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  } as TransportClock & { t: number };
}

function authProvider(providerId = 'auth:mock'): BotTokenProvider {
  return new BotTokenProvider({ providerId, platformId: 'mock', token: 'xoxb-mock-token', scopes: ['chat:write'] });
}

function registryWithMock(): ConnectorRegistry {
  const registry = new ConnectorRegistry();
  registry.register({
    id: 'mock',
    modes: ['personal', 'enterprise'],
    // factories derive the suite mode from the instance key (registry convention)
    factory: (ctx) => new MockChannelConnector(ctx, { mode: ctx.instanceId.includes(':enterprise:') ? 'enterprise' : 'personal' }),
    capabilities: mockCapabilities(),
    authFactory: (ctx) => new BotTokenProvider({ providerId: `auth:${ctx.platformId}`, platformId: ctx.platformId, token: 'xoxb-factory' }),
    enabledByDefault: true,
  });
  return registry;
}

describe('ConnectorRegistry', () => {
  it('registers, instantiates by id + mode and wires auth + event sink', () => {
    const registry = registryWithMock();
    const events: ConnectorEvent[] = [];
    const connector = registry.create('mock', 'personal', { config: {}, onEvent: (e) => events.push(e) });
    expect(connector).toBeInstanceOf(MockChannelConnector);
    expect(connector.id).toBe('mock:personal:1');
    expect(connector.mode).toBe('personal');
    expect(connector.metadata.platformId).toBe('mock');
    // a second instance for the OTHER mode gets a distinct key + provider
    const enterprise = registry.create('mock', 'enterprise', { config: {} });
    expect(enterprise.id).toBe('mock:enterprise:2');
    expect(enterprise.mode).toBe('enterprise');
    expect(registry.has('mock')).toBe(true);
    expect(registry.ids()).toEqual(['mock']);
    expect(registry.instanceKeys()).toEqual(['mock:personal:1', 'mock:enterprise:2']);
    expect(registry.instanceKeys('mock')).toHaveLength(2);
    expect(registry.get('mock:personal:1')).toBe(connector);
    expect(registry.get('nope:personal:1')).toBeNull();
  });

  it('static bundle validation rejects empty access tokens', () => {
    expect(() => ConnectorRegistry.validateTokenBundle({ accessToken: '', tokenType: 'Bearer', refreshToken: null, expiresAt: null, scopes: [], obtainedAt: 0, accountId: null })).toThrow();
  });

  it('capability discovery: capabilities() + supports()', () => {
    const registry = registryWithMock();
    expect(registry.capabilities('mock', 'personal')).toMatchObject({ sendMessages: true, threads: true, maxMessageLength: 2000 });
    expect(registry.supports('mock', 'personal', 'reactions')).toBe(true);
    expect(registry.supports('mock', 'personal', 'dataRecords')).toBe(false);
    expect(() => registry.capabilities('unknown', 'personal')).toThrow(ConnectorNotFoundError);
  });

  it('unknown platforms and unsupported modes throw typed errors', () => {
    const registry = registryWithMock();
    expect(() => registry.create('icq', 'personal', { config: {} })).toThrow(ConnectorNotFoundError);
    // a mode the registration does not declare is rejected up front
    const single = new ConnectorRegistry();
    single.register({
      id: 'mock',
      modes: ['personal'],
      factory: (ctx) => new MockChannelConnector(ctx),
      capabilities: mockCapabilities(),
      enabledByDefault: true,
    });
    expect(single.isEnabled('mock', 'enterprise')).toBe(false);
    expect(() => single.capabilities('mock', 'enterprise')).toThrow(ConnectorError);
    expect(() => single.create('mock', 'enterprise', { config: {} })).toThrow(/does not support mode 'enterprise'/);
    // registering without modes is invalid
    expect(() => single.register({ id: 'empty', modes: [], factory: (ctx) => new MockChannelConnector(ctx), capabilities: mockCapabilities(), enabledByDefault: true })).toThrow();
  });

  it('config-driven enablement: disabled connectors refuse to instantiate', () => {
    const registry = registryWithMock();
    expect(registry.isEnabled('mock', 'personal')).toBe(true);
    // instance-level override
    expect(registry.isEnabled('mock', 'personal', { config: {}, enabled: false })).toBe(false);
    expect(() => registry.create('mock', 'personal', { config: {}, enabled: false })).toThrow(ConnectorError);
    expect(() => registry.create('mock', 'personal', { config: {}, enabled: false })).toThrow(/disabled by configuration/);
    // registry-level kill switch
    const off = new ConnectorRegistry({ enabled: false });
    off.register({ id: 'mock', modes: ['personal'], factory: (ctx) => new MockChannelConnector(ctx), capabilities: mockCapabilities(), enabledByDefault: true });
    expect(off.isEnabled('mock', 'personal')).toBe(false);
    expect(() => off.create('mock', 'personal', { config: {} })).toThrow(/disabled/);
  });

  it('auth is required: missing auth provider is a typed state error', () => {
    const registry = new ConnectorRegistry();
    registry.register({ id: 'bare', modes: ['personal'], factory: (ctx) => new MockChannelConnector(ctx), capabilities: mockCapabilities(), enabledByDefault: true });
    expect(() => registry.create('bare', 'personal', { config: {} })).toThrow(ConnectorError);
    expect(() => registry.create('bare', 'personal', { config: {} })).toThrow(/requires an auth provider/);
    // explicit provider takes precedence over the factory
    const withProvider = registry.create('bare', 'personal', { config: {}, authProvider: authProvider('auth:explicit') });
    expect(withProvider).toBeInstanceOf(MockChannelConnector);
  });

  it('lifecycle: connectAll / disconnectAll / destroy with failure collection', async () => {
    const registry = registryWithMock();
    registry.create('mock', 'personal', { config: {} });
    registry.create('mock', 'enterprise', { config: {} });
    const failures = await registry.connectAll();
    expect(failures).toEqual([]);
    const health = await registry.healthAll();
    expect(health).toHaveLength(2);
    expect(health.every((h) => h.status === 'healthy')).toBe(true);
    await registry.disconnectAll('test-done');
    const after = await registry.healthAll();
    expect(after.every((h) => h.status === 'unhealthy')).toBe(true);
    expect(await registry.destroy('mock:personal:1', 'cleanup')).toBe(true);
    expect(await registry.destroy('mock:personal:1')).toBe(false);
    expect(registry.instanceKeys()).toEqual(['mock:enterprise:2']);
    // connect on an unknown key is a not-found error
    await expect(registry.connect('nope:personal:9')).rejects.toThrow(ConnectorNotFoundError);
  });

  it('health aggregation into the REAL core HealthRegistry', async () => {
    const registry = registryWithMock();
    registry.create('mock', 'personal', { config: {} });
    registry.create('mock', 'enterprise', { config: {} });
    const health = new HealthRegistry();
    const names = registry.registerHealthProbes(health);
    expect(names).toEqual(['connector.mock.personal.1', 'connector.mock.enterprise.2']);
    expect(health.names()).toEqual(names);
    await registry.connectAll();
    const reportUp = await health.runAll();
    expect(reportUp.status).toBe('healthy');
    expect(reportUp.checks).toHaveLength(2);
    await registry.disconnectAll();
    const reportDown = await health.runAll();
    // connectors are tagged 'connector' (not critical): unhealthy ⇒ degraded
    expect(reportDown.status).toBe('degraded');
  });
});

describe('MockChannelConnector (offline platform double)', () => {
  function mock(events: ConnectorEvent[] = []): MockChannelConnector {
    const registry = registryWithMock();
    return registry.create('mock', 'personal', { config: {}, onEvent: (e) => events.push(e) }) as MockChannelConnector;
  }

  it('sends (with chunking at the platform limit), edits, deletes and emits events', async () => {
    const events: ConnectorEvent[] = [];
    const conn = mock(events);
    await conn.connect();
    const result = await conn.sendMessage({ channelId: 'C1', text: 'a'.repeat(4_500), threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null });
    expect(result.chunked).toBe(true);
    expect(result.chunkCount).toBe(3); // 2000-char limit, 5 reserved ⇒ ~1995 per chunk
    expect(result.message.text).toHaveLength(510); // the final short remainder
    const sent = events.filter((e) => e.type === 'message.sent');
    expect(sent).toHaveLength(3);
    for (const e of sent) {
      if (e.type === 'message.sent') expect(e.message.text.length).toBeLessThanOrEqual(2_000);
    }

    const edited = await conn.editMessage({ channelId: 'C1', messageId: result.messageId }, 'shorter now');
    expect(edited.text).toBe('shorter now');
    expect(edited.editedAt).not.toBeNull();
    await conn.deleteMessage({ channelId: 'C1', messageId: result.messageId });
    const stored = conn.messages.get(result.messageId)!;
    expect(stored.deletedAt).not.toBeNull();
    // editing a tombstoned message is a typed state error
    await expect(conn.editMessage({ channelId: 'C1', messageId: result.messageId }, 'zombie')).rejects.toThrow(ConnectorStateError);
  });

  it('requireState guards: operations before connect throw', async () => {
    const conn = mock();
    await expect(
      conn.sendMessage({ channelId: 'C1', text: 'x', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }),
    ).rejects.toThrow(ConnectorStateError);
    await conn.connect();
    await conn.disconnect('done');
    await expect(conn.listChannels()).rejects.toThrow(ConnectorStateError);
  });

  it('receive(): inbound delivery reaches subscribers and unsubscribe works', async () => {
    const events: ConnectorEvent[] = [];
    const conn = mock(events);
    await conn.connect();
    const seen: string[] = [];
    const sub = conn.receive((event) => {
      if (event.type === 'message.received') seen.push(event.message.text);
    });
    conn.deliverInbound({ id: 'in-1', channelId: 'C1', text: 'hello agent' });
    expect(seen).toEqual(['hello agent']);
    expect(events.some((e) => e.type === 'message.received')).toBe(true);
    expect(conn.subscriberCount()).toBe(1);
    sub.unsubscribe();
    expect(conn.subscriberCount()).toBe(0);
    conn.deliverInbound({ id: 'in-2', channelId: 'C1', text: 'missed' });
    expect(seen).toEqual(['hello agent']);
  });

  it('typing, reactions, presence, mentions, history pagination and delivery status', async () => {
    const conn = mock();
    await conn.connect();
    await conn.setTyping('C1', null, 5_000);
    expect(conn.typingIndicators).toHaveLength(1);
    const sent = await conn.sendMessage({ channelId: 'C1', text: 'react to me', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null });
    await conn.addReaction({ channelId: 'C1', messageId: sent.messageId, emoji: '🎉' });
    expect(conn.messages.get(sent.messageId)!.reactions).toEqual([{ emoji: '🎉', count: 1, userIds: ['self'] }]);
    await conn.removeReaction({ channelId: 'C1', messageId: sent.messageId, emoji: '🎉' });
    expect(conn.messages.get(sent.messageId)!.reactions).toEqual([]);
    // mention lookup both directions
    expect((await conn.resolveMention({ username: 'alice' }))!.platformUserId).toBe('U1');
    expect((await conn.resolveMention({ platformUserId: 'U2' }))!.username).toBe('bob');
    expect(await conn.resolveMention({ username: 'nobody' })).toBeNull();
    // presence defaults to online
    expect(await conn.presence(['U1', 'U9'])).toEqual([
      { platformUserId: 'U1', status: 'online' },
      { platformUserId: 'U9', status: 'online' },
    ]);
    // channel enumeration
    expect((await conn.listChannels()).map((c) => c.name)).toEqual(['general', 'random']);
    // history pagination
    for (let i = 0; i < 5; i++) {
      await conn.sendMessage({ channelId: 'C1', text: `msg-${i}`, threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null });
    }
    const page1 = await conn.fetchHistory('C1', { limit: 3 });
    expect(page1.messages).toHaveLength(3);
    expect(page1.hasMore).toBe(true);
    expect(page1.cursor).toBe('3');
    const page2 = await conn.fetchHistory('C1', { cursor: page1.cursor, limit: 3 });
    expect(page2.messages).toHaveLength(3);
    expect(page2.hasMore).toBe(false);
    // delivery status updates
    conn.updateDeliveryStatus('C1', sent.messageId, 'read');
    expect(conn.messages.get(sent.messageId)!.delivery.status).toBe('read');
  });
});

describe('MockDataConnector (records double)', () => {
  function dataMock(events: ConnectorEvent[] = []): MockDataConnector {
    const registry = new ConnectorRegistry();
    registry.register({
      id: 'mockdata',
      modes: ['personal'],
      factory: (ctx) => new MockDataConnector(ctx),
      capabilities: { ...mockCapabilities(), dataRecords: true },
      enabledByDefault: true,
    });
    return registry.create('mockdata', 'personal', { config: {}, authProvider: authProvider('auth:mockdata'), onEvent: (e) => events.push(e) }) as MockDataConnector;
  }

  it('CRUD + watchers fire with change kinds', async () => {
    const events: ConnectorEvent[] = [];
    const conn = dataMock(events);
    await conn.connect();
    const changes: string[] = [];
    conn.watchRecords((c) => {
      changes.push(c.change);
    });
    const task = await conn.createRecord({ kind: 'task', title: 'ship connectors', description: '', status: 'open', priority: 'high', assignees: [], labels: [], parentId: null, timing: null, fields: {} });
    expect(task.kind).toBe('task');
    const updated = await conn.updateRecord('task', task.id, { status: 'done' });
    expect(updated.status).toBe('done');
    expect(updated.version).toBe(2);
    const found = await conn.getRecord('task', task.id);
    expect(found!.title).toBe('ship connectors');
    await conn.deleteRecord('task', task.id);
    expect((await conn.getRecord('task', task.id))!.deletedAt).not.toBeNull();
    expect(changes).toEqual(['created', 'updated', 'deleted']);
    expect(events.filter((e) => e.type === 'record.changed')).toHaveLength(3);
    expect(conn.recordPreview(task.id)).toContain('[task] ship connectors');
    expect(conn.recordPreview('missing')).toBe('(missing)');
  });

  it('listRecords filters by kind, search and cursor-paginates', async () => {
    const conn = dataMock();
    await conn.connect();
    await conn.createRecord({ kind: 'task', title: 'alpha', description: '', status: null, priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: {} });
    await conn.createRecord({ kind: 'ticket', title: 'beta', description: '', status: null, priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: {} });
    const onlyTickets = await conn.listRecords({ kinds: ['ticket'], updatedSince: null, search: null, limit: 10, cursor: null });
    expect(onlyTickets.records).toHaveLength(1);
    expect(onlyTickets.records[0]!.title).toBe('beta');
    const search = await conn.listRecords({ kinds: [], updatedSince: null, search: 'alp', limit: 10, cursor: null });
    expect(search.records.map((r) => r.title)).toEqual(['alpha']);
    // unknown record updates are typed errors
    await expect(conn.updateRecord('task', 'ghost', { status: 'done' })).rejects.toThrow(ConnectorStateError);
  });
});

describe('scripted websocket transport (reconnect with backoff)', () => {
  it('dials, dispatches frames, reconnects after close, and stops cleanly', async () => {
    const clock = fakeClock();
    const frames: string[] = [];
    const lifecycle: string[] = [];
    const sockets: ScriptedSocket[] = [];
    let dials = 0;
    const transport = new ReconnectingWebSocketTransport({
      platform: 'slack',
      url: 'wss://slack/fake',
      dial: () => {
        dials++;
        const script = dials === 1
          ? [{ kind: 'open' } as const, { kind: 'message', data: 'hello-1' } as const, { kind: 'close', code: 1006, reason: 'network drop' } as const]
          : [{ kind: 'open' } as const, { kind: 'message', data: 'hello-2' } as const];
        const socket = new ScriptedSocket(script, () => clock.t);
        sockets.push(socket);
        return Promise.resolve(socket);
      },
      clock,
      onFrame: (frame) => frames.push(frame.data),
      onLifecycle: (e) => lifecycle.push(e.kind),
      backoffPolicy: { baseMs: 10, maxMs: 20, jitter: 'none' },
    });
    const running = transport.start();
    // let start() dial + register handlers, then play the first script
    for (let i = 0; i < 3; i++) await new Promise<void>((r) => setImmediate(r));
    await sockets[0]!.play(() => Promise.resolve());
    for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
    expect(dials).toBe(2); // close triggered a reconnect dial after backoff
    await sockets[1]!.play(() => Promise.resolve());
    for (let i = 0; i < 3; i++) await new Promise<void>((r) => setImmediate(r));
    expect(frames).toEqual(['hello-1', 'hello-2']);
    expect(lifecycle).toContain('close');
    // send requires a connected socket
    transport.send('{"op":"ping"}');
    expect(sockets[1]!.sends.map((s) => s.data)).toEqual(['{"op":"ping"}']);
    transport.stop('test-end');
    await running;
    expect(transport.state().state).toBe('disconnected');
  });

  it('send before connect is a typed transport error', () => {
    const clock = fakeClock();
    const transport = new ReconnectingWebSocketTransport({
      platform: 'slack',
      url: 'wss://x',
      dial: () => Promise.resolve(new ScriptedSocket([{ kind: 'open' }], () => clock.t)),
      clock,
      onFrame: () => undefined,
    });
    expect(() => transport.send('x')).toThrow(ConnectorTransportError);
    transport.stop();
  });
});

describe('scripted long-poll transport (cursor resume)', () => {
  it('drains batches, advances the cursor and resumes from it after restart', async () => {
    const clock = fakeClock();
    const frames: string[] = [];
    const poller = new ScriptedPoller(
      [
        { events: ['e1', 'e2'], cursor: 'cursor-2' },
        { events: [], cursor: 'cursor-2' },
        { events: ['e3'], cursor: 'cursor-3' },
      ],
      () => clock.t,
    );
    const transport = new LongPollTransport({
      platform: 'telegram',
      poll: poller.poll,
      clock,
      onFrame: (f) => frames.push(f.data),
      initialCursor: 'cursor-1',
      idleDelayMs: 1,
    });
    const running = transport.start();
    for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
    transport.stop();
    await running;
    // the first poll acknowledged with the INITIAL cursor (resume), frames in order
    expect(poller.pollRequests[0]!.cursor).toBe('cursor-1');
    expect(frames).toEqual(['e1', 'e2', 'e3']);
    expect(transport.resumeCursor).toBe('cursor-3');
    // a restarted transport resumes from the acknowledged cursor
    const restarted = new LongPollTransport({ platform: 'telegram', poll: poller.poll, clock, onFrame: () => undefined, initialCursor: transport.resumeCursor });
    expect(restarted.resumeCursor).toBe('cursor-3');
  });

  it('poll errors are surfaced through error() and the loop keeps going', async () => {
    const clock = fakeClock();
    const poller = new ScriptedPoller([{ events: [], cursor: 'c', error: 'gateway 502' }, { events: ['ok'], cursor: 'c2' }], () => clock.t);
    const transport = new LongPollTransport({ platform: 'slack', poll: poller.poll, clock, onFrame: () => undefined, idleDelayMs: 1 });
    const running = transport.start();
    for (let i = 0; i < 12; i++) await new Promise<void>((r) => setImmediate(r));
    transport.stop();
    await running;
    expect(transport.error()).toBe('gateway 502'); // last recorded poll failure
    expect(transport.resumeCursor).toBe('c2');
  });
});

describe('webhook transport (HMAC-verified push)', () => {
  function receiver(): { transport: WebhookTransport; frames: string[]; rejections: string[] } {
    const clock = fakeClock(1_700_000_000_000);
    const frames: string[] = [];
    const rejections: string[] = [];
    const transport = new WebhookTransport({
      platform: 'discord',
      secret: 'whsec-1',
      clock,
      onFrame: (f) => frames.push(f.data),
      onRejected: (_d, reason) => rejections.push(reason),
    });
    return { transport, frames, rejections };
  }

  it('accepts properly signed deliveries and rejects tampering + replays', () => {
    const { transport, frames, rejections } = receiver();
    const good = signDelivery('whsec-1', '{"e":1}', 1_700_000_000_000);
    expect(transport.receive(good)).toBe(true);
    expect(frames).toEqual(['{"e":1}']);
    // body tampering breaks the HMAC
    expect(transport.receive(tamperDelivery(good))).toBe(false);
    expect(rejections[0]).toBe('signature mismatch');
    // stale timestamp within the anti-replay window is refused
    const stale = signDelivery('whsec-1', '{"e":2}', 1_700_000_000_000 - 10 * 60 * 1000 - 1);
    expect(transport.receive(stale)).toBe(false);
    expect(rejections[1]).toContain('timestamp too old');
    // missing signature rejected up front
    expect(transport.receive({ body: 'x', signature: '' })).toBe(false);
    expect(rejections[2]).toBe('missing signature');
    expect(transport.stats()).toMatchObject({ received: 1, rejected: 3 });
  });
});
