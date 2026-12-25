/**
 * WhatsApp message round-trip + status mapping (REQUIRED coverage): inbound
 * bridge messages (WhatsApp formatting → markdown, `@+phone` mentions, quoted
 * replies → parentId, group vs DM chat typing, media → attachments), outbound
 * text sends (markdown → `*bold*`-style formatting, mention rendering),
 * voice-note placeholder + media sends, typing via chat_presence, message_ack
 * status mapping (1/2/3 → sent/delivered/read), message_edit /
 * message_revoke feed events, chat enumeration and phone-number mention
 * resolution. Fully offline through injected transports + the scripted
 * PlatformClient.
 */
import { describe, expect, it } from 'vitest';
import { WhatsAppConnector, WHATSAPP_TOS_RISK_BANNER } from '../../../src/connectors/personal/whatsapp/connector.js';
import { ackToDelivery, whatsappMediaPayload } from '../../../src/connectors/personal/whatsapp/mapper.js';
import type { PollFn } from '../../../src/connectors/core/connection/transports.js';
import { ConnectorStateError } from '../../../src/connectors/core/errors/index.js';
import { connectorHarness, waitFor, FakePlatformClient, type ConnectorHarness } from './helpers.js';
import type { SendMessageInput } from '../../../src/connectors/core/schemas/message.js';

const T0 = 1_700_000_000_000;

/** A bridge message-event payload (whatsapp-web.js shape). */
function bridgeMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: { id: 'false_3EB0', serialized: 'false_447900161234@c.us_3EB0' },
    timestamp: T0,
    from: '447900161234@c.us',
    to: '447900000111@c.us',
    chatId: '447900161234@c.us',
    chat: { id: '447900161234@c.us', isGroup: false, name: 'Bobby', participantCount: null },
    contact: { id: '447900161234@c.us', name: 'Bobby', pushname: 'bobby', isMe: false },
    body: 'plain hello',
    hasMedia: false,
    media: null,
    quotedMessageId: null,
    mentions: [],
    isStatus: false,
    editTimestamp: null,
    ...overrides,
  };
}

/** A poll double serving rounds in order, then idling. */
function feedPoll(rounds: readonly string[][]): { poll: PollFn; count: () => number } {
  let i = 0;
  let calls = 0;
  const poll: PollFn = async () => {
    calls++;
    const events = i < rounds.length ? rounds[i]! : [];
    i++;
    return { events, cursor: i === 0 ? null : `c${i}` };
  };
  return { poll, count: () => calls };
}

/** One feed frame of the given kind. */
function frame(kind: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ kind, payload });
}

interface WhatsAppFixture extends ConnectorHarness {
  connector: WhatsAppConnector;
  http: FakePlatformClient;
}

/** Build a fully-linked WhatsAppConnector (authenticated bridge stubs + poll). */
function whatsappFixture(poll: PollFn, config: Record<string, unknown> = {}): WhatsAppFixture {
  const http = new FakePlatformClient();
  http.route('POST', '/pair/start', () => ({ json: { status: 'authenticated', session: 'sess-1' } }));
  http.route('POST', '/pair/confirm', () => ({ json: { account: { wid: '447900000111@c.us', pushname: 'Me', deviceLabel: null } } }));
  const base = connectorHarness('whatsapp', { qrRefreshMs: 20, ...config }, { http });
  const ctx = { ...base.ctx, config: { ...base.ctx.config, transports: { http, clock: base.clock, poll } } };
  const connector = new WhatsAppConnector(ctx);
  return { ...base, ctx, connector, http };
}

async function connected(poll: PollFn, config: Record<string, unknown> = {}): Promise<WhatsAppFixture> {
  const fx = whatsappFixture(poll, config);
  await fx.connector.connect();
  return fx;
}

function sendInput(overrides: Partial<SendMessageInput> = {}): SendMessageInput {
  return {
    channelId: '447900161234@c.us',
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

describe('whatsapp inbound mapping', () => {
  it('maps formatting, @phone mentions, quoted replies and media', async () => {
    const { poll } = feedPoll([[
      frame('message', bridgeMessage({
        body: '*bold* ~struck~ and @+15551234567 see [docs](https://x.dev)',
        quotedMessageId: 'false_3EB0_Q',
        mentions: ['15551234567@c.us'],
      })),
      frame('message', bridgeMessage({
        body: 'photo message',
        hasMedia: true,
        media: { type: 'image', mimetype: 'image/jpeg', filename: 'pic.jpg', size: 4096, media_id: 'media-9', width: 640, height: 480, duration: null, thumbnail: null },
      })),
    ]]);
    const fx = await connected(poll);
    await waitFor(() => fx.events.filter((e) => e.type === 'message.received').length >= 2);
    const messages = fx.events.filter((e) => e.type === 'message.received').map((e) => (e.type === 'message.received' ? e.message : null));
    const first = messages[0]!;
    expect(first.platform).toBe('whatsapp');
    expect(first.channelType).toBe('dm'); // …@c.us DM chat
    expect(first.text).toContain('*bold*'); // WhatsApp formatting IS chat-markdown bold
    expect(first.text).toContain('@+15551234567');
    expect(first.parentId).toBe('false_3EB0_Q'); // quoted → parentId
    expect(first.author.platformUserId).toBe('447900161234@c.us');
    expect(first.author.username).toBe('bobby'); // pushname
    // @+phone mentions resolve onto the envelope
    expect(first.mentions.map((m) => m.platformUserId)).toContain('+15551234567');
    const second = messages[1]!;
    expect(second.attachments).toEqual([expect.objectContaining({ kind: 'image', filename: 'pic.jpg', mimeType: 'image/jpeg', uploadRef: 'media-9', width: 640, height: 480 })]);
    await fx.connector.disconnect();
  });

  it('group chats normalize to group-dm (@g.us ids)', async () => {
    const groupId = '12036302@g.us';
    const { poll } = feedPoll([[frame('message', bridgeMessage({
      chatId: groupId,
      chat: { id: groupId, isGroup: true, name: 'Family', participantCount: 7 },
      body: 'group hello',
    }))]]);
    const fx = await connected(poll);
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.channelType).toBe('group-dm');
    expect(received.message.channelId).toBe(groupId);
    await fx.connector.disconnect();
  });

  it('self-echo (messages from the linked account) is flagged', async () => {
    const { poll } = feedPoll([[frame('message', bridgeMessage({
      from: '447900000111@c.us',
      contact: { id: '447900000111@c.us', name: 'Me', pushname: 'Me', isMe: true },
      body: 'sent from my other device',
    }))]]);
    const fx = await connected(poll);
    await waitFor(() => fx.events.some((e) => e.type === 'message.received'));
    const received = fx.events.find((e) => e.type === 'message.received');
    if (received?.type !== 'message.received') throw new Error('message.received missing');
    expect(received.message.author.isSelf).toBe(true);
    await fx.connector.disconnect();
  });
});

describe('whatsapp outbound sends', () => {
  function stubSend(http: FakePlatformClient): void {
    let n = 0;
    // the bridge API percent-encodes the @ in chat ids
    http.route('POST', '/chats/447900161234%40c.us/messages', () => {
      n++;
      return { json: { id: `out-${n}`, chatId: '447900161234@c.us', timestamp: T0 + n } };
    });
  }

  it('converts markdown to WhatsApp formatting and renders @phone mentions', async () => {
    const { poll } = feedPoll([[]]);
    const fx = await connected(poll);
    stubSend(fx.http);
    await fx.connector.sendMessage(sendInput({
      text: '**bold** and [docs](https://x.dev) — ping @+15551234567',
      mentions: [{ platformUserId: '+15551234567', username: '+15551234567', displayName: null, broadcast: false, channelId: null }],
    }));
    const bodies = fx.http.bodies('POST', '/chats/447900161234%40c.us/messages');
    // WhatsApp has no link markup: [label](url) flattens to "label — url"
    expect(bodies).toEqual([{ type: 'text', body: '*bold* and docs — https://x.dev — ping @+15551234567' }]);
    expect(fx.events.find((e) => e.type === 'message.sent')).toMatchObject({ message: { id: 'out-1' } });
    await fx.connector.disconnect();
  });

  it('sends a voice-note placeholder with the ptt media shape', async () => {
    const { poll } = feedPoll([[]]);
    const fx = await connected(poll);
    fx.http.route('POST', '/chats/447900161234%40c.us/media', () => ({ json: { id: 'voice-1', chatId: '447900161234@c.us', timestamp: T0 } }));
    const result = await fx.connector.sendVoiceNotePlaceholder('447900161234@c.us', 4200, 'transcript text');
    expect(result.messageId).toBe('voice-1');
    expect(fx.http.bodies('POST', '/chats/447900161234%40c.us/media')).toEqual([{
      type: 'ptt',
      base64: '',
      filename: 'voice-note-4200ms.opus',
      mimetype: 'audio/ogg; codecs=opus',
      caption: 'transcript text',
    }]);
    await fx.connector.disconnect();
  });

  it('media payloads classify kind → bridge media type (documents default)', async () => {
    expect(whatsappMediaPayload({ kind: 'image', filename: 'a.png', mimeType: 'image/png', uploadRef: null })).toMatchObject({ type: 'image', base64: '' });
    expect(whatsappMediaPayload({ kind: 'link-preview', filename: 'x', mimeType: 'text/html', uploadRef: null })).toMatchObject({ type: 'document' });
    const { poll } = feedPoll([[]]);
    const fx = await connected(poll);
    fx.http.route('POST', '/chats/447900161234%40c.us/media', () => ({ json: { id: 'img-1', chatId: '447900161234@c.us', timestamp: T0 } }));
    const result = await fx.connector.sendMediaMessage('447900161234@c.us', { kind: 'image', base64: 'aGk=', filename: 'pic.png', mimeType: 'image/png' }, 'caption!');
    expect(result.messageId).toBe('img-1');
    expect(fx.http.bodies('POST', '/chats/447900161234%40c.us/media')).toEqual([{
      type: 'image', base64: 'aGk=', filename: 'pic.png', mimetype: 'image/png', caption: 'caption!',
    }]);
    await fx.connector.disconnect();
  });

  it('typing toggles chat_presence (typing ↔ paused)', async () => {
    const { poll } = feedPoll([[]]);
    const fx = await connected(poll);
    fx.http.stub('POST', '/chats/447900161234%40c.us/presence', {});
    await fx.connector.setTyping('447900161234@c.us');
    await fx.connector.setTyping('447900161234@c.us', null, 0); // 0ms → paused
    expect(fx.http.bodies('POST', '/chats/447900161234%40c.us/presence')).toEqual([{ presence: 'typing' }, { presence: 'paused' }]);
    await fx.connector.disconnect();
  });

  it('outbound edits/deletes/reactions are unsupported and fail typed (bridge limits)', async () => {
    const { poll } = feedPoll([[]]);
    const fx = await connected(poll);
    await expect(fx.connector.editMessage({ channelId: 'c', messageId: 'm', threadId: null, parentId: null }, 'x')).rejects.toThrow(ConnectorStateError);
    await expect(fx.connector.deleteMessage({ channelId: 'c', messageId: 'm', threadId: null, parentId: null })).rejects.toThrow(ConnectorStateError);
    await expect(fx.connector.addReaction({ channelId: 'c', messageId: 'm', emoji: '👍', threadId: null, parentId: null })).rejects.toThrow(ConnectorStateError);
    await expect(fx.connector.fetchHistory('c')).rejects.toThrow(ConnectorStateError);
    await fx.connector.disconnect();
  });
});

describe('whatsapp feed events: acks, edits, revokes, presence', () => {
  it('message_ack levels map to sent/delivered/read and never crash the feed', async () => {
    const { poll } = feedPoll([[
      frame('message_ack', { id: 'out-1', chatId: '447900161234@c.us', ack: 1, at: T0 }),
      frame('message_ack', { id: 'out-1', chatId: '447900161234@c.us', ack: 2, at: T0 + 1000 }),
      frame('message_ack', { id: 'out-1', chatId: '447900161234@c.us', ack: 3, at: T0 + 2000 }),
    ]]);
    const fx = await connected(poll);
    await waitFor(() => fx.http.callCount('POST', '/pair/confirm') >= 1 && poll !== null);
    await fx.connector.updateDeliveryStatus('447900161234@c.us', 'out-1', 'sent', T0);
    await new Promise((resolve) => setTimeout(resolve, 5)); // feed drains the acks
    expect(['connected', 'degraded']).toContain(fx.connector.connectionState);
    await fx.connector.disconnect();
  });

  it('ackToDelivery maps the whatsapp-web.js levels exactly', () => {
    expect(ackToDelivery(1)).toBe('sent');
    expect(ackToDelivery(2)).toBe('delivered');
    expect(ackToDelivery(3)).toBe('read');
  });

  it('message_edit and message_revoke map to edited/deleted events', async () => {
    const { poll } = feedPoll([[
      frame('message_edit', { id: 'false_3EB0', chatId: '447900161234@c.us', newBody: 'edited body', editTimestamp: T0 + 5000 }),
      frame('message_revoke', { id: 'false_3EB0', chatId: '447900161234@c.us', body: 'message deleted', after: true, at: T0 + 9000 }),
    ]]);
    const fx = await connected(poll);
    await waitFor(() => fx.events.some((e) => e.type === 'message.deleted'));
    expect(fx.events.find((e) => e.type === 'message.edited')).toMatchObject({ messageId: 'false_3EB0', newText: 'edited body' });
    expect(fx.events.find((e) => e.type === 'message.deleted')).toMatchObject({ messageId: 'false_3EB0', deletedAt: T0 + 9000 });
    await fx.connector.disconnect();
  });

  it('chat_presence typing + recording map to typing events and presence lookups', async () => {
    const { poll } = feedPoll([[
      frame('chat_presence', { chatId: '447900161234@c.us', userId: '447900161234@c.us', presence: 'typing', at: T0 }),
      frame('chat_presence', { chatId: '447900161234@c.us', userId: '447900161234@c.us', presence: 'recording', at: T0 + 1000 }),
      frame('chat_presence', { chatId: '447900161234@c.us', userId: '447900161234@c.us', presence: 'available', at: T0 + 2000 }),
    ]]);
    const fx = await connected(poll);
    await waitFor(() => fx.events.filter((e) => e.type === 'typing').length >= 2);
    const typing = fx.events.filter((e) => e.type === 'typing');
    expect(typing[0]).toMatchObject({ platform: 'whatsapp', channelId: '447900161234@c.us', userId: '447900161234@c.us' });
    const presence = await fx.connector.presence(['447900161234@c.us']);
    expect(presence[0]).toMatchObject({ platformUserId: '447900161234@c.us', status: 'online' }); // available
    await fx.connector.disconnect();
  });

  it('malformed feed frames degrade without crashing', async () => {
    const { poll } = feedPoll([[JSON.stringify({ kind: 'message', payload: { id: 'x' } }), 'not-json{']]);
    const fx = await connected(poll);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(fx.connector.connectionState === 'degraded' || fx.connector.connectionState === 'connected').toBe(true);
    expect(fx.events.filter((e) => e.type === 'message.received')).toHaveLength(0);
    await fx.connector.disconnect();
  });
});

describe('whatsapp enumeration + mention resolution + descriptor', () => {
  it('lists chats with group/DM typing and member counts', async () => {
    const { poll } = feedPoll([[]]);
    const fx = await connected(poll);
    fx.http.stub('GET', '/chats', [
      { id: '12036302@g.us', isGroup: true, name: 'Family', participantCount: 7 },
      { id: '447900161234@c.us', isGroup: false, name: 'Bobby', participantCount: null },
    ]);
    const channels = await fx.connector.listChannels();
    expect(channels).toEqual([
      { id: '12036302@g.us', name: 'Family', type: 'group-dm', parentId: null, topic: null, memberCount: 7, isPrivate: false, lastActiveAt: null },
      { id: '447900161234@c.us', name: 'Bobby', type: 'dm', parentId: null, topic: null, memberCount: null, isPrivate: true, lastActiveAt: null },
    ]);
    await fx.connector.disconnect();
  });

  it('MENTION RESOLUTION: @+phone → chat id; malformed numbers miss', async () => {
    const { poll } = feedPoll([[]]);
    const fx = await connected(poll);
    const hit = await fx.connector.resolveMention({ username: '@+15551234567' });
    expect(hit).toMatchObject({ platformUserId: '+15551234567@c.us', username: '+15551234567' });
    expect(await fx.connector.resolveMention({ platformUserId: '+15551234567' })).toMatchObject({ platformUserId: '+15551234567@c.us' });
    expect(await fx.connector.resolveMention({ username: 'not-a-phone' })).toBeNull();
    await fx.connector.disconnect();
  });

  it('the descriptor carries the ToS-risk banner for the UI', () => {
    expect(WHATSAPP_TOS_RISK_BANNER).toMatch(/^ToS-risk:/);
    const { poll } = feedPoll([[]]);
    const fx = whatsappFixture(poll);
    expect(fx.connector.metadata.features).toContain('tos-risk:unofficial-bridge');
    expect(fx.connector.metadata.description).toContain('ToS-risk');
  });
});
