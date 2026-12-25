/**
 * Telegram message mapping (personal connector): Update → NormalizedMessage
 * for message / edited_message / business_message, callback_query → an
 * inbound command message, chat_member → presence events; outbound
 * SendMessageInput → sendMessage body with MarkdownV2 escaping via the core
 * telegramMarkdownV2Converter and reply-markup (inline keyboard) mapping.
 */
import type { NormalizedMessage, SendMessageInput } from '../../core/schemas/message.js';
import { NormalizedMessageSchema, type NormalizedAttachment } from '../../core/schemas/message.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { telegramMarkdownV2Converter } from '../../core/message-mapping/markdown.js';
import { mentionsToMarkdown, renderMentions, telegramMentionStrategy } from '../../core/message-mapping/mentions.js';
import { mapTelegramAttachment } from '../../core/message-mapping/attachments.js';
import { markdownToBlocks } from '../../core/message-mapping/envelope.js';
import { applyEdit } from '../../core/message-mapping/edits.js';
import type {
  InlineKeyboardMarkup,
  TelegramCallbackQuery,
  TelegramChatMemberUpdated,
  TelegramMessage,
  TelegramUpdate,
} from './schemas.js';
import { TelegramUpdateSchema } from './schemas.js';

/** Chat type → normalized ChannelType. */
function chatTypeOf(chat: TelegramMessage['chat']): 'channel' | 'dm' | 'group-dm' {
  switch (chat.type) {
    case 'private':
      return 'dm';
    case 'group':
    case 'supergroup':
      return 'group-dm';
    case 'channel':
    default:
      return 'channel';
  }
}

/** Collect the media payloads of a message into normalized attachments. */
function telegramAttachmentsOf(message: TelegramMessage): NormalizedAttachment[] {
  const out: NormalizedAttachment[] = [];
  const largest = message.photo.length > 0 ? message.photo[message.photo.length - 1]! : null;
  if (largest !== null) {
    out.push(mapTelegramAttachment({ ...largest, _: 'photo', type: 'photo' }));
  }
  for (const doc of [message.document, message.audio, message.voice, message.video]) {
    if (doc !== null) {
      out.push(mapTelegramAttachment({ ...doc, type: 'document' }));
    }
  }
  return out;
}

/**
 * Inbound: a Telegram message → NormalizedMessage. Text (or caption) is plain
 * with MarkdownV2 entities carried separately; @handle mentions are extracted
 * into the envelope; photos/documents map through the core attachment adapter.
 */
export function telegramMessageToNormalized(
  message: TelegramMessage,
  selfBotId: number,
  channelOverride?: { channelId: string; kind: 'message' | 'edited_message' | 'business_message' },
): NormalizedMessage {
  const rawText = message.text ?? message.caption ?? '';
  const { text, mentions } = mentionsToMarkdown(rawText, telegramMentionStrategy);
  // `text_mention` entities carry the user object — the only place the Bot
  // API exposes a platform user id for a mention (@handles in text stay
  // handle-only; see core telegramMentionStrategy + extractMentions).
  for (const entity of message.entities) {
    if (entity.type !== 'text_mention' || entity.user === null) continue;
    const id = String(entity.user.id);
    if (mentions.some((m) => m.platformUserId === id)) continue;
    mentions.push({
      platformUserId: id,
      username: entity.user.username,
      displayName: entity.user.first_name,
      broadcast: false,
      channelId: null,
    });
  }
  const isSelf = message.from?.id === selfBotId;
  return NormalizedMessageSchema.parse({
    id: String(message.message_id),
    platform: 'telegram',
    channelId: channelOverride?.channelId ?? String(message.chat.id),
    channelType: chatTypeOf(message.chat),
    threadId: null,
    parentId: null,
    author: {
      platformUserId: message.from !== null ? String(message.from.id) : String(message.chat.id),
      username: message.from?.username ?? null,
      displayName: message.from?.first_name ?? message.chat.title ?? null,
      isBot: message.from?.is_bot ?? false,
      isSelf,
    },
    text,
    blocks: markdownToBlocks(text),
    attachments: telegramAttachmentsOf(message),
    mentions,
    reactions: [],
    createdAt: message.date * 1000,
    editedAt: message.edit_date !== null ? message.edit_date * 1000 : null,
    deletedAt: null,
    delivery: { status: 'sent', at: message.date * 1000, error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: message as unknown,
  });
}

/**
 * callback_query → an inbound "command" message: text = callback data, so
 * the agent's tool loop sees button taps as requests; the original query
 * stays in `raw`.
 */
export function telegramCallbackToNormalized(query: TelegramCallbackQuery, at: number): NormalizedMessage {
  const origin = query.message;
  return NormalizedMessageSchema.parse({
    id: `callback-${query.id}`,
    platform: 'telegram',
    channelId: origin !== null ? String(origin.chat.id) : 'unknown',
    channelType: origin !== null ? chatTypeOf(origin.chat) : 'channel',
    threadId: null,
    parentId: origin !== null ? String(origin.message_id) : null,
    author: {
      platformUserId: String(query.from.id),
      username: query.from.username,
      displayName: query.from.first_name,
      isBot: query.from.is_bot,
      isSelf: false,
    },
    text: query.data ?? '(button tapped)',
    blocks: [],
    attachments: [],
    mentions: [],
    reactions: [],
    createdAt: at,
    editedAt: null,
    deletedAt: null,
    delivery: { status: 'sent', at, error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: query as unknown,
  });
}

/** chat_member status → presence status. */
export function telegramMemberStatusToPresence(
  member: TelegramChatMemberUpdated,
): { userId: string; status: 'online' | 'offline' } {
  const active = ['creator', 'administrator', 'member', 'restricted'];
  return {
    userId: String(member.new_chat_member.user.id),
    status: active.includes(member.new_chat_member.status) ? 'online' : 'offline',
  };
}

/** Outbound: SendMessageInput (markdown) → sendMessage body fields. */
export function telegramSendPayload(input: SendMessageInput): { text: string; replyToMessageId: number | null } {
  const rendered = renderMentions(input.text, input.mentions, telegramMentionStrategy);
  // MarkdownV2 escaping lengthens text — the connector chunks BEFORE calling
  // this (chunk markdown first, escape per chunk).
  const markdownV2 = telegramMarkdownV2Converter.fromMarkdown(rendered);
  const replyTo = input.parentId !== null ? Number(input.parentId) : null;
  return { text: markdownV2, replyToMessageId: replyTo !== null && Number.isFinite(replyTo) ? replyTo : null };
}

/** Escape one markdown chunk into MarkdownV2 (per-chunk after chunking). */
export function telegramEscapeChunk(markdown: string): string {
  return telegramMarkdownV2Converter.fromMarkdown(markdown);
}

/** Build an inline keyboard markup from a rows-of-buttons description. */
export function inlineKeyboard(rows: ReadonlyArray<ReadonlyArray<{ text: string; callbackData?: string; url?: string }>>): InlineKeyboardMarkup {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((button) => ({
        text: button.text,
        callback_data: button.callbackData ?? null,
        url: button.url ?? null,
      })),
    ),
  };
}

/** Validate a raw Update (fail-closed inbound mapping). */
export function parseTelegramUpdate(raw: unknown): TelegramUpdate {
  const parsed = TelegramUpdateSchema.safeParse(raw);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('telegram', parsed.error);
  }
  return parsed.data;
}

/** Apply an edited_message edit immutably (audit-friendly). */
export function applyTelegramEdit(message: NormalizedMessage, newText: string, at: number): ReturnType<typeof applyEdit> {
  return applyEdit(message, newText, at);
}
