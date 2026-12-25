/**
 * Discord message mapping (personal connector): gateway MESSAGE_CREATE /
 * MESSAGE_UPDATE / MESSAGE_DELETE / MESSAGE_REACTION_ADD payloads →
 * NormalizedMessage and SendMessageInput → REST message body, using the core
 * message-mapping engine — Discord markup conversion (markdown.ts), mention
 * extraction (discordMentionStrategy), attachments (mapDiscordAttachment),
 * embeds → rich blocks + link previews, and reply semantics
 * (message_reference ↔ parentId, thread channels ↔ channelType 'thread').
 */
import type { NormalizedMessage, SendMessageInput } from '../../core/schemas/message.js';
import { NormalizedMessageSchema, type RichBlock } from '../../core/schemas/message.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { discordMarkupConverter } from '../../core/message-mapping/markdown.js';
import { mentionsToMarkdown, renderMentions, discordMentionStrategy } from '../../core/message-mapping/mentions.js';
import { mapDiscordAttachment, makeLinkPreview } from '../../core/message-mapping/attachments.js';
import { markdownToBlocks } from '../../core/message-mapping/envelope.js';
import { applyEdit } from '../../core/message-mapping/edits.js';
import {
  DiscordInteractionSchema,
  DiscordMessageDeleteSchema,
  DiscordMessageSchema,
  DiscordReactionAddSchema,
  DiscordTypingSchema,
  type DiscordInteraction,
  type DiscordMessage,
} from './schemas.js';

/** Discord channel type ids → normalized ChannelType. */
export function discordChannelType(type: number): 'channel' | 'dm' | 'group-dm' | 'thread' {
  switch (type) {
    case 1:
      return 'dm';
    case 3:
      return 'group-dm';
    case 11:
    case 12:
    case 13:
      return 'thread';
    case 0:
    default:
      return 'channel';
  }
}

/** Reaction emoji rendering: unicode names verbatim, custom `name:id`. */
export function discordEmojiName(emoji: { id: string | null; name: string | null }): string {
  if (emoji.name === null) return '';
  return emoji.id !== null ? `${emoji.name}:${emoji.id}` : emoji.name;
}

/**
 * Inbound: MESSAGE_CREATE / MESSAGE_UPDATE payload → NormalizedMessage.
 * Mentions (`<@id>`, `@everyone`, `<#channel>`) become envelope mentions +
 * `@handle` tokens in the canonical markdown text; embeds become blocks +
 * link-preview attachments.
 */
export function discordMessageToNormalized(raw: DiscordMessage, selfUserId: string): NormalizedMessage {
  const { text, mentions } = mentionsToMarkdown(raw.content, discordMentionStrategy);
  const markdown = discordMarkupConverter.toMarkdown(text);
  const attachments = [...raw.attachments.map((a) => mapDiscordAttachment(a as unknown as Record<string, unknown>))];
  const blocks: RichBlock[] = [...markdownToBlocks(markdown)];
  for (const embed of raw.embeds) {
    if (embed.title !== null) blocks.push({ type: 'heading', level: 3, text: embed.title });
    if (embed.description !== null) blocks.push({ type: 'paragraph', text: discordMarkupConverter.toMarkdown(embed.description) });
    if (embed.fields.length > 0) {
      blocks.push({ type: 'list', ordered: false, items: embed.fields.map((f) => `${f.name}: ${f.value}`) });
    }
    if (embed.url !== null) {
      attachments.push(makeLinkPreview(embed.url, { title: embed.title ?? undefined, description: embed.description ?? undefined, thumbnailUrl: embed.image?.url ?? embed.thumbnail?.url ?? undefined }));
    }
  }
  const isReply = raw.message_reference?.message_id ?? null;
  return NormalizedMessageSchema.parse({
    id: raw.id,
    platform: 'discord',
    channelId: raw.channel_id,
    channelType: raw.thread !== null ? 'thread' : 'channel',
    threadId: raw.thread?.parent_id ?? null,
    parentId: isReply,
    author: {
      platformUserId: raw.author.id,
      username: raw.author.username,
      displayName: raw.author.global_name,
      isBot: raw.author.bot,
      isSelf: raw.author.id === selfUserId,
    },
    text: markdown,
    blocks,
    attachments,
    mentions: raw.mention_everyone ? [...mentions, { platformUserId: 'broadcast:everyone', username: null, displayName: null, broadcast: true, channelId: null }] : mentions,
    reactions: raw.reactions.map((r) => ({ emoji: discordEmojiName(r.emoji), count: Math.max(1, r.count), userIds: [] })),
    createdAt: Date.parse(raw.timestamp) || 0,
    editedAt: raw.edited_timestamp !== null ? Date.parse(raw.edited_timestamp) || null : null,
    deletedAt: null,
    delivery: { status: 'sent', at: Date.parse(raw.timestamp) || 0, error: null },
    language: null,
    pinned: raw.pinned,
    silent: false,
    raw: raw as unknown,
  });
}

/** MESSAGE_UPDATE → the edited event fields (message id + new text). */
export function discordUpdateToEditEvent(raw: DiscordMessage, selfUserId: string): { messageId: string; channelId: string; newText: string } {
  const normalized = discordMessageToNormalized(raw, selfUserId);
  return { messageId: normalized.id, channelId: normalized.channelId, newText: normalized.text };
}

/** MESSAGE_DELETE → event fields. */
export function discordDeleteEvent(raw: unknown): { messageId: string; channelId: string } | null {
  const parsed = DiscordMessageDeleteSchema.safeParse(raw);
  return parsed.success ? { messageId: parsed.data.id, channelId: parsed.data.channel_id } : null;
}

/** MESSAGE_REACTION_ADD → event fields. */
export function discordReactionEvent(raw: unknown): { channelId: string; messageId: string; emoji: string; userId: string } | null {
  const parsed = DiscordReactionAddSchema.safeParse(raw);
  if (!parsed.success) return null;
  return { channelId: parsed.data.channel_id, messageId: parsed.data.message_id, emoji: discordEmojiName(parsed.data.emoji), userId: parsed.data.user_id };
}

/** TYPING_START → event fields (startedAt seconds → ms). */
export function discordTypingEvent(raw: unknown): { channelId: string; userId: string; startedAt: number } | null {
  const parsed = DiscordTypingSchema.safeParse(raw);
  if (!parsed.success) return null;
  return { channelId: parsed.data.channel_id, userId: parsed.data.user_id, startedAt: parsed.data.timestamp * 1000 };
}

/** INTERACTION_CREATE → typed interaction (token kept, never logged). */
export function parseInteraction(raw: unknown): DiscordInteraction | null {
  const parsed = DiscordInteractionSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Outbound: SendMessageInput → REST body (mentions rendered into markup). */
export function discordSendPayload(input: SendMessageInput): Record<string, unknown> {
  const rendered = renderMentions(input.text, input.mentions, discordMentionStrategy);
  const content = discordMarkupConverter.fromMarkdown(rendered);
  const body: Record<string, unknown> = { content };
  if (input.parentId !== null || input.threadId !== null) {
    body['message_reference'] = { message_id: input.parentId ?? input.threadId };
  }
  if (input.silent) body['flags'] = 4096;
  if (input.attachments.length > 0) {
    // Discord REST accepts attachment objects with url-less ids after upload;
    // link-style attachments map to the non-content JSON field.
    body['attachments'] = input.attachments.map((a) => ({
      id: a.id,
      filename: a.filename,
      description: a.description ?? '',
    }));
  }
  return body;
}

/** Validate a raw MESSAGE_CREATE payload (fail-closed inbound mapping). */
export function parseDiscordMessage(raw: unknown): DiscordMessage {
  const parsed = DiscordMessageSchema.safeParse(raw);
  if (!parsed.success) {
    throw ConnectorValidationError.fromZod('discord', parsed.error);
  }
  return parsed.data;
}

/** Apply an edit immutably (audit-friendly summary included). */
export function applyDiscordEdit(message: NormalizedMessage, newText: string, at: number): ReturnType<typeof applyEdit> {
  return applyEdit(message, newText, at);
}
