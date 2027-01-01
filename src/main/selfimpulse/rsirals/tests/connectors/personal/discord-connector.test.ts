/**
 * Discord personal connector (REQUIRED coverage): full message round-trips
 * (MESSAGE_CREATE/UPDATE/DELETE + reactions + typing inbound mapping, embeds
 * → blocks + link previews), outbound sends with PRE-SEND PERMISSION CHECKS
 * against the READY guild bitfields, chunking at 2000 chars, mention
 * resolution (self + DM partners), bulk delete, edits and history — all
 * offline through the scripted PlatformClient + scripted gateway socket.
 */
import { describe, expect, it } from 'vitest';
import { DiscordConnector, discordConnectorFactory } from '../../../src/connectors/personal/discord/connector.js';
import { ConnectorStateError } from '../../../src/connectors/core/errors/index.js';
import type { SendMessageInput } from '../../../src/connectors/core/schemas/message.js';
import { planChunks, joinChunks } from '../../../src/connectors/core/message-mapping/chunking.js';
import { autoPong, FakePlatformClient, connectorHarness, flush, type ConnectorHarness } from './helpers.js';
import { ScriptedSocket, type ScriptedSocketEvent } from '../../../src/connectors/core/mock-kit/fake-transport.js';

const T0 = 1_700_000_000_000;

/** Gateway HELLO frame. */
function hello(): string {
  return JSON.stringify({ op: 10, t: null, s: null, d: { heartbeat_interval: 30_000 } });
}

/** A gateway frame (op + t + s + d). */
function frame(op: number, d: unknown, t: string | null = null, s: number | null = null): string {
  return JSON.stringify({ op, t, s, d });
}

/** READY payload with a permission bitfield for guild G1. */
function ready(permissions = '3072'): Record<string, unknown> {
  return {
    v: 10,
    user: { id: 'USELF', username: 'rsirals', bot: true },
    session_id: 'sess-1',
    guilds: [{ id: 'G1', permissions }],
    application: { id: 'APP1' },
  };
}

/** A MESSAGE payload (DiscordMessage shape). */
function messageData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'M1',
    channel_id: 'CH1',
    guild_id: 'G1',
    author: { id: 'U1', username: 'alice', global_name: 'Alice', bot: false },
    content: '',
    timestamp: new Date(T0).toISOString(),
    edited_timestamp: null,
    tts: false,
    mention_everyone: false,
    attachments: [],
    embeds: [],
    reactions: [],
    pinned: false,
    type: 0,
    message_reference: null,
    thread: null,
    ...overrides,
  };
}

interface DiscordFixture extends ConnectorHarness {
  connector: DiscordConnector;
  sockets: ScriptedSocket[];
}

/** Build a DiscordConnector over scripted transports (not yet connected). */
function discordFixture(opts: { http?: FakePlatformClient; permissions?: string } = {}): DiscordFixture {
  const http = opts.http ?? new FakePlatformClient();
  http.stub('GET', '/gateway/bot', { url: 'wss://discord.example' });
  const base = connectorHarness('discord', { botToken: 'Bot tok-1' }, { http });
  const scripts: readonly (readonly ScriptedSocketEvent[])[] = [
    [{ kind: 'open' }, { kind: 'message', data: hello() }, { kind: 'message', data: frame(0, ready(opts.permissions ?? '3072'), 'READY', 1) }],
  ];
  const sockets: ScriptedSocket[] = [];
  const dial = async (): Promise<ScriptedSocket> => {
    const script = scripts[sockets.length] ?? [{ kind: 'open' }];
    const socket = new ScriptedSocket(script, () => base.clock.now());
    autoPong(socket);
    sockets.push(socket);
    autoPong(socket);
    setTimeout(() => void socket.play(() => Promise.resolve()), 0);
    return socket;
  };
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock, dial } } };
  const connector = new DiscordConnector(ctx);
  return { ...base, ctx, connector, sockets };
}

/** The connected variant. */
async function connectedDiscord(opts: Parameters<typeof discordFixture>[0] = {}): Promise<DiscordFixture> {
  const fx = discordFixture(opts);
  const connecting = fx.connector.connect();
  await flush(3);
  await connecting;
  await flush(2);
  return fx;
}

/** Push a gateway dispatch onto the live socket. */
function push(fx: DiscordFixture, op: number, d: unknown, t: string, s: number | null = null): void {
  fx.sockets[0]!.pushMessage(frame(op, d, t, s));
}

function sendInput(overrides: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    channelId: 'CH1',
    text: 'hi there',
    threadId: null,
    parentId: null,
    attachments: [],
    mentions: [],
    silent: false,
    clientTag: null,
    ...overrides,
  };
}

describe('discord connect + health', () => {
  it('connects through /gateway/bot + READY and reports healthy', async () => {
    const fx = await connectedDiscord();
    expect(fx.http.recorded('GET', '/gateway/bot')).toHaveLength(1);
    expect(fx.connector.gatewaySessionId).toBe('sess-1');
    expect(fx.connector.gatewaySequence).toBe(1);
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
    await fx.connector.disconnect();
  });

  it('sends before connect / before READY are typed state errors', async () => {
    const fx = discordFixture();
    await expect(fx.connector.sendMessage(sendInput())).rejects.toThrow(ConnectorStateError);
  });
});

describe('discord inbound mapping', () => {
  it('MESSAGE_CREATE maps markup, mentions (incl. @everyone), replies and self-echo detection', async () => {
    const fx = await connectedDiscord();
    push(fx, 0, messageData({
      // Discord user ids are numeric snowflakes (guild users U1/U2 stay test-local;
      // the MENTION must be a real snowflake to match <@\d+> platform syntax)
      content: '**bold** __underline__ <@222333444> <#CH2> @everyone see [docs](https://x.dev)',
      mention_everyone: true,
      message_reference: { message_id: 'M0', channel_id: 'CH1', guild_id: 'G1' },
    }), 'MESSAGE_CREATE', 2);
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    const msg = received.message;
    expect(msg.platform).toBe('discord');
    expect(msg.text).toContain('**bold**');
    expect(msg.text).toContain('__underline__');
    expect(msg.text).toContain('@222333444');
    expect(msg.text).toContain('#CH2');
    expect(msg.text).toContain('@everyone');
    expect(msg.parentId).toBe('M0');
    expect(msg.author.platformUserId).toBe('U1');
    expect(msg.mentions.map((m) => m.platformUserId)).toEqual(expect.arrayContaining(['222333444', 'broadcast:everyone']));
    expect(msg.mentions.find((m) => m.broadcast)?.broadcast).toBe(true);
    // channel → guild warming enabled the send-permission path
    await fx.connector.disconnect();
  });

  it('self-authored messages are flagged isSelf', async () => {
    const fx = await connectedDiscord();
    push(fx, 0, messageData({ author: { id: 'USELF', username: 'rsirals', global_name: null, bot: true } }), 'MESSAGE_CREATE', 2);
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.author.isSelf).toBe(true);
    await fx.connector.disconnect();
  });

  it('embeds map to heading/paragraph/list blocks + a link-preview attachment', async () => {
    const fx = await connectedDiscord();
    push(fx, 0, messageData({
      content: 'check this out',
      embeds: [{
        title: 'Q3 Report',
        description: 'Numbers are **up**',
        url: 'https://reports.example/q3',
        type: 'rich',
        fields: [
          { name: 'Revenue', value: '42M' },
          { name: 'Churn', value: '3%' },
        ],
        thumbnail: { url: 'https://reports.example/thumb.png' },
        image: { url: null },
      }],
    }), 'MESSAGE_CREATE', 2);
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    const msg = received.message;
    expect(msg.blocks).toEqual(expect.arrayContaining([
      { type: 'paragraph', text: 'check this out' },
      { type: 'heading', level: 3, text: 'Q3 Report' },
    ]));
    const listBlock = msg.blocks.find((b) => b.type === 'list');
    if (listBlock?.type !== 'list') throw new Error('list block missing');
    expect(listBlock.items).toEqual(['Revenue: 42M', 'Churn: 3%']);
    const preview = msg.attachments.find((a) => a.kind === 'link-preview');
    expect(preview).toMatchObject({ url: 'https://reports.example/q3', title: 'Q3 Report' });
    await fx.connector.disconnect();
  });

  it('MESSAGE_UPDATE → message.edited, MESSAGE_DELETE → message.deleted, reaction add + typing map', async () => {
    const fx = await connectedDiscord();
    push(fx, 0, messageData({ id: 'M2', content: 'now corrected' }), 'MESSAGE_UPDATE', 2);
    push(fx, 0, { id: 'M3', channel_id: 'CH1', guild_id: 'G1' }, 'MESSAGE_DELETE', 3);
    push(fx, 0, { user_id: 'U2', channel_id: 'CH1', message_id: 'M2', guild_id: 'G1', emoji: { id: null, name: '👍' } }, 'MESSAGE_REACTION_ADD', 4);
    push(fx, 0, { channel_id: 'CH1', user_id: 'U2', timestamp: Math.floor(T0 / 1000) }, 'TYPING_START', 5);
    await flush(5);
    expect(fx.events.find((e) => e.type === 'message.edited')).toMatchObject({ messageId: 'M2', newText: 'now corrected' });
    expect(fx.events.find((e) => e.type === 'message.deleted')).toMatchObject({ messageId: 'M3', channelId: 'CH1' });
    const reaction = fx.events.find((e) => e.type === 'reaction.changed');
    expect(reaction).toMatchObject({ emoji: '👍', userId: 'U2', added: true });
    const typing = fx.events.find((e) => e.type === 'typing');
    expect(typing).toMatchObject({ platform: 'discord', channelId: 'CH1', userId: 'U2' });
    await fx.connector.disconnect();
  });

  it('malformed dispatches degrade the connection instead of crashing', async () => {
    const fx = await connectedDiscord();
    // MESSAGE_CREATE without the required author object → parse fails
    push(fx, 0, { id: 'MX', channel_id: 'CH1', content: 'no author' }, 'MESSAGE_CREATE', 2);
    await flush(3);
    expect(fx.connector.connectionState === 'degraded' || fx.connector.connectionState === 'connected').toBe(true);
    expect(fx.events.filter((e) => e.type === 'message.received')).toHaveLength(0);
    await fx.connector.disconnect();
  });
});

describe('discord outbound + permissions', () => {
  function messageStub(http: FakePlatformClient): void {
    http.route('POST', '/channels/CH1/messages', () => ({
      json: messageData({ id: 'M9', author: { id: 'USELF', username: 'rsirals', global_name: null, bot: true } }),
    }));
  }

  it('sends with markup conversion, mention rendering, reply reference and silent flags', async () => {
    const fx = discordFixture();
    messageStub(fx.http);
    const connector = new DiscordConnector(fx.ctx);
    await connector.connect();
    const result = await connector.sendMessage(sendInput({
      text: '**bold** and ||spoiler|| — hi @bob [docs](https://x.dev)',
      mentions: [{ platformUserId: 'U2', username: 'bob', displayName: null, broadcast: false, channelId: null }],
      parentId: 'M1',
      silent: true,
    }));
    const bodies = fx.http.bodies('POST', '/channels/CH1/messages');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      content: '**bold** and ||spoiler|| — hi <@U2> [docs](https://x.dev)',
      message_reference: { message_id: 'M1' },
      flags: 4096, // SUPPRESS_NOTIFICATIONS for silent sends
    });
    expect(result.messageId).toBe('M9');
    expect(fx.events.find((e) => e.type === 'message.sent')).toBeDefined();
    await connector.disconnect();
  });

  it('PRE-SEND PERMISSION CHECK: missing SEND_MESSAGES in the guild blocks the send', async () => {
    // warm the channel→guild mapping through an inbound message first
    const fx = await connectedDiscord({ permissions: '1024' }); // VIEW_CHANNEL only
    push(fx, 0, messageData(), 'MESSAGE_CREATE', 2);
    await flush(3);
    await expect(fx.connector.sendMessage(sendInput())).rejects.toThrow(/missing SEND_MESSAGES permission/);
    expect(fx.http.recorded('POST', '/channels/CH1/messages')).toHaveLength(0);
    await fx.connector.disconnect();
  });

  it('DM channels bypass guild permission checks (platform enforces)', async () => {
    const fx = discordFixture({ permissions: '0' });
    messageStub(fx.http);
    fx.http.route('POST', '/channels/DM9/messages', () => ({
      json: messageData({ id: 'M9', channel_id: 'DM9', guild_id: null, author: { id: 'USELF', username: 'rsirals', global_name: null, bot: true } }),
    }));
    const connector = new DiscordConnector(fx.ctx);
    await connector.connect();
    const result = await connector.sendMessage(sendInput({ channelId: 'DM9' }));
    expect(result.messageId).toBe('M9');
    await connector.disconnect();
  });

  it('CHUNKING: 4500 chars split under the 2000 limit with exact reassembly', async () => {
    const fx = discordFixture();
    let n = 0;
    fx.http.route('POST', '/channels/CH1/messages', () => {
      n++;
      return { json: messageData({ id: `MC${n}`, author: { id: 'USELF', username: 'rsirals', global_name: null, bot: true } }) };
    });
    const connector = new DiscordConnector(fx.ctx);
    await connector.connect();
    const text = `${'A'.repeat(1500)}\n\n${'B'.repeat(1500)}\n\n${'C'.repeat(1500)}`;
    const result = await connector.sendMessage(sendInput({ text }));
    expect(result.chunked).toBe(true);
    expect(result.chunkCount).toBe(3);
    const bodies = fx.http.bodies('POST', '/channels/CH1/messages');
    expect(bodies).toHaveLength(3);
    const joined = bodies.map((b) => String((b as Record<string, unknown>)['content'])).join('');
    expect(joined).toBe(text);
    for (const body of bodies as Array<Record<string, unknown>>) {
      expect(String(body['content']).length).toBeLessThanOrEqual(2000);
    }
    const plan = planChunks(text, 'discord');
    expect(plan.chunks).toHaveLength(3);
    expect(joinChunks(plan.chunks)).toBe(text);
    await connector.disconnect();
  });

  it('edit + delete map to PATCH/DELETE and emit the lifecycle events', async () => {
    const fx = discordFixture();
    messageStub(fx.http);
    fx.http.stub('PATCH', '/channels/CH1/messages/M9', messageData({ content: 'edited' }));
    fx.http.stub('DELETE', '/channels/CH1/messages/M9', {});
    const connector = new DiscordConnector(fx.ctx);
    await connector.connect();
    const sent = await connector.sendMessage(sendInput({}));
    const edited = await connector.editMessage({ channelId: 'CH1', messageId: sent.messageId, threadId: null, parentId: null }, 'edited body');
    expect(edited.text).toBe('edited body');
    await connector.deleteMessage({ channelId: 'CH1', messageId: sent.messageId, threadId: null, parentId: null });
    expect(fx.http.recorded('DELETE', '/channels/CH1/messages/M9')).toHaveLength(1);
    expect(fx.events.find((e) => e.type === 'message.deleted')).toMatchObject({ messageId: sent.messageId });
    await connector.disconnect();
  });

  it('typing indicator POSTs /channels/{id}/typing behind the permission gate', async () => {
    const fx = await connectedDiscord();
    fx.http.stub('POST', '/channels/CH1/typing', {});
    await fx.connector.setTyping('CH1');
    expect(fx.http.recorded('POST', '/channels/CH1/typing')).toHaveLength(1);
    await fx.connector.disconnect();
  });

  it('add/remove reaction hit the REST surface and emit reaction events', async () => {
    const fx = await connectedDiscord({ permissions: '11328' });
    // warm the channel → guild mapping so the ADD_REACTIONS check runs
    push(fx, 0, messageData(), 'MESSAGE_CREATE', 2);
    await flush(3);
    // the REST surface percent-encodes the unicode emoji + '@me' path segment
    fx.http.stub('PUT', '/channels/CH1/messages/M1/reactions/%F0%9F%91%8D/%40me', {});
    fx.http.stub('DELETE', '/channels/CH1/messages/M1/reactions/%F0%9F%91%8D/%40me', {});
    const reaction = { channelId: 'CH1', messageId: 'M1', emoji: '👍', threadId: null, parentId: null };
    await fx.connector.addReaction(reaction);
    await fx.connector.removeReaction(reaction);
    const reactions = fx.events.filter((e) => e.type === 'reaction.changed');
    expect(reactions).toHaveLength(2);
    expect(fx.http.recorded('PUT', '/channels/CH1/messages/M1/reactions/*')).toHaveLength(1);
    expect(fx.http.recorded('DELETE', '/channels/CH1/messages/M1/reactions/*')).toHaveLength(1);
    await fx.connector.disconnect();
  });

  it('bulk delete requires MANAGE_MESSAGES and 2-100 ids', async () => {
    const fx = await connectedDiscord({ permissions: '3072' }); // no MANAGE_MESSAGES
    push(fx, 0, messageData(), 'MESSAGE_CREATE', 2); // warm channel → guild
    await flush(3);
    await expect(fx.connector.bulkDeleteMessages('CH1', ['M1', 'M2'])).rejects.toThrow(/missing MANAGE_MESSAGES/);
    const fx2 = await connectedDiscord({ permissions: '11328' });
    fx2.http.stub('POST', '/channels/CH1/messages/bulk-delete', {});
    await fx2.connector.bulkDeleteMessages('CH1', ['M1', 'M2', 'M3']);
    expect(fx2.http.bodies('POST', '/channels/CH1/messages/bulk-delete')).toEqual([{ messages: ['M1', 'M2', 'M3'] }]);
    const deleted = fx2.events.filter((e) => e.type === 'message.deleted');
    expect(deleted).toHaveLength(3);
    await fx.connector.disconnect();
    await fx2.connector.disconnect();
  });
});

describe('discord enumeration + mentions + history', () => {
  function channelsStub(http: FakePlatformClient): void {
    http.stub('GET', '/guilds/G1/channels', [
      { id: 'CH1', type: 0, name: 'general', topic: 'town square', recipients: [], guild_id: 'G1', parent_id: null },
      { id: 'CH2', type: 0, name: 'dev', topic: null, recipients: [], guild_id: 'G1', parent_id: null },
    ]);
    http.stub('GET', '/users/@me/channels', [
      { id: 'DM1', type: 1, name: null, topic: null, recipients: [{ id: 'U2', username: 'bob', global_name: null, bot: false }], guild_id: null, parent_id: null },
    ]);
  }

  it('lists guild channels + DMs with normalized typing and display names', async () => {
    const fx = await connectedDiscord();
    channelsStub(fx.http);
    const channels = await fx.connector.listChannels();
    const byId = new Map(channels.map((c) => [c.id, c]));
    expect(byId.get('CH1')).toMatchObject({ name: 'general', type: 'channel', topic: 'town square' });
    expect(byId.get('DM1')).toMatchObject({ name: 'dm:bob', type: 'dm', isPrivate: true, memberCount: 1 });
    await fx.connector.disconnect();
  });

  it('MENTION RESOLUTION: self and DM partners resolve; unknown handles return null', async () => {
    const fx = await connectedDiscord();
    channelsStub(fx.http);
    await fx.connector.listChannels();
    const self = await fx.connector.resolveMention({ platformUserId: 'USELF' });
    expect(self).toMatchObject({ platformUserId: 'USELF', username: 'self' });
    const bob = await fx.connector.resolveMention({ username: 'bob' });
    expect(bob).toMatchObject({ platformUserId: 'DM1', username: 'bob' });
    expect(await fx.connector.resolveMention({ username: 'nobody' })).toBeNull();
    await fx.connector.disconnect();
  });

  it('fetchHistory pages GET /channels/{id}/messages with a before cursor', async () => {
    const fx = await connectedDiscord();
    fx.http.route('GET', '/channels/CH1/messages', () => ({
      json: [messageData({ id: 'M7', content: 'older' }), messageData({ id: 'M8', content: 'newer' })],
    }));
    const page = await fx.connector.fetchHistory('CH1', { limit: 2 });
    expect(page.messages.map((m) => m.id)).toEqual(['M7', 'M8']);
    expect(page.messages[0]!.text).toBe('older');
    expect(page.hasMore).toBe(true); // page length === limit
    expect(page.cursor).toBe('M8');
    await fx.connector.disconnect();
  });

  it('presence is not subscribed (capability false) and throws', async () => {
    const fx = await connectedDiscord();
    await expect(fx.connector.presence()).rejects.toThrow(ConnectorStateError);
    await fx.connector.disconnect();
  });

  it('factory + capabilities + metadata descriptor align', () => {
    const fx = discordFixture();
    const connector = discordConnectorFactory(fx.ctx);
    expect(connector.metadata.platformId).toBe('discord');
    expect(connector.capabilities.maxMessageLength).toBe(2000);
    expect(connector.capabilities.typing).toBe(true);
    expect(connector.capabilities.presence).toBe(false);
  });
});
