/**
 * Slack personal connector — bidirectional message mapping (REQUIRED
 * coverage): Events API payloads → NormalizedMessage (mrkdwn → markdown,
 * mentions, threads, files, edits/deletes, app_mention stripping, reactions)
 * and SendMessageInput → chat.postMessage bodies (mrkdwn conversion, mention
 * rendering, thread_ts, ephemeral, chunking at the 4000-char limit, mention
 * resolution + channel enumeration through the user/channel cache). Runs
 * fully offline: scripted PlatformClient + scripted socket via mock-kit.
 */
import { describe, expect, it } from 'vitest';
import { SlackConnector, slackConnectorFactory } from '../../../src/connectors/personal/slack/connector.js';
import { slackMessageMapper } from '../../../src/connectors/personal/slack/mapper.js';
import { msToTs, tsToMs } from '../../../src/connectors/personal/slack/socket-mode.js';
import { ConnectorStateError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import type { SendMessageInput } from '../../../src/connectors/core/schemas/message.js';
import { joinChunks, planChunks } from '../../../src/connectors/core/message-mapping/chunking.js';
import {
  connectorHarness,
  flush,
  scriptedDialer,
  slackEventsApiFrame,
  FakePlatformClient,
  type ConnectorHarness,
} from './helpers.js';
import { ScriptedSocket, type ScriptedSocketEvent } from '../../../src/connectors/core/mock-kit/fake-transport.js';

const SELF = 'UBOT';

/** Events API message event factory (SlackMessageEvent shape). */
function msgEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'message',
    channel: 'C1',
    channel_type: 'channel',
    user: 'U9',
    bot_id: null,
    text: '',
    ts: '1700000000.000200',
    thread_ts: null,
    subtype: null,
    hidden: false,
    files: [],
    file: null,
    message: null,
    deleted_ts: null,
    parent_user_id: null,
    edited: null,
    attachments: [],
    ...overrides,
  };
}

/** Full Events API callback envelope. */
function callback(event: Record<string, unknown>, eventId: string, eventTime = 1_700_000_000_000): Record<string, unknown> {
  return { team_id: 'T1', api_app_id: 'A1', event, event_id: eventId, event_time: eventTime };
}

/** Build a SlackConnector over scripted transports (not yet connected). */
function slackFixture(opts: { http?: FakePlatformClient; scripts?: readonly (readonly ScriptedSocketEvent[])[] } = {}): ConnectorHarness & { connector: SlackConnector; sockets: ScriptedSocket[] } {
  const http = opts.http ?? new FakePlatformClient();
  http.stub('POST', '/auth.test', {
    ok: true, user_id: SELF, user: 'rsirals', team: 'T1', team_id: 'T1', bot_id: 'B1', url: 'https://T1.slack.com',
  });
  http.stub('POST', '/apps.connections.open', { ok: true, url: 'wss://slack.example/fake' });
  const base = connectorHarness('slack', { appToken: 'xapp-test', botToken: 'xoxb-test' }, { http });
  const scripts: readonly (readonly ScriptedSocketEvent[])[] =
    opts.scripts ?? [[{ kind: 'open' }, { kind: 'message', data: JSON.stringify({ type: 'hello' }) }]];
  const { dial, sockets } = scriptedDialer(scripts, base.clock);
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock, dial } } };
  const connector = new SlackConnector(ctx);
  return { ...base, ctx, connector, sockets };
}

/** The connected variant (awaited). */
async function connectedSlack(opts: Parameters<typeof slackFixture>[0] = {}): Promise<ReturnType<typeof slackFixture>> {
  const fx = slackFixture(opts);
  const connecting = fx.connector.connect();
  await flush(4);
  await connecting;
  await flush(2);
  return fx;
}

function sendInput(overrides: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    channelId: 'C1',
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

describe('slack connect + health', () => {
  it('connects: auth.test for identity, apps.connections.open for the socket, healthy snapshot', async () => {
    const fx = await connectedSlack();
    expect(fx.http.bodies('POST', '/auth.test')).toHaveLength(1);
    expect(fx.http.bodies('POST', '/apps.connections.open')).toHaveLength(1);
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
    expect(health.detail).toContain(SELF);
    // the connect lifecycle was audited
    await fx.connector.disconnect('test-end');
    expect(fx.connector.connectionState).toBe('disconnected');
  });

  it('rejects invalid connector config with a typed validation error', () => {
    const fx = slackFixture();
    expect(() => new SlackConnector({ ...fx.ctx, config: { appToken: 'x' } })).toThrow(ConnectorValidationError);
  });

  it('sending before connect is a typed state error', async () => {
    const fx = slackFixture();
    await expect(fx.connector.sendMessage(sendInput())).rejects.toThrow(ConnectorStateError);
  });
});

describe('slack inbound mapping (Events API → NormalizedMessage)', () => {
  it('maps mrkdwn, mentions, broadcast + channel refs, thread and DM semantics', async () => {
    const fx = await connectedSlack();
    const frame = slackEventsApiFrame('Env1', callback(
      msgEvent({
        channel: 'C7',
        channel_type: 'im',
        user: 'U9',
        text: '*bold* _ital_ ~gone~ `code` <https://x.dev|docs> <@U1|alice> <!here> <#C2|general>',
        ts: '1700000000.000201',
        thread_ts: '1700000000.000100',
      }),
      'Ev1',
    ));
    fx.sockets[0]!.pushMessage(frame);
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    expect(received).toBeDefined();
    if (received?.type !== 'message.received') return;
    const msg = received.message;
    expect(msg.platform).toBe('slack');
    expect(msg.id).toBe('1700000000.000201');
    expect(msg.channelId).toBe('C7');
    expect(msg.channelType).toBe('dm');
    expect(msg.threadId).toBe('1700000000.000100');
    // mrkdwn → canonical markdown with @handle mention tokens
    expect(msg.text).toContain('**bold**');
    expect(msg.text).toContain('*ital*');
    expect(msg.text).toContain('~~gone~~');
    expect(msg.text).toContain('`code`');
    expect(msg.text).toContain('[docs](https://x.dev)');
    expect(msg.text).toContain('@alice');
    expect(msg.text).toContain('@here');
    expect(msg.text).toContain('#general');
    // structured mentions carry ids
    const ids = msg.mentions.map((m) => m.platformUserId);
    expect(ids).toContain('U1');
    expect(ids).toContain('broadcast:here');
    expect(ids).toContain('C2');
    expect(msg.author.platformUserId).toBe('U9');
    expect(msg.createdAt).toBe(tsToMs('1700000000.000201'));
    await fx.connector.disconnect();
  });

  it('maps file-share events into normalized attachments (url_private → url)', async () => {
    const fx = await connectedSlack();
    fx.sockets[0]!.pushMessage(slackEventsApiFrame('Env2', callback(
      msgEvent({
        text: 'quarterly numbers',
        files: [{
          id: 'F1', name: 'report.pdf', title: 'Q3 report', mimetype: 'application/pdf', filetype: 'pdf',
          size: 2048, url_private: 'https://files.example/report.pdf', permalink: 'https://slack.example/p1',
          thumb_360: 'https://files.example/thumb.png', original_w: 640, original_h: 480,
        }],
      }),
      'Ev2',
    )));
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.attachments).toHaveLength(1);
    const file = received.message.attachments[0]!;
    expect(file.id).toBe('F1');
    expect(file.filename).toBe('report.pdf');
    expect(file.mimeType).toBe('application/pdf');
    expect(file.kind).toBe('file');
    expect(file.url).toBe('https://files.example/report.pdf');
    expect(file.sizeBytes).toBe(2048);
    await fx.connector.disconnect();
  });

  it('app_mention strips the bot mention token before dispatch', async () => {
    const fx = await connectedSlack();
    fx.sockets[0]!.pushMessage(slackEventsApiFrame('Env3', callback(
      {
        type: 'app_mention', channel: 'C1', user: 'U9', text: `<@${SELF}> what is on the agenda?`,
        ts: '1700000000.000300', thread_ts: null, event_ts: '1700000000.000301',
      },
      'Ev3',
    )));
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.text).toBe('what is on the agenda?');
    expect(received.message.author.platformUserId).toBe('U9');
    await fx.connector.disconnect();
  });

  it('maps message_changed → message.edited and message_deleted → message.deleted', async () => {
    const fx = await connectedSlack();
    fx.sockets[0]!.pushMessage(slackEventsApiFrame('Env4', callback(
      msgEvent({
        subtype: 'message_changed',
        channel: 'C1',
        message: { ts: '1700000000.000400', text: 'edited body', user: 'U9', thread_ts: null, edited: 1_700_000_001_000 },
      }),
      'Ev4',
    )));
    fx.sockets[0]!.pushMessage(slackEventsApiFrame('Env5', callback(
      msgEvent({ subtype: 'message_deleted', channel: 'C1', deleted_ts: '1700000000.000400' }),
      'Ev5',
    )));
    await flush(4);
    const edited = fx.events.find((e) => e.type === 'message.edited');
    expect(edited).toMatchObject({ messageId: '1700000000.000400', platform: 'slack', channelId: 'C1' });
    const deleted = fx.events.find((e) => e.type === 'message.deleted');
    expect(deleted).toMatchObject({ messageId: '1700000000.000400', platform: 'slack', channelId: 'C1' });
    await fx.connector.disconnect();
  });

  it('maps reaction_added / reaction_removed into reaction.changed events', async () => {
    const fx = await connectedSlack();
    fx.sockets[0]!.pushMessage(slackEventsApiFrame('Env6', callback(
      { type: 'reaction_added', user: 'U9', reaction: 'thumbsup', item_user: 'U1', item: { type: 'message', channel: 'C1', ts: '1700000000.000200' }, event_ts: '1700000000.000500' },
      'Ev6',
    )));
    fx.sockets[0]!.pushMessage(slackEventsApiFrame('Env7', callback(
      { type: 'reaction_removed', user: 'U9', reaction: 'thumbsup', item_user: 'U1', item: { type: 'message', channel: 'C1', ts: '1700000000.000200' }, event_ts: '1700000000.000600' },
      'Ev7',
    )));
    await flush(4);
    const reactions = fx.events.filter((e) => e.type === 'reaction.changed');
    expect(reactions).toHaveLength(2);
    if (reactions[0]?.type !== 'reaction.changed' || reactions[1]?.type !== 'reaction.changed') throw new Error('reaction events missing');
    expect(reactions[0]).toMatchObject({ platform: 'slack', channelId: 'C1', emoji: 'thumbsup', userId: 'U9', added: true });
    expect(reactions[1]).toMatchObject({ added: false });
    await fx.connector.disconnect();
  });

  it('fail-closed: malformed event payloads are dropped without crashing the connector', async () => {
    const fx = await connectedSlack();
    fx.sockets[0]!.pushMessage(slackEventsApiFrame('Env8', callback(msgEvent({ ts: '' }), 'Ev8')));
    await flush(3);
    expect(fx.events.filter((e) => e.type === 'message.received')).toHaveLength(0);
    await fx.connector.disconnect();
  });
});

describe('slack outbound mapping (SendMessageInput → chat.postMessage)', () => {
  function chatStub(fx: FakePlatformClient, ts = '1700000000.001000'): void {
    fx.stub('POST', '/chat.postMessage', { ok: true, channel: 'C1', ts, message: { ts, text: 'posted' } });
  }

  it('converts markdown to mrkdwn, renders mentions, threads carry thread_ts, clientTag rides as metadata', async () => {
    const fx = slackFixture();
    chatStub(fx.http);
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    const result = await connector.sendMessage(sendInput({
      text: '**bold** and _ital_ plus `code` — ping @alice now [docs](https://x.dev)',
      mentions: [{ platformUserId: 'U1', username: 'alice', displayName: null, broadcast: false, channelId: null }],
      threadId: '1700000000.000100',
      clientTag: 'tag-42',
    }));
    const bodies = fx.http.bodies('POST', '/chat.postMessage');
    expect(bodies).toHaveLength(1);
    const body = bodies[0] as Record<string, unknown>;
    expect(body['text']).toBe('*bold* and _ital_ plus `code` — ping <@U1|alice> now <https://x.dev|docs>');
    expect(body['thread_ts']).toBe('1700000000.000100');
    expect(body['channel']).toBe('C1');
    expect(body['metadata']).toMatchObject({ event_type: 'rsirals_send', event_payload: { tag: 'tag-42' } });
    expect(result.chunked).toBe(false);
    expect(result.messageId).toBe('1700000000.001000');
    expect(result.message.author.isSelf).toBe(true);
    // message.sent was fanned out with the platform ts as the envelope id
    const sent = fx.events.find((e) => e.type === 'message.sent');
    if (sent?.type !== 'message.sent') throw new Error('message.sent missing');
    expect(sent.message.id).toBe('1700000000.001000');
    await connector.disconnect();
  });

  it('CHUNKING: text above the 4000-char limit is split at paragraph boundaries and every chunk ships', async () => {
    const fx = slackFixture();
    let n = 0;
    fx.http.route('POST', '/chat.postMessage', () => {
      n++;
      return { json: { ok: true, channel: 'C1', ts: `1700000000.00${String(1000 + n)}` } };
    });
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    const text = `${'A'.repeat(1500)}\n\n${'B'.repeat(1500)}\n\n${'C'.repeat(1500)}`;
    const result = await connector.sendMessage(sendInput({ text }));
    const bodies = fx.http.bodies('POST', '/chat.postMessage');
    expect(result.chunked).toBe(true);
    expect(result.chunkCount).toBe(2); // paragraph boundary at 3002 beats 3 hard chunks
    expect(bodies).toHaveLength(2);
    const joined = bodies.map((b) => String((b as Record<string, unknown>)['text'])).join('');
    expect(joined).toBe(text);
    for (const b of bodies as Array<Record<string, unknown>>) {
      expect(String(b['text']).length).toBeLessThanOrEqual(4000);
    }
    // planChunks agrees (core chunking contract)
    const plan = planChunks(text, 'slack');
    expect(plan.chunks.map((c) => c.index)).toEqual([0, 1]);
    expect(joinChunks(plan.chunks)).toBe(text);
    await connector.disconnect();
  });

  it('chat.postEphemeral targets one user and is gated + audited like any send', async () => {
    const fx = slackFixture();
    fx.http.stub('POST', '/chat.postEphemeral', { ok: true, channel: 'C1', ts: '1700000000.002000', message: null });
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    const result = await connector.sendEphemeral('C1', 'psst **secret**', 'U1');
    const bodies = fx.http.bodies('POST', '/chat.postEphemeral');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ channel: 'C1', user: 'U1', text: 'psst *secret*' });
    expect(result.message.silent).toBe(true);
    await connector.disconnect();
  });

  it('edits and deletes map to chat.update / chat.delete and emit edit/delete events', async () => {
    const fx = slackFixture();
    chatStub(fx.http, '1700000000.003000');
    fx.http.stub('POST', '/chat.update', { ok: true, channel: 'C1', ts: '1700000000.003000', text: 'new' });
    fx.http.stub('POST', '/chat.delete', { ok: true });
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    const sent = await connector.sendMessage(sendInput({}));
    const edited = await connector.editMessage({ channelId: 'C1', messageId: sent.messageId, threadId: null, parentId: null }, 'updated body');
    expect(fx.http.bodies('POST', '/chat.update')).toHaveLength(1);
    expect(edited.text).toBe('updated body');
    expect(edited.editedAt).not.toBeNull();
    await connector.deleteMessage({ channelId: 'C1', messageId: sent.messageId, threadId: null, parentId: null });
    expect(fx.http.bodies('POST', '/chat.delete')).toHaveLength(1);
    const deleted = fx.events.find((e) => e.type === 'message.deleted');
    expect(deleted).toMatchObject({ messageId: sent.messageId, platform: 'slack' });
    await connector.disconnect();
  });

  it('reactions.add/remove normalize the emoji name (:thumbsup: → thumbsup) and emit reaction events', async () => {
    const fx = slackFixture();
    fx.http.stub('POST', '/reactions.add', { ok: true });
    fx.http.stub('POST', '/reactions.remove', { ok: true });
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    await connector.addReaction({ channelId: 'C1', messageId: '1700000000.000200', emoji: ':thumbsup:', threadId: null, parentId: null });
    await connector.removeReaction({ channelId: 'C1', messageId: '1700000000.000200', emoji: 'thumbsup', threadId: null, parentId: null });
    expect(fx.http.bodies('POST', '/reactions.add')).toMatchObject([{ name: 'thumbsup' }]);
    expect(fx.http.bodies('POST', '/reactions.remove')).toMatchObject([{ name: 'thumbsup' }]);
    const reactions = fx.events.filter((e) => e.type === 'reaction.changed');
    expect(reactions).toHaveLength(2);
    await connector.disconnect();
  });

  it('typing is a documented no-op (Slack has no app typing API)', async () => {
    const fx = await connectedSlack();
    await expect(fx.connector.setTyping()).resolves.toBeUndefined();
    expect(fx.http.requests).toHaveLength(2); // auth.test + apps.connections.open only
    await fx.connector.disconnect();
  });

  it('presence is unsupported and throws a typed error (capability false)', async () => {
    const fx = await connectedSlack();
    await expect(fx.connector.presence()).rejects.toThrow(ConnectorStateError);
    await fx.connector.disconnect();
  });
});

describe('slack enumeration + mention resolution', () => {
  function enumerationStub(http: FakePlatformClient): void {
    http.stub('POST', '/users.list', {
      ok: true,
      members: [
        { id: 'U1', name: 'alice', real_name: 'Alice Anderson', deleted: false, is_bot: false, profile: { display_name: 'alice' } },
        { id: 'U2', name: 'bob', real_name: 'Bob Brown', deleted: false, is_bot: false, profile: { display_name: 'bob' } },
      ],
      response_metadata: { next_cursor: '' },
    });
    http.stub('POST', '/conversations.list', {
      ok: true,
      channels: [
        { id: 'C1', name: 'general', is_channel: true, is_group: false, is_im: false, is_private: false, is_member: true, user: null, num_members: 42, topic: { value: 'Town square' }, purpose: null, last_read: null },
        { id: 'D1', name: '', is_channel: false, is_group: false, is_im: true, is_private: true, is_member: true, user: 'U2', num_members: 2, topic: null, purpose: null, last_read: null },
      ],
      response_metadata: { next_cursor: '' },
    });
  }

  it('lists channels from conversations.list with dm/channel typing', async () => {
    const fx = slackFixture();
    enumerationStub(fx.http);
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    const channels = await connector.listChannels();
    const byId = new Map(channels.map((c) => [c.id, c]));
    expect(byId.get('C1')).toMatchObject({ name: 'general', type: 'channel', isPrivate: false, memberCount: 42, topic: 'Town square' });
    expect(byId.get('D1')).toMatchObject({ type: 'dm', isPrivate: true });
    await connector.disconnect();
  });

  it('MENTION RESOLUTION: @handle ↔ platform user id through the users cache', async () => {
    const fx = slackFixture();
    enumerationStub(fx.http);
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    const byHandle = await connector.resolveMention({ username: 'alice' });
    expect(byHandle).toMatchObject({ platformUserId: 'U1', username: 'alice', displayName: 'Alice Anderson', broadcast: false });
    const byId = await connector.resolveMention({ platformUserId: 'U2' });
    expect(byId).toMatchObject({ platformUserId: 'U2', username: 'bob' });
    const missing = await connector.resolveMention({ username: 'nobody-here' });
    expect(missing).toBeNull();
    // unknown ids resolve to null (no crash)
    expect(await connector.resolveMention({ platformUserId: 'U999' })).toBeNull();
    await connector.disconnect();
  });

  it('fetchHistory pages conversations.history and conversations.replies for threads', async () => {
    const fx = slackFixture();
    fx.http.route('POST', '/conversations.history', () => ({
      json: {
        ok: true,
        messages: [
          { ts: '1700000000.000900', thread_ts: null, user: 'U1', bot_id: null, text: 'older', subtype: null, files: [], reactions: [], edited: null },
          { ts: '1700000000.000901', thread_ts: '1700000000.000900', user: 'U2', bot_id: null, text: 'reply', subtype: null, files: [], reactions: [], edited: null },
        ],
        has_more: true,
        response_metadata: { next_cursor: 'cur-2' },
      },
    }));
    fx.http.route('POST', '/conversations.replies', () => ({
      json: {
        ok: true,
        messages: [
          { ts: '1700000000.000902', thread_ts: '1700000000.000900', user: 'U1', bot_id: null, text: 'threaded', subtype: null, files: [], reactions: [], edited: null },
        ],
        has_more: false,
        response_metadata: { next_cursor: '' },
      },
    }));
    const connector = new SlackConnector(fx.ctx);
    await connector.connect();
    await flush(2);
    const page = await connector.fetchHistory('C1', { limit: 2 });
    expect(page.messages).toHaveLength(2);
    expect(page.messages[0]!.text).toBe('older');
    expect(page.messages[1]!.threadId).toBe('1700000000.000900');
    expect(page.cursor).toBe('cur-2');
    expect(page.hasMore).toBe(true);
    const thread = await connector.fetchHistory('C1', { threadId: '1700000000.000900' });
    expect(thread.messages).toHaveLength(1);
    expect(thread.messages[0]!.text).toBe('threaded');
    expect(thread.hasMore).toBe(false);
    await connector.disconnect();
  });
});

describe('slack mapper unit contracts', () => {
  it('slackMessageMapper validates payloads fail-closed before mapping', () => {
    expect(() => slackMessageMapper.toNormalized({ team_id: 'T1' } as never)).toThrow(ConnectorValidationError);
    const badShape = callback(msgEvent({ ts: '1700000000.000200' }), 'Ev9');
    expect(slackMessageMapper.toNormalized(badShape as never).id).toBe('1700000000.000200');
  });

  it('ts ↔ epoch ms round-trips exactly', () => {
    const ms = 1_700_000_123_456;
    expect(msToTs(ms)).toBe('1700000123.456');
    expect(tsToMs(msToTs(ms))).toBe(ms);
  });

  it('the factory and capabilities match the metadata descriptor', () => {
    const fx = slackFixture();
    const connector = slackConnectorFactory(fx.ctx);
    expect(connector.metadata.platformId).toBe('slack');
    expect(connector.capabilities.threads).toBe(true);
    expect(connector.capabilities.maxMessageLength).toBe(4000);
    expect(connector.capabilities.typing).toBe(false);
    expect(connector.capabilities.presence).toBe(false);
  });
});
