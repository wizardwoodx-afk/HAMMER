/**
 * Zod schemas for the unified message envelope. `NormalizedMessage` is THE
 * interchange format between platform connectors and the agent: every inbound
 * platform payload maps into it (message-mapping/) and every outbound agent
 * message is rendered from it. Rich blocks, attachments, mentions, threads,
 * reactions, edit/delete and delivery status all live here so downstream
 * consumers never see platform-specific shapes.
 */
import { z } from 'zod';
import { ConnectorValidationError } from '../errors/index.js';

/** Channel (conversation) kinds across platforms. */
export const ChannelTypeSchema = z.enum(['channel', 'dm', 'group-dm', 'thread']);
export type ChannelType = z.infer<typeof ChannelTypeSchema>;

/** Author identity normalized from platform user objects. */
export const MessageAuthorSchema = z.object({
  /** Stable platform-side user id (Slack U..., Discord snowflake, phone...). */
  platformUserId: z.string().min(1),
  /** @handle without the @ (nullable when the platform hides handles). */
  username: z.string().nullable().default(null),
  displayName: z.string().nullable().default(null),
  isBot: z.boolean().default(false),
  /** True when the author IS the connected account (self-echo). */
  isSelf: z.boolean().default(false),
});
export type MessageAuthor = z.infer<typeof MessageAuthorSchema>;

/** A resolved @mention. */
export const NormalizedMentionSchema = z.object({
  platformUserId: z.string().min(1),
  username: z.string().nullable().default(null),
  displayName: z.string().nullable().default(null),
  /** True for @channel/@here/@everyone style broadcast mentions. */
  broadcast: z.boolean().default(false),
  /** Channel id when the mention targets a channel (#general). */
  channelId: z.string().nullable().default(null),
});
export type NormalizedMention = z.infer<typeof NormalizedMentionSchema>;

/** Attachment kind, mapped from platform mime types (see message-mapping/attachments). */
export const AttachmentKindSchema = z.enum(['image', 'video', 'audio', 'file', 'link-preview', 'location', 'contact']);
export type AttachmentKind = z.infer<typeof AttachmentKindSchema>;

/** Unified attachment descriptor. */
export const NormalizedAttachmentSchema = z.object({
  id: z.string().min(1),
  filename: z.string().default(''),
  mimeType: z.string().default('application/octet-stream'),
  kind: AttachmentKindSchema.default('file'),
  sizeBytes: z.number().int().nonnegative().default(0),
  /** Remote URL when the platform exposes one. */
  url: z.string().nullable().default(null),
  /** Upload handle for outbound uploads (path/id/uri accepted by platform API). */
  uploadRef: z.string().nullable().default(null),
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
  durationMs: z.number().int().positive().nullable().default(null),
  thumbnailUrl: z.string().nullable().default(null),
  title: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
});
export type NormalizedAttachment = z.infer<typeof NormalizedAttachmentSchema>;

/** Rich block model (subset of CommonMark blocks platforms support). */
export const RichBlockSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('paragraph'),
    text: z.string(),
  }),
  z.object({
    type: z.literal('heading'),
    level: z.number().int().min(1).max(6),
    text: z.string(),
  }),
  z.object({
    type: z.literal('code'),
    language: z.string().default(''),
    text: z.string(),
  }),
  z.object({
    type: z.literal('quote'),
    text: z.string(),
  }),
  z.object({
    type: z.literal('list'),
    ordered: z.boolean().default(false),
    items: z.array(z.string()).min(1),
  }),
  z.object({
    type: z.literal('divider'),
  }),
]);
export type RichBlock = z.infer<typeof RichBlockSchema>;

/** A reaction aggregate (emoji → count + optional reactors). */
export const NormalizedReactionSchema = z.object({
  emoji: z.string().min(1),
  count: z.number().int().positive(),
  /** Platform user ids of reactors (when available). */
  userIds: z.array(z.string()).default([]),
});
export type NormalizedReaction = z.infer<typeof NormalizedReactionSchema>;

/** Delivery lifecycle of an outbound message. */
export const DeliveryStatusSchema = z.enum(['pending', 'sent', 'delivered', 'read', 'failed']);
export type DeliveryStatus = z.infer<typeof DeliveryStatusSchema>;

export const DeliveryInfoSchema = z.object({
  status: DeliveryStatusSchema.default('pending'),
  at: z.number().int().nonnegative().nullable().default(null),
  error: z.string().nullable().default(null),
});
export type DeliveryInfo = z.infer<typeof DeliveryInfoSchema>;

/**
 * The unified message envelope. `raw` preserves the original platform payload
 * (as `unknown`) for debugging — never trust it in logic.
 */
export const NormalizedMessageSchema = z.object({
  id: z.string().min(1),
  platform: z.string().min(1),
  channelId: z.string().min(1),
  channelType: ChannelTypeSchema.default('channel'),
  /** Thread root message id (threads/replies). */
  threadId: z.string().nullable().default(null),
  /** Direct parent message id when this is a nested reply. */
  parentId: z.string().nullable().default(null),
  author: MessageAuthorSchema,
  /** Markdown body (the canonical format; platform markup is derived). */
  text: z.string().default(''),
  blocks: z.array(RichBlockSchema).default([]),
  attachments: z.array(NormalizedAttachmentSchema).default([]),
  mentions: z.array(NormalizedMentionSchema).default([]),
  reactions: z.array(NormalizedReactionSchema).default([]),
  createdAt: z.number().int().nonnegative(),
  editedAt: z.number().int().nonnegative().nullable().default(null),
  deletedAt: z.number().int().nonnegative().nullable().default(null),
  delivery: DeliveryInfoSchema.default({ status: 'sent', at: null, error: null }),
  language: z.string().nullable().default(null),
  pinned: z.boolean().default(false),
  silent: z.boolean().default(false),
  /** Platform original (debugging only; `unknown` on purpose). */
  raw: z.unknown().optional(),
});
export type NormalizedMessage = z.infer<typeof NormalizedMessageSchema>;

/** Input for an outbound message (agent → platform). */
export const SendMessageInputSchema = z.object({
  channelId: z.string().min(1),
  text: z.string().default(''),
  threadId: z.string().nullable().default(null),
  parentId: z.string().nullable().default(null),
  attachments: z.array(NormalizedAttachmentSchema).default([]),
  /** Mentions to render into the platform markup. */
  mentions: z.array(NormalizedMentionSchema).default([]),
  silent: z.boolean().default(false),
  /** Identifier used to correlate platform echo back (idempotency). */
  clientTag: z.string().nullable().default(null),
});
export type SendMessageInput = z.infer<typeof SendMessageInputSchema>;

/** Result of an outbound send. */
export const SendResultSchema = z.object({
  /** Platform-assigned message id. */
  messageId: z.string().min(1),
  /** The normalized envelope as it now exists on the platform. */
  message: NormalizedMessageSchema,
  /** True when the text was split into multiple chunks (limits). */
  chunked: z.boolean().default(false),
  /** Total messages sent (1 when not chunked). */
  chunkCount: z.number().int().positive().default(1),
});
export type SendResult = z.infer<typeof SendResultSchema>;

/** Channel / conversation descriptor. */
export const ChannelInfoSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  type: ChannelTypeSchema.default('channel'),
  /** Parent channel id for threads (null = top-level). */
  parentId: z.string().nullable().default(null),
  topic: z.string().nullable().default(null),
  memberCount: z.number().int().nonnegative().nullable().default(null),
  isPrivate: z.boolean().default(false),
  lastActiveAt: z.number().int().nonnegative().nullable().default(null),
});
export type ChannelInfo = z.infer<typeof ChannelInfoSchema>;

/** Presence status normalized across platforms. */
export const PresenceStatusSchema = z.enum(['online', 'away', 'dnd', 'offline']);
export type PresenceStatus = z.infer<typeof PresenceStatusSchema>;

/** Parse + validate, throwing a typed ConnectorValidationError on failure. */
export function parseNormalizedMessage(input: unknown): NormalizedMessage {
  const result = NormalizedMessageSchema.safeParse(input);
  if (!result.success) {
    throw ConnectorValidationError.fromZod('normalized-message', result.error);
  }
  return result.data;
}
