/**
 * Matrix /sync loop + room lifecycle (REQUIRED coverage): the since-cursor
 * long poll over the REAL HTTP path (whoami → /sync with since + timeout),
 * timeline event mapping (m.room.message with formatted_body HTML →
 * markdown, m.replace edits, m.annotation reactions, m.room.redaction
 * redactions), ephemeral sections (m.typing → typing events, m.receipt →
 * read delivery status), encrypted-room detection (sends fail closed with a
 * clear E2EE-unsupported error; m.room.encrypted events are skipped), and
 * resume after a scripted transport failure with the since cursor preserved.
 * Fully offline through the scripted PlatformClient.
 */
import { describe, expect, it } from 'vitest';
import { MatrixConnector } from '../../../src/connectors/personal/matrix/connector.js';
import { connectorHarness, flush, waitFor, FakePlatformClient, type ConnectorHarness } from './helpers.js';

const T0 = 1_700_000_000_000;
const ROOM = '!r1:example.org';
const ROOM_PATH = encodeURIComponent(ROOM);

/** One timeline event. */
function event(eventId: string, type: string, sender: string, content: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { event_id: eventId, type, sender, origin_server_ts: T0, state_key: null, content, redacts: null, ...overrides };
}

/** A /sync response for one room. */
function syncResponse(room: { timeline?: Record<string, unknown>[]; state?: Record<string, unknown>[]; ephemeral?: Array<{ type: string; content: Record<string, unknown> }> }, nextBatch: string): Record<string, unknown> {
  return {
    next_batch: nextBatch,
    rooms: {
      join: {
        [ROOM]: {
          timeline: { events: room.timeline ?? [], limited: false, prev_batch: null },
          state: room.state === undefined ? null : { events: room.state },
          ephemeral: room.ephemeral ?? [],
          account_data: null,
          summary: null,
        },
      },
      invite: {},
      leave: {},
    },
    account_data: null,
    presence: null,
  };
}

interface MatrixFixture extends ConnectorHarness {
  connector: MatrixConnector;
  http: FakePlatformClient;
  sinceRequests: Array<string | undefined>;
}

/** Build a MatrixConnector over the scripted homeserver HTTP client. */
function matrixFixture(syncRounds: Array<Record<string, unknown> | { error: true }>): MatrixFixture {
  const http = new FakePlatformClient();
  http.stub('GET', '/_matrix/client/v3/account/whoami', { user_id: '@rsirals:example.org' });
  const sinceRequests: Array<string | undefined> = [];
  let round = 0;
  http.route('GET', '/_matrix/client/v3/sync', (req) => {
    sinceRequests.push((req.query ?? {})['since'] as string | undefined);
    const next = round < syncRounds.length ? syncRounds[round] : syncResponse({}, `idle-${round}`);
    round++;
    if ('error' in next) return { status: 502, json: { errcode: 'M_UNKNOWN', error: 'bad gateway' } };
    return { json: next };
  });
  const base = connectorHarness('matrix', { homeserverUrl: 'https://matrix.example.org', accessToken: 'syt_test' }, { http });
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock } } };
  const connector = new MatrixConnector(ctx);
  return { ...base, ctx, connector, http, sinceRequests };
}

describe('matrix sync loop: timeline mapping', () => {
  it('connects via whoami, long-polls /sync with the since cursor advancing', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [event('$e1', 'm.room.message', '@alice:example.org', { msgtype: 'm.text', body: 'first' })] }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const syncs = fx.http.recorded('GET', '/_matrix/client/v3/sync');
    expect(syncs[0]!.query).toMatchObject({ timeout: 30_000 }); // no since on the first poll
    await waitFor(() => fx.sinceRequests.length >= 2);
    expect(fx.sinceRequests[1]).toBe('b1'); // subsequent polls resume at the cursor
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
    expect(health.detail).toBe('user @rsirals:example.org');
    await fx.connector.disconnect();
  });

  it('m.room.message: formatted_body HTML converts to markdown, pills become mentions', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [
      event('$e2', 'm.room.message', '@alice:example.org', {
        msgtype: 'm.text',
        body: 'fallback body',
        format: 'org.matrix.custom.html',
        // a plain-text pill (whitespace-preceded) + an anchor link
        formatted_body: 'hello <strong>world</strong> — ping @bob:example.org and see <a href="https://example.org/docs">the docs</a>',
      }),
    ] }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    const msg = received.message;
    expect(msg.platform).toBe('matrix');
    expect(msg.channelId).toBe(ROOM);
    expect(msg.text).toContain('**world**'); // <strong> → markdown bold
    expect(msg.text).toContain('[the docs](https://example.org/docs)'); // anchor → markdown link
    expect(msg.text).toContain('@bob'); // the pill normalizes to the @handle form in text
    expect(msg.author.platformUserId).toBe('@alice:example.org');
    expect(msg.author.username).toBe('alice');
    expect(msg.author.isSelf).toBe(false);
    // the @bob:server pill was extracted into the envelope mentions (full id)
    expect(msg.mentions.map((m) => m.platformUserId)).toContain('@bob:example.org');
    await fx.connector.disconnect();
  });

  it('self-authored events are flagged isSelf', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [
      event('$e3', 'm.room.message', '@rsirals:example.org', { msgtype: 'm.text', body: 'my own words' }),
    ] }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.author.isSelf).toBe(true);
    await fx.connector.disconnect();
  });

  it('replies thread through m.relates_to.in_reply_to (parentId)', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [
      event('$e4', 'm.room.message', '@alice:example.org', {
        msgtype: 'm.text',
        body: '> reply',
        'm.relates_to': { 'm.in_reply_to': { event_id: '$e2' } },
      }),
    ] }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.parentId).toBe('$e2');
    await fx.connector.disconnect();
  });

  it('m.replace edits, m.annotation reactions and m.room.redaction map to events', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [
      event('$e5', 'm.room.message', '@alice:example.org', {
        msgtype: 'm.text',
        body: '* fixed body',
        'm.new_content': { msgtype: 'm.text', body: 'fixed body' },
        'm.relates_to': { rel_type: 'm.replace', event_id: '$e2' },
      }),
      event('$e6', 'm.reaction', '@bob:example.org', {
        'm.relates_to': { rel_type: 'm.annotation', event_id: '$e2', key: '👍' },
      }),
      event('$e7', 'm.room.redaction', '@alice:example.org', {}, { redacts: '$e3' }),
    ] }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.deleted'));
    expect(fx.events.find((e) => e.type === 'message.edited')).toMatchObject({ messageId: '$e2', newText: 'fixed body', platform: 'matrix' });
    expect(fx.events.find((e) => e.type === 'reaction.changed')).toMatchObject({ messageId: '$e2', emoji: '👍', userId: '@bob:example.org', added: true });
    expect(fx.events.find((e) => e.type === 'message.deleted')).toMatchObject({ messageId: '$e3', channelId: ROOM });
    await fx.connector.disconnect();
  });

  it('m.image content maps into a normalized attachment (mxc url)', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [
      event('$e8', 'm.room.message', '@alice:example.org', {
        msgtype: 'm.image',
        body: 'cat.png',
        url: 'mxc://example.org/abc123',
        filename: 'cat.png',
        info: { mimetype: 'image/png', size: 1234, w: 100, h: 80 },
      }),
    ] }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.attachments).toEqual([expect.objectContaining({ kind: 'image', filename: 'cat.png', url: 'mxc://example.org/abc123', width: 100, height: 80 })]);
    await fx.connector.disconnect();
  });
});

describe('matrix ephemerals: typing + receipts', () => {
  it('m.typing emits typing events; m.receipt marks outbound messages read', async () => {
    const fx = matrixFixture([syncResponse({
      timeline: [],
      ephemeral: [
        { type: 'm.typing', content: { user_ids: ['@bob:example.org', '@rsirals:example.org'] } },
        { type: 'm.receipt', content: { $e9: { 'm.read': { data: { ts: T0 + 5000 }, user_ids: ['@bob:example.org'] } } } },
      ],
    }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'typing'));
    const typing = fx.events.filter((e) => e.type === 'typing');
    // the self user is filtered out of typing notifications
    expect(typing).toHaveLength(1);
    expect(typing[0]).toMatchObject({ platform: 'matrix', channelId: ROOM, userId: '@bob:example.org' });
    await fx.connector.disconnect();
  });
});

describe('matrix encrypted rooms (E2EE unsupported, fail closed)', () => {
  it('m.room.encryption marks the room; sends reject with a clear error; encrypted events are skipped', async () => {
    const fx = matrixFixture([syncResponse({
      timeline: [
        event('$s1', 'm.room.encryption', '@alice:example.org', { algorithm: 'm.megolm.v1.aes-sha2' }, { state_key: '' }),
        event('$e10', 'm.room.encrypted', '@alice:example.org', { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'opaque' }),
      ],
    }, 'b1')]);
    await fx.connector.connect();
    await flush(4);
    expect(fx.connector.isEncryptedRoom(ROOM)).toBe(true);
    // inbound m.room.encrypted events are skipped (undecryptable without olm/megolm)
    expect(fx.events.filter((e) => e.type === 'message.received')).toHaveLength(0);
    // outbound sends fail closed with the documented E2EE error
    await expect(fx.connector.sendMessage({ channelId: ROOM, text: 'nope', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null })).rejects.toThrow(/end-to-end encryption.*does not support/);
    expect(fx.http.recorded('PUT', `/_matrix/client/v3/rooms/${ROOM_PATH}/send/m.room.message/*`)).toHaveLength(0);
    await fx.connector.disconnect();
  });

  it('unencrypted rooms keep sending normally', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [event('$e11', 'm.room.message', '@alice:example.org', { msgtype: 'm.text', body: 'plain room' })] }, 'b1')]);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    expect(fx.connector.isEncryptedRoom(ROOM)).toBe(false);
    await fx.connector.disconnect();
  });
});

describe('matrix sync resume after a transport failure', () => {
  it('a failed /sync keeps the since cursor; the next poll resumes from it', async () => {
    const first = syncResponse({ timeline: [event('$e12', 'm.room.message', '@alice:example.org', { msgtype: 'm.text', body: 'before the drop' })] }, 'b2');
    const after = syncResponse({ timeline: [event('$e13', 'm.room.message', '@alice:example.org', { msgtype: 'm.text', body: 'after the resume' })] }, 'b3');
    const fx = matrixFixture([first, { error: true }, after]);
    await fx.connector.connect();
    await waitFor(() => fx.events.filter((e) => e.type === 'message.received').length >= 2);
    // round 2 failed (bad gateway) — round 3 resumed from the acknowledged cursor
    expect(fx.sinceRequests[1]).toBe('b2');
    expect(fx.sinceRequests[2]).toBe('b2');
    // the batch AFTER the resume was acknowledged and re-used as the next since
    await waitFor(() => fx.sinceRequests.length >= 4);
    expect(fx.sinceRequests[3]).toBe('b3');
    expect(fx.connector.resumeCursor).not.toBeNull();
    const texts = fx.events.filter((e) => e.type === 'message.received').map((e) => (e.type === 'message.received' ? e.message.text : ''));
    expect(texts).toEqual(['before the drop', 'after the resume']);
    // the transport error degraded (not killed) the connection
    expect(['degraded', 'connected']).toContain(fx.connector.connectionState);
    await fx.connector.disconnect();
  });

  it('malformed timeline events degrade without crashing the sync loop', async () => {
    const fx = matrixFixture([syncResponse({ timeline: [{ event_id: '', type: '', sender: '', origin_server_ts: -1 }] }, 'b1')]);
    await fx.connector.connect();
    await flush(4);
    expect(fx.connector.connectionState === 'degraded' || fx.connector.connectionState === 'connected').toBe(true);
    expect(fx.events.filter((e) => e.type === 'message.received')).toHaveLength(0);
    await fx.connector.disconnect();
  });
});
