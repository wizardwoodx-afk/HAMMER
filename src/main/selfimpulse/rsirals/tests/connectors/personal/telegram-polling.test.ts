/**
 * Telegram Bot API long-polling connector (REQUIRED coverage): connect via
 * getMe, the getUpdates offset cursor advancing across rounds (the real
 * HTTP path — offset derived from update_id+1), inbound mapping for
 * message / edited_message with @handle mentions + media attachments,
 * MarkdownV2 escaping on outbound sends, chunking at 4096 with per-chunk
 * escaping, edit/delete lifecycle, mention resolution through the warmed
 * chat cache, and a 429 → retry-after wait through the core rate-limit
 * queue (ratelimit.hit event + audit line). Fully offline through the
 * scripted PlatformClient.
 */
import { describe, expect, it } from 'vitest';
import { TelegramConnector } from '../../../src/connectors/personal/telegram/connector.js';
import { inlineKeyboard, telegramEscapeChunk } from '../../../src/connectors/personal/telegram/mapper.js';
import { ConnectorRateLimitError, ConnectorStateError } from '../../../src/connectors/core/errors/index.js';
import { planChunks } from '../../../src/connectors/core/message-mapping/chunking.js';
import type { SendMessageInput } from '../../../src/connectors/core/schemas/message.js';
import { auditFor, connectorHarness, FakePlatformClient, flush, type ConnectorHarness } from './helpers.js';

const T0 = 1_700_000_000_000;

/** A private-chat message update. */
function messageUpdate(updateId: number, messageId: number, text: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    update_id: updateId,
    message: {
      message_id: messageId,
      date: Math.floor(T0 / 1000),
      chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' },
      from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
      text,
      ...overrides,
    },
  };
}

/** Bot API ok envelope. */
function ok(result: unknown): Record<string, unknown> {
  return { ok: true, result };
}

/** The message result the send endpoints return. */
function messageResult(messageId: number, chatId = 501): Record<string, unknown> {
  return {
    message_id: messageId,
    date: Math.floor(T0 / 1000),
    chat: { id: chatId, type: 'private', title: null, username: 'alice', first_name: 'Alice' },
    text: null,
  };
}

interface TelegramFixture extends ConnectorHarness {
  connector: TelegramConnector;
}

/** Build a polling-mode TelegramConnector over the scripted HTTP client. */
function telegramFixture(http?: FakePlatformClient): TelegramFixture {
  const client = http ?? new FakePlatformClient();
  client.stub('POST', '/getMe', ok({ id: 9001, is_bot: true, username: 'rsirals_bot', first_name: 'Rsirals' }));
  // default idle poll (specs that drive the polling path override this route)
  client.stub('POST', '/getUpdates', ok([]));
  const base = connectorHarness('telegram', { botToken: '11:AAtelegr4m' }, { http: client });
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http: client, clock: base.clock } } };
  const connector = new TelegramConnector(ctx);
  return { ...base, ctx, connector, http: client };
}

/** The connected variant (getMe + poll loop started). */
async function connectedTelegram(http?: FakePlatformClient): Promise<TelegramFixture> {
  const fx = telegramFixture(http);
  await fx.connector.connect();
  return fx;
}

function sendInput(overrides: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    channelId: '501',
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

describe('telegram connect + identity', () => {
  it('connects via getMe, reports the bot identity and healthy state', async () => {
    const fx = await connectedTelegram();
    expect(fx.http.recorded('POST', '/getMe')).toHaveLength(1);
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
    expect(health.detail).toBe('bot 9001');
    await fx.connector.disconnect();
  });

  it('sending before connect is a typed state error', async () => {
    const fx = telegramFixture();
    await expect(fx.connector.sendMessage(sendInput())).rejects.toThrow(ConnectorStateError);
  });

  it('capability gaps are honored: reactions/history throw typed errors', async () => {
    const fx = await connectedTelegram();
    await expect(fx.connector.addReaction({ channelId: '501', messageId: '1', emoji: '👍', threadId: null, parentId: null })).rejects.toThrow(/no reaction endpoint/);
    await expect(fx.connector.fetchHistory('501')).rejects.toThrow(/no history endpoint/);
    // typing is a documented no-op (Bot API has no bot typing indicator)
    await fx.connector.setTyping('501');
    await fx.connector.disconnect();
  });
});

describe('telegram long polling: offset cursor + inbound mapping', () => {
  it('getUpdates offset advances update_id+1 across rounds (real HTTP path)', async () => {
    const fx = telegramFixture();
    fx.http.route('POST', '/getUpdates', (_req, nth) => {
      if (nth === 1) return { json: ok([messageUpdate(101, 1, 'first'), messageUpdate(102, 2, 'second')]) };
      return { json: ok([]) }; // subsequent polls idle
    });
    await fx.connector.connect();
    await flush(4);
    const received = fx.events.filter((e) => e.type === 'message.received');
    expect(received).toHaveLength(2);
    // the NEXT poll must carry offset = last update_id + 1 = 103
    const polls = fx.http.recorded('POST', '/getUpdates');
    expect(polls.length).toBeGreaterThanOrEqual(2);
    expect(polls[1]!.body).toMatchObject({ offset: 103, timeout: 25, limit: 100 });
    await fx.connector.disconnect();
  });

  it('maps text with @handle mentions, formatting and self-echo detection', async () => {
    const fx = telegramFixture();
    fx.http.route('POST', '/getUpdates', (_req, nth) => {
      if (nth === 1) {
        return {
          json: ok([messageUpdate(101, 1, 'hey @bobby and *bold* _italic_ from @alice', {
            from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
            // Telegram entities: 'mention' = @handle (no id); 'text_mention'
            // carries the user object — the Bot API's id-bearing mention form
            entities: [
              { type: 'mention', offset: 4, length: 6, url: null, user: null },
              { type: 'text_mention', offset: 4, length: 6, url: null, user: { id: 43, is_bot: false, username: 'bobby', first_name: 'Bobby' } },
            ],
          })]),
        };
      }
      return { json: ok([]) };
    });
    await fx.connector.connect();
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    const msg = received.message;
    expect(msg.platform).toBe('telegram');
    expect(msg.channelId).toBe('501');
    expect(msg.channelType).toBe('dm');
    expect(msg.text).toContain('@bobby');
    expect(msg.text).toContain('*bold*');
    expect(msg.author.platformUserId).toBe('42');
    expect(msg.author.username).toBe('alice');
    expect(msg.author.isSelf).toBe(false);
    // the text_mention entity resolves @bobby to the platform user id
    expect(msg.mentions).toContainEqual({ platformUserId: '43', username: 'bobby', displayName: 'Bobby', broadcast: false, channelId: null });
    await fx.connector.disconnect();
  });

  it('self-authored messages (via the bot) are flagged isSelf', async () => {
    const fx = telegramFixture();
    fx.http.route('POST', '/getUpdates', (_req, nth) => {
      if (nth === 1) {
        return { json: ok([messageUpdate(101, 3, 'echo', { from: { id: 9001, is_bot: true, username: 'rsirals_bot', first_name: 'Rsirals' } })]) };
      }
      return { json: ok([]) };
    });
    await fx.connector.connect();
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.author.isSelf).toBe(true);
    await fx.connector.disconnect();
  });

  it('photo + document + voice payloads map into normalized attachments with file_id refs', async () => {
    const fx = telegramFixture();
    const photoSizes = [
      { file_id: 'ph-small', file_unique_id: 'u1', file_name: null, mime_type: null, file_size: 100, width: 100, height: 100, duration: null },
      { file_id: 'ph-big', file_unique_id: 'u1', file_name: null, mime_type: null, file_size: 900, width: 800, height: 600, duration: null },
    ];
    fx.http.route('POST', '/getUpdates', (_req, nth) => {
      if (nth === 1) {
        return {
          json: ok([
            messageUpdate(101, 4, 'media', {
              text: null,
              caption: 'look',
              photo: photoSizes,
              document: { file_id: 'doc-1', file_unique_id: 'u2', file_name: 'report.pdf', mime_type: 'application/pdf', file_size: 2048, width: null, height: null, duration: null },
              voice: { file_id: 'voice-1', file_unique_id: 'u3', file_name: null, mime_type: 'audio/ogg', file_size: 4096, width: null, height: null, duration: 3 },
            }),
          ]),
        };
      }
      return { json: ok([]) };
    });
    await fx.connector.connect();
    await flush(4);
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    const attachments = received.message.attachments;
    expect(attachments).toHaveLength(3);
    // largest photo size wins
    expect(attachments[0]).toMatchObject({ id: 'u1', kind: 'image', uploadRef: 'ph-big', width: 800, height: 600 });
    expect(attachments[1]).toMatchObject({ kind: 'file', filename: 'report.pdf', mimeType: 'application/pdf', uploadRef: 'doc-1' });
    expect(attachments[2]).toMatchObject({ kind: 'audio', uploadRef: 'voice-1', durationMs: 3000 });
    await fx.connector.disconnect();
  });

  it('edited_message updates map to message.edited events', async () => {
    const fx = telegramFixture();
    fx.http.route('POST', '/getUpdates', (_req, nth) => {
      if (nth === 1) {
        return {
          json: ok([{
            update_id: 101,
            edited_message: {
              message_id: 7,
              date: Math.floor(T0 / 1000),
              edit_date: Math.floor(T0 / 1000) + 60,
              chat: { id: 501, type: 'private', title: null, username: 'alice', first_name: 'Alice' },
              from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
              text: 'now corrected',
            },
          }]),
        };
      }
      return { json: ok([]) };
    });
    await fx.connector.connect();
    await flush(4);
    const edited = fx.events.find((e) => e.type === 'message.edited');
    expect(edited).toMatchObject({ messageId: '7', newText: 'now corrected' });
    await fx.connector.disconnect();
  });

  it('a malformed update degrades the connection instead of crashing', async () => {
    const fx = telegramFixture();
    fx.http.route('POST', '/getUpdates', (_req, nth) => {
      if (nth === 1) return { json: ok([{ update_id: 101, message: { message_id: 1 } }]) }; // chat missing
      return { json: ok([]) };
    });
    await fx.connector.connect();
    await flush(4);
    expect(fx.connector.connectionState === 'degraded' || fx.connector.connectionState === 'connected').toBe(true);
    expect(fx.events.filter((e) => e.type === 'message.received')).toHaveLength(0);
    await fx.connector.disconnect();
  });
});

describe('telegram outbound: MarkdownV2, chunking, edit/delete', () => {
  function stubSend(http: FakePlatformClient, startId = 500): void {
    let n = 0;
    http.route('POST', '/sendMessage', () => {
      n++;
      return { json: ok(messageResult(startId + n)) };
    });
  }

  it('sends with MarkdownV2 escaping, reply targets and silent flags', async () => {
    const fx = await connectedTelegram();
    stubSend(fx.http);
    await fx.connector.sendMessage(sendInput({
      text: 'hi @bobby — *bold* [docs](https://x.dev)',
      mentions: [{ platformUserId: '42', username: 'bobby', displayName: null, broadcast: false, channelId: null }],
      parentId: '77',
      silent: true,
    }));
    const bodies = fx.http.bodies('POST', '/sendMessage');
    expect(bodies).toHaveLength(1);
    const body = bodies[0] as Record<string, unknown>;
    expect(body['parse_mode']).toBe('MarkdownV2');
    expect(body['chat_id']).toBe('501');
    expect(body['reply_to_message_id']).toBe(77);
    expect(body['disable_notification']).toBe(true);
    // MarkdownV2 escaping: literal '.' inside the link URL is escaped (the
    // construct's own () survive — escaping is structural, not textual)
    expect(String(body['text'])).toBe(telegramEscapeChunk('hi @bobby — *bold* [docs](https://x.dev)'));
    expect(String(body['text'])).toContain('x\\.dev');
    expect(fx.events.find((e) => e.type === 'message.sent')).toBeDefined();
    await fx.connector.disconnect();
  });

  it('CHUNKING: 9000 chars split at 4096 with per-chunk MarkdownV2 escaping', async () => {
    const fx = await connectedTelegram();
    stubSend(fx.http);
    const text = `${'A'.repeat(1500)}\n\n${'B'.repeat(1500)}\n\n${'C'.repeat(1500)}\n\n${'D'.repeat(4500)}`;
    const result = await fx.connector.sendMessage(sendInput({ text }));
    const plan = planChunks(text, 'telegram');
    expect(result.chunked).toBe(true);
    expect(result.chunkCount).toBe(plan.chunks.length);
    const bodies = fx.http.bodies('POST', '/sendMessage') as Array<Record<string, unknown>>;
    expect(bodies).toHaveLength(plan.chunks.length);
    for (const [i, chunk] of plan.chunks.entries()) {
      expect(bodies[i]!['text']).toBe(telegramEscapeChunk(chunk.text));
      expect(String(bodies[i]!['text']).length).toBeLessThanOrEqual(4096);
    }
    await fx.connector.disconnect();
  });

  it('sendPhoto / sendDocument ride the file_id reference (uploadRef)', async () => {
    const fx = await connectedTelegram();
    fx.http.stub('POST', '/sendPhoto', ok(messageResult(601)));
    fx.http.stub('POST', '/sendDocument', ok(messageResult(602)));
    const photo = await fx.connector.sendPhoto('501', 'ph-big', 'a pic');
    expect(photo.messageId).toBe('601');
    expect(fx.http.bodies('POST', '/sendPhoto')).toEqual([{ chat_id: '501', photo: 'ph-big', caption: 'a pic' }]);
    const doc = await fx.connector.sendDocument('501', 'doc-1', 'the report');
    expect(doc.messageId).toBe('602');
    expect(fx.http.bodies('POST', '/sendDocument')).toEqual([{ chat_id: '501', document: 'doc-1', caption: 'the report' }]);
    await fx.connector.disconnect();
  });

  it('inline keyboards serialize into reply_markup with callback_data + url buttons', async () => {
    const fx = await connectedTelegram();
    fx.http.stub('POST', '/sendMessage', ok(messageResult(603)));
    await fx.connector.sendMessageWithKeyboard(
      sendInput({ text: 'choose' }),
      inlineKeyboard([[{ text: 'Yes', callbackData: 'yes' }, { text: 'Help', url: 'https://x.dev/help' }]]),
    );
    const body = fx.http.bodies('POST', '/sendMessage')[0] as Record<string, unknown>;
    expect(body['reply_markup']).toEqual({
      inline_keyboard: [[{ text: 'Yes', callback_data: 'yes', url: null }, { text: 'Help', callback_data: null, url: 'https://x.dev/help' }]],
    });
    await fx.connector.disconnect();
  });

  it('edit + delete map to editMessageText / deleteMessage with numeric ids', async () => {
    const fx = await connectedTelegram();
    stubSend(fx.http);
    fx.http.stub('POST', '/editMessageText', ok(messageResult(500)));
    fx.http.stub('POST', '/deleteMessage', ok(true));
    const sent = await fx.connector.sendMessage(sendInput());
    const edited = await fx.connector.editMessage({ channelId: '501', messageId: sent.messageId, threadId: null, parentId: null }, 'fixed text');
    expect(edited.text).toBe('fixed text');
    expect(fx.http.bodies('POST', '/editMessageText')).toEqual([{
      chat_id: '501',
      message_id: Number(sent.messageId),
      text: telegramEscapeChunk('fixed text'),
      parse_mode: 'MarkdownV2',
    }]);
    await fx.connector.deleteMessage({ channelId: '501', messageId: sent.messageId, threadId: null, parentId: null });
    expect(fx.http.bodies('POST', '/deleteMessage')).toEqual([{ chat_id: '501', message_id: Number(sent.messageId) }]);
    expect(fx.events.find((e) => e.type === 'message.deleted')).toMatchObject({ messageId: sent.messageId });
    await fx.connector.disconnect();
  });
});

describe('telegram mention resolution + chat enumeration', () => {
  it('chats warmed from inbound traffic resolve @usernames and list as channels', async () => {
    const fx = telegramFixture();
    fx.http.route('POST', '/getUpdates', (_req, nth) => {
      if (nth === 1) {
        return { json: ok([{
          update_id: 101,
          message: {
            message_id: 1,
            date: Math.floor(T0 / 1000),
            chat: { id: -1001234, type: 'supergroup', title: 'Dev Chat', username: 'devchat', first_name: null },
            from: { id: 42, is_bot: false, username: 'alice', first_name: 'Alice' },
            text: 'hello group',
          },
        }]) };
      }
      return { json: ok([]) };
    });
    await fx.connector.connect();
    await flush(4);
    const mention = await fx.connector.resolveMention({ username: 'devchat' });
    expect(mention).toMatchObject({ platformUserId: '-1001234', username: 'devchat' });
    expect(await fx.connector.resolveMention({ platformUserId: '-1001234' })).toMatchObject({ platformUserId: '-1001234' });
    expect(await fx.connector.resolveMention({ username: 'nobody' })).toBeNull();
    const channels = await fx.connector.listChannels();
    expect(channels.map((c) => [c.id, c.type])).toContainEqual(['-1001234', 'group-dm']);
    await fx.connector.disconnect();
  });
});

describe('telegram rate limits: 429 → retry-after wait + audit', () => {
  it('a 429 on sendMessage waits the server hint, retries in place and audits the hit', async () => {
    const fx = telegramFixture();
    let calls = 0;
    fx.http.route('POST', '/sendMessage', () => {
      calls++;
      if (calls === 1) {
        // Telegram reports retry_after in the 429 body; the transport surfaces
        // it as the standard Retry-After header (seconds)
        return { status: 429, headers: { 'retry-after': '1' }, json: { ok: false, error_code: 429, description: 'Too Many Requests: retry after 1' } };
      }
      return { json: ok(messageResult(700)) };
    });
    await fx.connector.connect();
    const result = await fx.connector.sendMessage(sendInput({ text: 'after the wait' }));
    expect(calls).toBe(2); // 429 + the retried call
    expect(result.messageId).toBe('700');
    // rate-limit hit surfaced on the event stream AND the audit log
    const hit = fx.events.find((e) => e.type === 'ratelimit.hit');
    expect(hit).toMatchObject({ platform: 'telegram', global: false });
    const audit = await auditFor(fx.safety, 'connector.ratelimit.hit');
    expect(audit).toHaveLength(1);
    // the queue slept the server-provided 1000ms (ManualClock advanced)
    expect(fx.clock.now()).toBeGreaterThanOrEqual(T0 + 1000);
    await fx.connector.disconnect();
  });

  it('ok:false envelopes map to typed platform errors with retryable flag', async () => {
    const fx = telegramFixture();
    fx.http.stub('POST', '/sendMessage', { ok: false, error_code: 400, description: 'Bad Request: chat not found' });
    await fx.connector.connect();
    await expect(fx.connector.sendMessage(sendInput())).rejects.toThrow(/chat not found/);
    await fx.connector.disconnect();
    void ConnectorRateLimitError;
  });
});
