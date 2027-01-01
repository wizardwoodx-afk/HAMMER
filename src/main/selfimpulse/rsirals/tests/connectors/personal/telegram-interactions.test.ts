/**
 * Telegram interactions + webhook + business + files (REQUIRED coverage):
 * inline-keyboard callback_query handling (answerCallbackQuery + handler
 * round-trip + inbound command message), business-mode messages on
 * business:* channels, chat_member → presence events and presence(),
 * the webhook-mode alternative (setWebhook with secret_token + receiver that
 * rejects bad secrets fail-closed), file downloads (getFile → binary fetch
 * through the download port), and polling resume with the offset cursor
 * after a scripted transport failure. Fully offline through injected
 * transports + the scripted PlatformClient.
 */
import { describe, expect, it } from 'vitest';
import { TelegramConnector } from '../../../src/connectors/personal/telegram/connector.js';
import { TelegramWebhookReceiver } from '../../../src/connectors/personal/telegram/webhook.js';
import type { PollFn } from '../../../src/connectors/core/connection/transports.js';
import { connectorHarness, flush, waitFor, FakePlatformClient, type ConnectorHarness } from './helpers.js';

const T0 = 1_700_000_000_000;
const SECRET = 'tg-secret-token-1';

/** Bot API ok envelope. */
function ok(result: unknown): Record<string, unknown> {
  return { ok: true, result };
}

/** A private-chat message shape. */
function message(messageId: number, text: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    message_id: messageId,
    date: Math.floor(T0 / 1000),
    chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' },
    from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
    text,
    ...overrides,
  };
}

/** One scripted poll round. */
interface Round {
  events: string[];
  cursor: string | null;
  error?: string;
}

/** A poll double: serves rounds in order, then idles empty. */
function scriptedPoll(rounds: readonly Round[]): { poll: PollFn; requests: Array<string | null> } {
  let i = 0;
  const requests: Array<string | null> = [];
  const poll: PollFn = async (cursor) => {
    requests.push(cursor);
    const round = i < rounds.length ? rounds[i] : { events: [], cursor: null as string | null };
    i++;
    if (round.error !== undefined && round.error !== null) throw new Error(round.error);
    return { events: round.events, cursor: round.cursor };
  };
  return { poll, requests };
}

interface TelegramFixture extends ConnectorHarness {
  connector: TelegramConnector;
  http: FakePlatformClient;
}

/** Build a polling-mode connector over an injected poll double + scripted HTTP. */
function telegramFixture(config: Record<string, unknown>, poll: PollFn, http?: FakePlatformClient): TelegramFixture {
  const client = http ?? new FakePlatformClient();
  client.stub('POST', '/getMe', ok({ id: 9001, is_bot: true, username: 'rsirals_bot', first_name: 'Rsirals' }));
  const base = connectorHarness('telegram', { botToken: '11:AAtelegr4m', ...config }, { http: client });
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http: client, clock: base.clock, poll } } };
  const connector = new TelegramConnector(ctx);
  return { ...base, ctx, connector, http: client };
}

describe('telegram callback queries (inline keyboards)', () => {
  it('answers the query, runs the handler and surfaces the tap as an inbound message', async () => {
    const update = {
      update_id: 201,
      callback_query: {
        id: 'cbq-1',
        from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
        data: 'approve:42',
        message: message(55, 'choose an option'),
      },
    };
    const { poll } = scriptedPoll([{ events: [JSON.stringify(update)], cursor: '202' }]);
    const fx = telegramFixture({}, poll);
    let answerCalls = 0;
    fx.http.route('POST', '/answerCallbackQuery', (req) => {
      answerCalls++;
      return { json: ok(true) };
    });
    const taps: Array<{ data: string; chatId: string; messageId: string }> = [];
    await fx.connector.connect();
    fx.connector.onCallbackQuery((query) => {
      taps.push({ data: query.data, chatId: query.chatId, messageId: query.messageId });
      return 'approved!';
    });
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    // handler saw the tap with the origin message + chat
    expect(taps).toEqual([{ data: 'approve:42', chatId: '501', messageId: '55' }]);
    // the tap became an inbound command message (parentId = origin message)
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.id).toBe('callback-cbq-1');
    expect(received.message.text).toBe('approve:42');
    expect(received.message.parentId).toBe('55');
    expect(received.message.author.platformUserId).toBe('42');
    // answerCallbackQuery ran bare (stop the spinner) + with the handler text
    const bodies = fx.http.bodies('POST', '/answerCallbackQuery') as Array<Record<string, unknown>>;
    expect(answerCalls).toBe(2);
    expect(bodies[0]).toEqual({ callback_query_id: 'cbq-1' });
    expect(bodies[1]).toEqual({ callback_query_id: 'cbq-1', text: 'approved!' });
    await fx.connector.disconnect();
  });

  it('callback queries without a registered handler still ACK and dispatch', async () => {
    const update = {
      update_id: 301,
      callback_query: {
        id: 'cbq-2',
        from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
        data: 'noop',
        message: message(60, 'pick'),
      },
    };
    const { poll } = scriptedPoll([{ events: [JSON.stringify(update)], cursor: '302' }]);
    const fx = telegramFixture({}, poll);
    fx.http.stub('POST', '/answerCallbackQuery', ok(true));
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    expect(fx.http.callCount('POST', '/answerCallbackQuery')).toBe(1);
    await fx.connector.disconnect();
  });
});

describe('telegram business messages + member presence', () => {
  it('business_message maps onto a business:* channel with the connection id', async () => {
    const update = {
      update_id: 401,
      business_message: {
        ...message(71, 'customer asks'),
        business_connection_id: 'CONN-77',
      },
    };
    const { poll } = scriptedPoll([{ events: [JSON.stringify(update)], cursor: '402' }]);
    const fx = telegramFixture({}, poll);
    await fx.connector.connect();
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.channelId).toBe('business:CONN-77');
    expect(received.message.channelType).toBe('dm');
    expect(received.message.text).toBe('customer asks');
    await fx.connector.disconnect();
  });

  it('chat_member updates map to presence events and the presence() lookup', async () => {
    const joined = {
      update_id: 501,
      chat_member: {
        chat: { id: -1001234, type: 'supergroup', title: 'Dev Chat', username: 'devchat', first_name: null },
        from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
        date: Math.floor(T0 / 1000),
        old_chat_member: { status: 'left', user: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' } },
        new_chat_member: { status: 'member', user: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' } },
      },
    };
    const left = {
      update_id: 502,
      my_chat_member: {
        chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' },
        from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
        date: Math.floor(T0 / 1000),
        old_chat_member: { status: 'member', user: { id: 99, is_bot: false, username: 'bob', first_name: 'Bob' } },
        new_chat_member: { status: 'left', user: { id: 99, is_bot: false, username: 'bob', first_name: 'Bob' } },
      },
    };
    const { poll } = scriptedPoll([{ events: [JSON.stringify(joined), JSON.stringify(left)], cursor: '503' }]);
    const fx = telegramFixture({}, poll);
    await fx.connector.connect();
    await waitFor(() => fx.events.filter((e) => e.type === 'presence').length >= 2);
    const presenceEvents = fx.events.filter((e) => e.type === 'presence');
    expect(presenceEvents[0]).toMatchObject({ platform: 'telegram', userId: '42', status: 'online' });
    expect(presenceEvents[1]).toMatchObject({ platform: 'telegram', userId: '99', status: 'offline' });
    const presence = await fx.connector.presence(['42', '99', '77']);
    expect(presence.map((p) => [p.platformUserId, p.status])).toEqual(
      expect.arrayContaining([['42', 'online'], ['99', 'offline'], ['77', 'offline']]),
    );
    await fx.connector.disconnect();
  });
});

describe('telegram polling resume after a transport failure', () => {
  it('a failed poll keeps the cursor; the next round resumes from it (no duplicate dispatch)', async () => {
    const first = { update_id: 601, message: message(80, 'before the drop') };
    const second = { update_id: 603, message: message(81, 'after the resume') };
    const { poll, requests } = scriptedPoll([
      { events: [JSON.stringify(first)], cursor: '602' },
      { events: [], cursor: null, error: 'ECONNRESET' }, // transport drop
      { events: [JSON.stringify(second)], cursor: '604' },
    ]);
    const fx = telegramFixture({}, poll);
    await fx.connector.connect();
    await waitFor(() => fx.events.filter((e) => e.type === 'message.received').length >= 2);
    // the failing round resumed from the acknowledged cursor (602), not from null
    expect(requests[2]).toBe('602');
    expect(fx.connector.resumeCursor).toBe('604');
    const texts = fx.events.filter((e) => e.type === 'message.received').map((e) => (e.type === 'message.received' ? e.message.text : ''));
    expect(texts).toEqual(['before the drop', 'after the resume']);
    // the transport error degraded the connection but never killed it
    expect(['degraded', 'connected']).toContain(fx.connector.connectionState);
    await fx.connector.disconnect();
  });
});

describe('telegram webhook mode (setWebhook + secret-token receiver)', () => {
  function webhookFixture(http?: FakePlatformClient): TelegramFixture {
    const client = http ?? new FakePlatformClient();
    client.stub('POST', '/getMe', ok({ id: 9001, is_bot: true, username: 'rsirals_bot', first_name: 'Rsirals' }));
    client.stub('POST', '/setWebhook', ok(true));
    client.stub('POST', '/deleteWebhook', ok(true));
    const base = connectorHarness(
      'telegram',
      { botToken: '11:AAtelegr4m', mode: 'webhook', webhookUrl: 'https://bot.example/hook', webhookSecretToken: SECRET },
      { http: client },
    );
    const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http: client, clock: base.clock } } };
    const connector = new TelegramConnector(ctx);
    return { ...base, ctx, connector, http: client };
  }

  it('connect registers the webhook with the secret token + allowed updates', async () => {
    const fx = webhookFixture();
    await fx.connector.connect();
    expect(fx.http.bodies('POST', '/setWebhook')).toEqual([{
      url: 'https://bot.example/hook',
      allowed_updates: ['message', 'edited_message', 'business_message', 'callback_query', 'chat_member', 'my_chat_member'],
      secret_token: SECRET,
    }]);
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
    await fx.connector.disconnect(); // deleteWebhook on teardown
    expect(fx.http.callCount('POST', '/deleteWebhook')).toBe(1);
  });

  it('verified deliveries dispatch through the same update pipeline', async () => {
    const fx = webhookFixture();
    await fx.connector.connect();
    const receiver = fx.connector.webhookReceiver();
    if (receiver === null) throw new Error('webhook receiver missing');
    const body = JSON.stringify({ update_id: 701, message: message(90, 'via webhook') });
    const accepted = receiver.receive(body, { 'x-telegram-bot-api-secret-token': SECRET });
    expect(accepted).toBe(true);
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.text).toBe('via webhook');
    expect(receiver.stats()).toMatchObject({ received: 1, rejected: 0 });
    await fx.connector.disconnect();
  });

  it('tampered or missing secret tokens reject fail-closed (no dispatch, no crash)', async () => {
    const fx = webhookFixture();
    await fx.connector.connect();
    const receiver = fx.connector.webhookReceiver();
    if (receiver === null) throw new Error('webhook receiver missing');
    const body = JSON.stringify({ update_id: 702, message: message(91, 'forged') });
    expect(receiver.receive(body, { 'x-telegram-bot-api-secret-token': 'wrong-secret' })).toBe(false);
    expect(receiver.receive(body, {})).toBe(false);
    await flush(2);
    expect(fx.events.filter((e) => e.type === 'message.received')).toHaveLength(0);
    expect(receiver.stats()).toMatchObject({ received: 0, rejected: 2 });
    await fx.connector.disconnect();
  });

  it('the standalone receiver also validates JSON bodies (non-JSON rejected)', () => {
    const frames: string[] = [];
    const receiver = new TelegramWebhookReceiver({
      secretToken: SECRET,
      clock: { now: () => T0 },
      onFrame: (frame) => frames.push(frame.data),
    });
    expect(receiver.receive('not json', { 'x-telegram-bot-api-secret-token': SECRET })).toBe(false);
    expect(receiver.receive(JSON.stringify({ ok: true }), { 'x-telegram-bot-api-secret-token': SECRET })).toBe(true);
    expect(frames).toEqual([JSON.stringify({ ok: true })]);
  });
});

describe('telegram file downloads (getFile → binary)', () => {
  it('resolves the file path, downloads through the port and classifies the mime type', async () => {
    const fx = telegramFixture({}, async () => ({ events: [], cursor: null }));
    fx.http.stub('POST', '/getFile', ok({ file_id: 'ph-big', file_unique_id: 'u1', file_path: 'photos/file_9.jpg', file_size: 900 }));
    const downloads: string[] = [];
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const ctx = { ...fx.ctx, config: { ...fx.ctx.config, transports: { ...fx.ctx.config['transports'] as Record<string, unknown>, http: fx.http, clock: fx.clock, download: (url: string) => { downloads.push(url); return Promise.resolve(bytes); } } } };
    const connector = new TelegramConnector(ctx);
    await connector.connect();
    const file = await connector.downloadFile('ph-big');
    expect(fx.http.bodies('POST', '/getFile')).toEqual([{ file_id: 'ph-big' }]);
    expect(downloads).toEqual([`https://api.telegram.org/file/bot11:AAtelegr4m/photos/file_9.jpg`]);
    expect(file).toEqual({ filename: 'file_9.jpg', mimeType: 'image/jpeg', bytes });
    await connector.disconnect();
  });

  it('files without a downloadable path fail with a typed state error', async () => {
    const fx = telegramFixture({}, async () => ({ events: [], cursor: null }));
    fx.http.stub('POST', '/getFile', ok({ file_id: 'ph-none', file_unique_id: 'u2', file_path: null, file_size: 900 }));
    await fx.connector.connect();
    await expect(fx.connector.downloadFile('ph-none')).rejects.toThrow(/no downloadable path/);
    await fx.connector.disconnect();
  });
});
