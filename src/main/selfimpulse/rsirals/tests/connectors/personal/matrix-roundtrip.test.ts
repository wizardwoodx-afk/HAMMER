/**
 * Matrix outbound round-trip + enumeration (REQUIRED coverage): m.room.message
 * sends with formatted_body HTML via the core Matrix HTML converter (txn ids,
 * pill mention rendering, reply m.relates_to.in_reply_to), chunking at 32k,
 * edits as m.replace with m.new_content, m.annotation reactions, typing
 * notifications (PUT /typing), read receipts (POST /receipt/m.read), room
 * enumeration through /joined_rooms + room state (member cache + encrypted
 * flag) and mention resolution through the member cache, plus /messages
 * history pagination. Fully offline through the scripted PlatformClient.
 */
import { describe, expect, it } from 'vitest';
import { MatrixConnector } from '../../../src/connectors/personal/matrix/connector.js';
import { ConnectorStateError } from '../../../src/connectors/core/errors/index.js';
import { planChunks } from '../../../src/connectors/core/message-mapping/chunking.js';
import type { SendMessageInput } from '../../../src/connectors/core/schemas/message.js';
import { connectorHarness, FakePlatformClient, type ConnectorHarness } from './helpers.js';

const T0 = 1_700_000_000_000;
const ROOM = '!r1:example.org';
const ROOM_PATH = encodeURIComponent(ROOM);
const SELF = '@rsirals:example.org';
const SEND_PATH = `/_matrix/client/v3/rooms/${ROOM_PATH}/send/m.room.message/`;

/** An idle /sync response. */
function idleSync(nextBatch: string): Record<string, unknown> {
  return { next_batch: nextBatch, rooms: { join: {}, invite: {}, leave: {} }, account_data: null, presence: null };
}

interface MatrixFixture extends ConnectorHarness {
  connector: MatrixConnector;
  http: FakePlatformClient;
}

/** Build a MatrixConnector with an idle sync loop + scripted homeserver. */
function matrixFixture(): MatrixFixture {
  const http = new FakePlatformClient();
  http.stub('GET', '/_matrix/client/v3/account/whoami', { user_id: SELF });
  http.route('GET', '/_matrix/client/v3/sync', (_req, nth) => ({ json: idleSync(`b${nth}`) }));
  const base = connectorHarness('matrix', { homeserverUrl: 'https://matrix.example.org', accessToken: 'syt_test' }, { http });
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock } } };
  const connector = new MatrixConnector(ctx);
  return { ...base, ctx, connector, http };
}

async function connected(): Promise<MatrixFixture> {
  const fx = matrixFixture();
  await fx.connector.connect();
  return fx;
}

function sendInput(overrides: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    channelId: ROOM,
    text: 'hello room',
    threadId: null,
    parentId: null,
    attachments: [],
    mentions: [],
    silent: false,
    clientTag: null,
    ...overrides,
  };
}

describe('matrix outbound sends', () => {
  function stubSend(http: FakePlatformClient, startId = 1): void {
    let n = 0;
    http.route('PUT', `${SEND_PATH}*`, () => {
      n++;
      return { json: { event_id: `$evt-${startId + n - 1}` } };
    });
  }

  it('sends m.room.message with formatted_body HTML + a txn id', async () => {
    const fx = await connected();
    stubSend(fx.http);
    const result = await fx.connector.sendMessage(sendInput({ text: '**bold** hello' }));
    expect(result.messageId).toBe('$evt-1');
    const bodies = fx.http.bodies('PUT', `${SEND_PATH}*`) as Array<Record<string, unknown>>;
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      msgtype: 'm.text',
      body: '**bold** hello',
      format: 'org.matrix.custom.html',
      formatted_body: '<strong>bold</strong> hello',
    });
    // the txn id rides in the path (rsirals-N)
    const paths = fx.http.recorded('PUT', `${SEND_PATH}*`).map((r) => r.path);
    expect(paths[0]).toMatch(/\/send\/m\.room\.message\/rsirals-\d+$/);
    expect(fx.events.find((e) => e.type === 'message.sent')).toMatchObject({ message: { id: '$evt-1' } });
    await fx.connector.disconnect();
  });

  it('renders @handle mentions as full pills and threads replies through m.relates_to', async () => {
    const fx = await connected();
    stubSend(fx.http, 10);
    await fx.connector.sendMessage(sendInput({
      text: 'ping @bob about the plan',
      mentions: [{ platformUserId: '@bob:example.org', username: 'bob', displayName: null, broadcast: false, channelId: null }],
      parentId: '$evt-9',
    }));
    const body = fx.http.bodies('PUT', `${SEND_PATH}*`)[0] as Record<string, unknown>;
    // the pill IS the full user id (core matrixMentionStrategy)
    expect(body['body']).toBe('ping @bob:example.org about the plan');
    expect(body['m.relates_to']).toEqual({ 'm.in_reply_to': { event_id: '$evt-9' } });
    await fx.connector.disconnect();
  });

  it('CHUNKING: 70k chars split at 32k with distinct txn ids and exact reassembly', async () => {
    const fx = await connected();
    stubSend(fx.http, 20);
    const text = `${'A'.repeat(12000)}\n\n${'B'.repeat(12000)}\n\n${'C'.repeat(12000)}\n\n${'D'.repeat(34000)}`;
    const plan = planChunks(text, 'matrix');
    const result = await fx.connector.sendMessage(sendInput({ text }));
    expect(result.chunked).toBe(true);
    expect(result.chunkCount).toBe(plan.chunks.length);
    const bodies = fx.http.bodies('PUT', `${SEND_PATH}*`) as Array<Record<string, unknown>>;
    expect(bodies).toHaveLength(plan.chunks.length);
    expect(bodies.map((b) => String(b['body'])).join('')).toBe(text); // exact reassembly
    const paths = fx.http.recorded('PUT', `${SEND_PATH}*`).map((r) => r.path);
    expect(new Set(paths).size).toBe(paths.length); // unique txn ids per chunk
    await fx.connector.disconnect();
  });

  it('edits re-send as m.replace with m.new_content', async () => {
    const fx = await connected();
    stubSend(fx.http, 30);
    const sent = await fx.connector.sendMessage(sendInput({ text: 'original' }));
    const edited = await fx.connector.editMessage({ channelId: ROOM, messageId: sent.messageId, threadId: null, parentId: null }, 'corrected body');
    expect(edited.text).toBe('corrected body');
    const bodies = fx.http.bodies('PUT', `${SEND_PATH}*`) as Array<Record<string, unknown>>;
    expect(bodies[1]).toMatchObject({
      'm.new_content': { msgtype: 'm.text', body: 'corrected body', format: 'org.matrix.custom.html', formatted_body: 'corrected body' },
      'm.relates_to': { rel_type: 'm.replace', event_id: sent.messageId },
    });
    expect(fx.events.find((e) => e.type === 'message.edited')).toMatchObject({ messageId: sent.messageId, newText: 'corrected body' });
    await fx.connector.disconnect();
  });

  it('reactions send as m.annotation; redactions (deletes) are receive-side only', async () => {
    const fx = await connected();
    stubSend(fx.http, 40);
    await fx.connector.addReaction({ channelId: ROOM, messageId: '$evt-9', emoji: '👍', threadId: null, parentId: null });
    const body = fx.http.bodies('PUT', `${SEND_PATH}*`)[0] as Record<string, unknown>;
    expect(body).toEqual({ 'm.relates_to': { rel_type: 'm.annotation', event_id: '$evt-9', key: '👍' } });
    expect(fx.events.find((e) => e.type === 'reaction.changed')).toMatchObject({ emoji: '👍', messageId: '$evt-9', added: true });
    await expect(fx.connector.deleteMessage({ channelId: ROOM, messageId: '$evt-9', threadId: null, parentId: null })).rejects.toThrow(ConnectorStateError);
    await fx.connector.disconnect();
  });

  it('typing + read receipts hit the CS API surfaces', async () => {
    const fx = await connected();
    fx.http.stub('PUT', `/_matrix/client/v3/rooms/${ROOM_PATH}/typing/${encodeURIComponent(SELF)}`, {});
    fx.http.stub('POST', `/_matrix/client/v3/rooms/${ROOM_PATH}/receipt/m.read/${encodeURIComponent('$evt-9')}`, {});
    await fx.connector.setTyping(ROOM, null, 12_000);
    await fx.connector.markRead(ROOM, '$evt-9');
    expect(fx.http.bodies('PUT', `/_matrix/client/v3/rooms/${ROOM_PATH}/typing/${encodeURIComponent(SELF)}`)).toEqual([{ typing: true, timeout: 12_000 }]);
    expect(fx.http.bodies('POST', `/_matrix/client/v3/rooms/${ROOM_PATH}/receipt/m.read/${encodeURIComponent('$evt-9')}`)).toEqual([{}]);
    await fx.connector.disconnect();
  });
});

describe('matrix enumeration + mention resolution + history', () => {
  function stubRooms(http: FakePlatformClient): void {
    http.stub('GET', '/_matrix/client/v3/joined_rooms', { joined_rooms: [ROOM, '!enc:example.org'] });
    http.route('GET', `/_matrix/client/v3/rooms/${ROOM_PATH}/state`, () => ({ json: [
      { event_id: '$s1', type: 'm.room.name', sender: '@alice:example.org', origin_server_ts: T0, state_key: '', content: { name: 'Project Room' }, redacts: null },
      { event_id: '$s2', type: 'm.room.member', sender: '@bob:example.org', origin_server_ts: T0, state_key: '@bob:example.org', content: { membership: 'join', displayname: 'Bob' }, redacts: null },
      { event_id: '$s3', type: 'm.room.member', sender: '@alice:example.org', origin_server_ts: T0, state_key: '@alice:example.org', content: { membership: 'join', displayname: 'Alice' }, redacts: null },
    ] }));
    const encRoom = encodeURIComponent('!enc:example.org');
    http.route('GET', `/_matrix/client/v3/rooms/${encRoom}/state`, () => ({ json: [
      { event_id: '$s4', type: 'm.room.encryption', sender: '@alice:example.org', origin_server_ts: T0, state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' }, redacts: null },
    ] }));
  }

  it('listChannels enumerates joined rooms with member caches + encrypted flags', async () => {
    const fx = await connected();
    stubRooms(fx.http);
    const channels = await fx.connector.listChannels();
    const byId = new Map(channels.map((c) => [c.id, c]));
    expect(byId.get(ROOM)).toMatchObject({ name: 'Project Room', type: 'channel', memberCount: 2, topic: null });
    expect(byId.get('!enc:example.org')).toMatchObject({ topic: 'encrypted (E2EE-unsupported)' });
    expect(fx.connector.isEncryptedRoom('!enc:example.org')).toBe(true);
    expect(fx.connector.isEncryptedRoom(ROOM)).toBe(false);
    await fx.connector.disconnect();
  });

  it('MENTION RESOLUTION: member cache resolves usernames + full user ids', async () => {
    const fx = await connected();
    stubRooms(fx.http);
    await fx.connector.listChannels();
    const byHandle = await fx.connector.resolveMention({ username: 'bob' });
    expect(byHandle).toMatchObject({ platformUserId: '@bob:example.org', username: 'bob', displayName: 'Bob' });
    const byId = await fx.connector.resolveMention({ platformUserId: '@alice:example.org' });
    expect(byId).toMatchObject({ platformUserId: '@alice:example.org', username: 'alice' });
    expect(await fx.connector.resolveMention({ username: 'nobody' })).toBeNull();
    await fx.connector.disconnect();
  });

  it('fetchHistory pages GET /messages backwards with the end cursor', async () => {
    const fx = await connected();
    fx.http.route('GET', `/_matrix/client/v3/rooms/${ROOM_PATH}/messages`, (req) => {
      void req;
      return {
        json: {
          chunk: [
            { event_id: '$old1', type: 'm.room.message', sender: '@alice:example.org', origin_server_ts: T0 - 9000, state_key: null, content: { msgtype: 'm.text', body: 'older' }, redacts: null },
            { event_id: '$old2', type: 'm.room.message', sender: '@bob:example.org', origin_server_ts: T0 - 8000, state_key: null, content: { msgtype: 'm.text', body: 'newer' }, redacts: null },
            { event_id: '$old3', type: 'm.room.topic', sender: '@alice:example.org', origin_server_ts: T0 - 7000, state_key: '', content: { topic: 'x' }, redacts: null },
          ],
          end: 'tok-2',
        },
      };
    });
    const page = await fx.connector.fetchHistory(ROOM, { limit: 3 });
    expect(page.messages.map((m) => [m.id, m.text])).toEqual([['$old1', 'older'], ['$old2', 'newer']]);
    expect(page.cursor).toBe('tok-2');
    expect(page.hasMore).toBe(true);
    const recorded = fx.http.recorded('GET', `/_matrix/client/v3/rooms/${ROOM_PATH}/messages`);
    expect(recorded[0]!.query).toMatchObject({ limit: 3, dir: 'b' });
    await fx.connector.disconnect();
  });

  it('presence is out of scope and fails typed (capability false)', async () => {
    const fx = await connected();
    await expect(fx.connector.presence(['@bob:example.org'])).rejects.toThrow(ConnectorStateError);
    await fx.connector.disconnect();
  });

  it('factory + capabilities + metadata descriptor align', async () => {
    const fx = await connected();
    expect(fx.connector.metadata.platformId).toBe('matrix');
    expect(fx.connector.capabilities.maxMessageLength).toBe(32_768);
    expect(fx.connector.capabilities.reactions).toBe(true);
    expect(fx.connector.capabilities.presence).toBe(false);
    expect(fx.connector.metadata.features).toContain('no-e2ee');
    await fx.connector.disconnect();
  });
});
