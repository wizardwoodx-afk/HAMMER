/**
 * WhatsApp message mapping (personal connector): bridge message / ack / edit /
 * revoke / presence payloads → NormalizedMessage + ConnectorEvents using the
 * core message-mapping engine — WhatsApp formatting conversion
 * (whatsappConverter), `@+phonenumber` mentions (whatsappMentionStrategy),
 * media mapping (mapWhatsAppAttachment), group-vs-DM chat typing, message
 * status (ack 1/2/3) → sent/delivered/read delivery mapping.
 */
import type { NormalizedMessage, SendMessageInput } from '../../core/schemas/message.js';
import { NormalizedMessageSchema, type DeliveryStatus } from '../../core/schemas/message.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { whatsappConverter } from '../../core/message-mapping/markdown.js';
import { mentionsToMarkdown, renderMentions, whatsappMentionStrategy } from '../../core/message-mapping/mentions.js';
import { mapWhatsAppAttachment } from '../../core/message-mapping/attachments.js';
import { markdownToBlocks } from '../../core/message-mapping/envelope.js';
import { applyDelete, applyEdit } from '../../core/message-mapping/edits.js';
import type { WhatsAppAckEvent, WhatsAppEditEvent, WhatsAppMessageEvent, WhatsAppPresenceEvent, WhatsAppRevokeEvent } from './schemas.js';
import { WhatsAppAckEventSchema, WhatsAppMessageEventSchema, WhatsAppRevokeEventSchema } from './schemas.js';

/** WhatsApp chat id → normalized ChannelType (…@g.us groups, …@c.us DMs). */
export function whatsappChatType(chatId: string, isGroup: boolean): 'group-dm' | 'dm' {
  if (isGroup || chatId.endsWith('@g.us')) return 'group-dm';
  return 'dm';
}

/** ack level → delivery status (whatsapp-web.js: 1=sent 2=delivered 3=read). */
export function ackToDelivery(ack: number): DeliveryStatus {
  if (ack >= 3) return 'read';
  if (ack === 2) return 'delivered';
  return 'sent';
}

/**
 * Inbound: bridge message → NormalizedMessage. `@+phone` mentions become
 * envelope mentions; the body converts WhatsApp formatting → markdown;
 * media payloads map via the core adapter; quoted ids → parentId.
 */
export function whatsappMessageToNormalized(event: WhatsAppMessageEvent, selfWid: string): NormalizedMessage {
  const { text, mentions } = mentionsToMarkdown(event.body, whatsappMentionStrategy);
  const markdown = whatsappConverter.toMarkdown(text);
  return NormalizedMessageSchema.parse({
    id: event.id.serialized,
    platform: 'whatsapp',
    channelId: event.chatId,
    channelType: whatsappChatType(event.chatId, event.chat.isGroup),
    threadId: null,
    parentId: event.quotedMessageId,
    author: {
      platformUserId: event.from,
      username: event.contact.pushname ?? event.contact.name,
      displayName: event.contact.name ?? event.contact.pushname,
      isBot: false,
      isSelf: event.from === selfWid || event.contact.isMe,
    },
    text: markdown,
    blocks: markdownToBlocks(markdown),
    attachments: event.hasMedia && event.media !== null ? [mapWhatsAppAttachment({ id: event.id.id, type: event.media.type, mime_type: event.media.mimetype ?? '', filename: event.media.filename ?? '', size: event.media.size ?? 0, media_id: event.media.media_id, width: event.media.width, height: event.media.height, thumbnail: event.media.thumbnail })] : [],
    mentions,
    reactions: [],
    createdAt: event.timestamp,
    editedAt: event.editTimestamp,
    deletedAt: null,
    delivery: { status: 'sent', at: event.timestamp, error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: event as unknown,
  });
}

/** Outbound: SendMessageInput → bridge text-send body. */
export function whatsappSendPayload(input: SendMessageInput): Record<string, unknown> {
  const rendered = renderMentions(input.text, input.mentions, whatsappMentionStrategy);
  const body = whatsappConverter.fromMarkdown(rendered);
  return { type: 'text', body };
}

/** Outbound: media upload body from attachment metadata. */
export function whatsappMediaPayload(attachment: { kind: string; filename: string; mimeType: string; uploadRef: string | null; base64?: string }): Record<string, unknown> {
  const type = attachment.kind === 'image' || attachment.kind === 'video' || attachment.kind === 'audio' ? attachment.kind : 'document';
  return {
    type,
    base64: attachment.base64 ?? '',
    filename: attachment.filename,
    mimetype: attachment.mimeType,
  };
}

/** message_edit event → the edit application (audit-friendly). */
export function applyWhatsAppEdit(message: NormalizedMessage, edit: WhatsAppEditEvent): ReturnType<typeof applyEdit> {
  return applyEdit(message, edit.newBody, edit.editTimestamp);
}

/** message_revoke event → the tombstone application. */
export function applyWhatsAppRevoke(message: NormalizedMessage, revoke: WhatsAppRevokeEvent): ReturnType<typeof applyDelete> {
  return applyDelete(message, revoke.at);
}

/** chat_presence payload → a typing ConnectorEvent's userId (helper). */
export function whatsappTypingUser(presence: WhatsAppPresenceEvent): { channelId: string; userId: string; isTyping: boolean } {
  return {
    channelId: presence.chatId,
    userId: presence.userId,
    isTyping: presence.presence === 'typing' || presence.presence === 'recording',
  };
}

/** Validate a raw message event (fail-closed inbound mapping). */
export function parseWhatsAppMessage(raw: unknown): WhatsAppMessageEvent {
  const parsed = WhatsAppMessageEventSchema.safeParse(raw);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('whatsapp', parsed.error);
  }
  return parsed.data;
}

/** Validate a raw ack event. */
export function parseWhatsAppAck(raw: unknown): WhatsAppAckEvent {
  const parsed = WhatsAppAckEventSchema.safeParse(raw);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('whatsapp', parsed.error);
  }
  return parsed.data;
}

/** Validate a raw revoke event. */
export function parseWhatsAppRevoke(raw: unknown): WhatsAppRevokeEvent {
  const parsed = WhatsAppRevokeEventSchema.safeParse(raw);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('whatsapp', parsed.error);
  }
  return parsed.data;
}
