/**
 * WhatsApp bridge payload schemas (personal connector): Zod validation for
 * the whatsapp-web.js-style event feed (message, message_ack, message_edit,
 * message_revoke, group updates, chat_presence, typing) and the pairing /
 * session lifecycle events (qr, authenticated, ready, invalidated, conflict)
 * surfaced by the local WhatsApp Web bridge. Field names mirror the
 * whatsapp-web.js event payloads so raw JSON maps 1:1.
 */
import { z } from 'zod';

/** Chat object (`...@c.us` DM, `...@g.us` group). */
export const WhatsAppChatSchema = z.object({
  id: z.string().min(1),
  isGroup: z.boolean().default(false),
  name: z.string().nullable().default(null),
  /** Group participant count when isGroup. */
  participantCount: z.number().int().nonnegative().nullable().default(null),
});

/** Contact (message sender). */
export const WhatsAppContactSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullable().default(null),
  pushname: z.string().nullable().default(null),
  isMe: z.boolean().default(false),
});

/** Media payload attached to a message. */
export const WhatsAppMediaSchema = z.object({
  type: z.enum(['image', 'video', 'audio', 'sticker', 'document', 'ptt']),
  mimetype: z.string().nullable().default(null),
  filename: z.string().nullable().default(null),
  size: z.number().int().nonnegative().nullable().default(null),
  /** Bridge-side media handle (uploadRef on the normalized attachment). */
  media_id: z.string().nullable().default(null),
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
  duration: z.number().int().positive().nullable().default(null),
  thumbnail: z.string().nullable().default(null),
});

/** message event payload. */
export const WhatsAppMessageEventSchema = z.object({
  id: z.object({ id: z.string().min(1), serialized: z.string().min(1) }),
  timestamp: z.number().int().nonnegative(),
  from: z.string().min(1),
  to: z.string().min(1),
  /** chat the message belongs to (DM peer or group id). */
  chatId: z.string().min(1),
  chat: WhatsAppChatSchema,
  contact: WhatsAppContactSchema,
  body: z.string().default(''),
  hasMedia: z.boolean().default(false),
  media: WhatsAppMediaSchema.nullable().default(null),
  /** Quote/reply target serialized id. */
  quotedMessageId: z.string().nullable().default(null),
  mentions: z.array(z.string()).default([]),
  isStatus: z.boolean().default(false),
  editTimestamp: z.number().int().nonnegative().nullable().default(null),
});

/** message_ack event: 1=sent 2=delivered 3=read (whatsapp-web.js ack levels). */
export const WhatsAppAckEventSchema = z.object({
  id: z.string().min(1),
  chatId: z.string().min(1),
  ack: z.number().int().min(1).max(3),
  at: z.number().int().nonnegative().nullable().default(null),
});

/** message_edit event. */
export const WhatsAppEditEventSchema = z.object({
  id: z.string().min(1),
  chatId: z.string().min(1),
  newBody: z.string().default(''),
  editTimestamp: z.number().int().nonnegative(),
});

/** message_revoke event (everyone = for everyone, me = for me only). */
export const WhatsAppRevokeEventSchema = z.object({
  id: z.string().min(1),
  chatId: z.string().min(1),
  /** Replaced tombstone body. */
  body: z.string().default(''),
  after: z.boolean().default(true),
  at: z.number().int().nonnegative(),
});

/** chat_presence / typing event (chatId + presence + sender). */
export const WhatsAppPresenceEventSchema = z.object({
  chatId: z.string().min(1),
  userId: z.string().min(1),
  presence: z.enum(['typing', 'recording', 'paused', 'available', 'unavailable']),
  at: z.number().int().nonnegative(),
});

/** The connected account (multi-device model: me = the linked device). */
export const WhatsAppAccountSchema = z.object({
  wid: z.string().min(1),
  pushname: z.string().nullable().default(null),
  /** Multi-device linked device label. */
  deviceLabel: z.string().nullable().default(null),
});
export type WhatsAppAccount = z.infer<typeof WhatsAppAccountSchema>;

/** One pairing / session lifecycle event on the bridge feed. */
export const WhatsAppSessionEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('qr'),
    qr: z.string().min(1),
    attempt: z.number().int().positive(),
    expiresAt: z.number().int().positive(),
  }),
  z.object({ kind: z.literal('authenticated'), session: z.string().min(1), account: WhatsAppAccountSchema }),
  z.object({ kind: z.literal('ready'), account: WhatsAppAccountSchema }),
  z.object({ kind: z.literal('pairing.invalidated'), reason: z.string().default('session_expired') }),
  z.object({ kind: z.literal('pairing.conflict'), deviceLabel: z.string().nullable().default(null) }),
  z.object({ kind: z.literal('disconnected'), reason: z.string().default('unknown') }),
]);

/** One message-channel event on the bridge feed. */
export const WhatsAppFeedEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), payload: WhatsAppMessageEventSchema }),
  z.object({ kind: z.literal('message_ack'), payload: WhatsAppAckEventSchema }),
  z.object({ kind: z.literal('message_edit'), payload: WhatsAppEditEventSchema }),
  z.object({ kind: z.literal('message_revoke'), payload: WhatsAppRevokeEventSchema }),
  z.object({ kind: z.literal('chat_presence'), payload: WhatsAppPresenceEventSchema }),
]);
export type WhatsAppFeedEvent = z.infer<typeof WhatsAppFeedEventSchema>;
export type WhatsAppMessageEvent = z.infer<typeof WhatsAppMessageEventSchema>;
export type WhatsAppAckEvent = z.infer<typeof WhatsAppAckEventSchema>;
export type WhatsAppEditEvent = z.infer<typeof WhatsAppEditEventSchema>;
export type WhatsAppRevokeEvent = z.infer<typeof WhatsAppRevokeEventSchema>;
export type WhatsAppPresenceEvent = z.infer<typeof WhatsAppPresenceEventSchema>;
export type WhatsAppSessionEvent = z.infer<typeof WhatsAppSessionEventSchema>;

/** Connector configuration. */
export const WhatsAppConnectorConfigSchema = z.object({
  /** Local bridge base (whatsapp-web bridge service). */
  bridgeBase: z.string().default('http://127.0.0.1:8225'),
  /** Persisted session credentials (opaque base64; never logged). */
  storedSession: z.string().nullable().default(null),
  /** QR refresh interval (ms, default 20s — WhatsApp rotates QR ~45s). */
  qrRefreshMs: z.number().int().positive().default(20_000),
  /** Message length cap (WhatsApp ~65k; chunking rarely fires). */
  maxMessageLength: z.number().int().positive().default(65_536),
  /** Idle delay between empty feed polls. */
  idleDelayMs: z.number().int().positive().default(1000),
});
export type WhatsAppConnectorConfig = z.infer<typeof WhatsAppConnectorConfigSchema>;
