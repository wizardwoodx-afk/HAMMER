/**
 * Discord slash-command interactions (REQUIRED coverage): the INTERACTION_
 * CREATE flow — ACK first (Discord enforces a 3s callback window) then
 * followup through the application webhook. Handler modes reply / defer /
 * defer-followup, the unknown-command help fallback, handler failure
 * surfacing, and the invocation surfacing as an inbound message for the
 * agent. Offline through the scripted gateway socket + fake HTTP client.
 */
import { describe, expect, it } from 'vitest';
import { DiscordConnector } from '../../../src/connectors/personal/discord/connector.js';
import { InteractionDispatcher } from '../../../src/connectors/personal/discord/interactions.js';
import { autoPong, FakePlatformClient, connectorHarness, flush, type ConnectorHarness } from './helpers.js';
import { ScriptedSocket, type ScriptedSocketEvent } from '../../../src/connectors/core/mock-kit/fake-transport.js';

/** Gateway HELLO. */
function hello(): string {
  return JSON.stringify({ op: 10, t: null, s: null, d: { heartbeat_interval: 30_000 } });
}

/** A gateway frame. */
function frame(op: number, d: unknown, t: string | null = null, s: number | null = null): string {
  return JSON.stringify({ op, t, s, d });
}

/** READY payload. */
function ready(): Record<string, unknown> {
  return {
    v: 10,
    user: { id: 'USELF', username: 'rsirals', bot: true },
    session_id: 'sess-1',
    guilds: [{ id: 'G1', permissions: '11328' }],
    application: { id: 'APP1' },
  };
}

/** One INTERACTION_CREATE payload (APPLICATION_COMMAND type 2). */
function interactionData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'INT1',
    application_id: 'APP1',
    type: 2,
    token: 'tok-1',
    channel_id: 'CH1',
    guild_id: 'G1',
    user: { id: 'U1', username: 'alice', global_name: 'Alice', bot: false },
    member: null,
    data: { name: 'summarize', options: [{ name: 'scope', value: 'day' }] },
    ...overrides,
  };
}

interface InteractionFixture extends ConnectorHarness {
  connector: DiscordConnector;
  http: FakePlatformClient;
  sockets: ScriptedSocket[];
}

/** Build a connected DiscordConnector ready for interaction dispatches. */
async function interactionFixture(): Promise<InteractionFixture> {
  const http = new FakePlatformClient();
  http.stub('GET', '/gateway/bot', { url: 'wss://discord.example' });
  http.stub('POST', '/interactions/INT1/tok-1/callback', {});
  http.stub('POST', '/webhooks/APP1/tok-1', {});
  const base = connectorHarness('discord', { botToken: 'Bot tok-1' }, { http });
  const sockets: ScriptedSocket[] = [];
  const script: readonly ScriptedSocketEvent[] = [
    { kind: 'open' },
    { kind: 'message', data: hello() },
    { kind: 'message', data: frame(0, ready(), 'READY', 1) },
  ];
  const dial = async (): Promise<ScriptedSocket> => {
    const socket = new ScriptedSocket(script, () => base.clock.now());
    autoPong(socket);
    sockets.push(socket);
    autoPong(socket);
    setTimeout(() => void socket.play(() => Promise.resolve()), 0);
    return socket;
  };
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock, dial } } };
  const connector = new DiscordConnector(ctx);
  const connecting = connector.connect();
  await flush(3);
  await connecting;
  await flush(2);
  return { ...base, ctx, connector, http, sockets };
}

describe('InteractionDispatcher (direct)', () => {
  it('parseInvocation flattens options and resolves the invoking user', () => {
    const http = new FakePlatformClient();
    const dispatcher = new InteractionDispatcher(http);
    const invocation = dispatcher.parseInvocation(interactionData() as never, 1_700_000_000_000);
    expect(invocation).toMatchObject({ name: 'summarize', channelId: 'CH1', guildId: 'G1', userId: 'U1', username: 'alice' });
    expect(invocation?.options.get('scope')).toBe('day');
    // non-command interactions (type !== 2) do not parse
    expect(dispatcher.parseInvocation(interactionData({ type: 3 }) as never, 0)).toBeNull();
    expect(dispatcher.register('ping', () => ({ mode: 'reply', text: 'pong' }))).toBeUndefined();
    expect(dispatcher.commands()).toEqual(['ping']);
    expect(dispatcher.unregister('ping')).toBe(true);
  });

  it('unknown commands are ACKed deferred + followed up with help text', async () => {
    const http = new FakePlatformClient();
    http.stub('POST', '/interactions/INT1/tok-1/callback', {});
    http.stub('POST', '/webhooks/APP1/tok-1', {});
    const dispatcher = new InteractionDispatcher(http);
    await dispatcher.handle(interactionData() as never, 1_700_000_000_000);
    const callback = http.bodies('POST', '/interactions/INT1/tok-1/callback')[0] as Record<string, unknown>;
    expect(callback['type']).toBe(5); // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE
    const followup = http.bodies('POST', '/webhooks/APP1/tok-1')[0] as Record<string, unknown>;
    expect(String(followup['content'])).toContain('Unknown command');
    expect(followup['flags']).toBe(64); // ephemeral
  });
});

describe('INTERACTION_CREATE through the connector: ACK → followup', () => {
  it('reply-mode handlers ACK with CHANNEL_MESSAGE_WITH_SOURCE + content', async () => {
    const fx = await interactionFixture();
    fx.connector.onSlashCommand('summarize', (inv) => ({ mode: 'reply', text: `summary of ${inv.options.get('scope')}` }));
    fx.sockets[0]!.pushMessage(frame(0, interactionData(), 'INTERACTION_CREATE', 2));
    await flush(5);
    const callback = fx.http.bodies('POST', '/interactions/INT1/tok-1/callback')[0] as Record<string, unknown>;
    expect(callback['type']).toBe(4); // CHANNEL_MESSAGE_WITH_SOURCE
    expect(callback['data']).toMatchObject({ content: 'summary of day', flags: 0 });
    // the invocation also surfaced to the agent as an inbound message
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('interaction not surfaced');
    expect(received.message.text).toBe('/summarize scope:day');
    expect(received.message.author.platformUserId).toBe('U1');
    await fx.connector.disconnect();
  });

  it('defer-followup handlers ACK deferred then POST the webhook followup', async () => {
    const fx = await interactionFixture();
    fx.connector.onSlashCommand('summarize', () => ({ mode: 'defer-followup', text: 'working on it…', ephemeral: true }));
    fx.sockets[0]!.pushMessage(frame(0, interactionData(), 'INTERACTION_CREATE', 2));
    await flush(5);
    const callback = fx.http.bodies('POST', '/interactions/INT1/tok-1/callback')[0] as Record<string, unknown>;
    expect(callback['type']).toBe(5);
    expect(callback['data']).toBeNull();
    const followup = fx.http.bodies('POST', '/webhooks/APP1/tok-1')[0] as Record<string, unknown>;
    expect(followup).toMatchObject({ content: 'working on it…', flags: 64 });
    await fx.connector.disconnect();
  });

  it('a throwing handler is ACKed deferred + the error text follows up', async () => {
    const fx = await interactionFixture();
    fx.connector.onSlashCommand('summarize', () => {
      throw new Error('index blew up');
    });
    fx.sockets[0]!.pushMessage(frame(0, interactionData(), 'INTERACTION_CREATE', 2));
    await flush(5);
    const callback = fx.http.bodies('POST', '/interactions/INT1/tok-1/callback')[0] as Record<string, unknown>;
    expect(callback['type']).toBe(5);
    const followup = fx.http.bodies('POST', '/webhooks/APP1/tok-1')[0] as Record<string, unknown>;
    expect(String(followup['content'])).toContain('command failed: index blew up');
    await fx.connector.disconnect();
  });

  it('defer-mode handlers only ACK and never follow up', async () => {
    const fx = await interactionFixture();
    fx.connector.onSlashCommand('summarize', () => ({ mode: 'defer' }));
    fx.sockets[0]!.pushMessage(frame(0, interactionData(), 'INTERACTION_CREATE', 2));
    await flush(5);
    expect(fx.http.bodies('POST', '/interactions/INT1/tok-1/callback')).toHaveLength(1);
    expect(fx.http.bodies('POST', '/webhooks/APP1/tok-1')).toHaveLength(0);
    await fx.connector.disconnect();
  });

  it('async handlers are awaited before the callback window closes', async () => {
    const fx = await interactionFixture();
    fx.connector.onSlashCommand('summarize', async (inv) => {
      await flush(1);
      return { mode: 'reply', text: `async done ${inv.name}` };
    });
    fx.sockets[0]!.pushMessage(frame(0, interactionData(), 'INTERACTION_CREATE', 2));
    await flush(6);
    const callback = fx.http.bodies('POST', '/interactions/INT1/tok-1/callback')[0] as Record<string, unknown>;
    expect(callback['data']).toMatchObject({ content: 'async done summarize' });
    await fx.connector.disconnect();
  });
});
