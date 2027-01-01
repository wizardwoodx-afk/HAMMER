/**
 * Message envelope mapping (message-mapping): the `MessageMapper` port that
 * every platform connector implements to translate its native message model
 * into NormalizedMessage and back, plus shared machinery — blocks ↔ markdown
 * conversion, common-shape reference mapper, text previews and thread
 * utilities. Real per-platform mappers live in personal/enterprise suites;
 * this file supplies the contract and the reusable engine.
 */
import type { RichBlock, NormalizedAttachment, NormalizedMessage, SendMessageInput, NormalizedMention } from '../schemas/message.js';
import { NormalizedMessageSchema, ChannelTypeSchema } from '../schemas/message.js';
import type { ConnectorMode } from '../schemas/auth.js';
import { ConnectorValidationError } from '../errors/index.js';
import { attachmentSummary } from './attachments.js';
import { mentionsToMarkdown, type MentionStrategy } from './mentions.js';

/* ------------------------------------------------------------------ */
/* MessageMapper port                                                 */
/* ------------------------------------------------------------------ */

/** Inbound mapping context. */
export interface InboundContext {
  /** Connector mode (personal/enterprise) for telemetry. */
  mode: ConnectorMode;
  /** Override "now" for deterministic tests. */
  now?: number;
}

/**
 * Bidirectional mapper between a platform's native message model and
 * NormalizedMessage. Implementations validate the platform payload with a
 * Zod schema BEFORE mapping (fail-closed on malformed inbound data).
 */
export interface MessageMapper<TPlatform> {
  readonly platform: string;
  /** Platform payload schema (Zod) applied before mapping. */
  readonly platformSchemaName: string;
  /** Native → normalized (throws ConnectorValidationError on bad payloads). */
  toNormalized(raw: TPlatform, ctx?: InboundContext): NormalizedMessage;
  /** Normalized outbound input → platform send payload (JSON-able). */
  fromNormalized(input: SendMessageInput): Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Blocks ↔ markdown                                                  */
/* ------------------------------------------------------------------ */

/** Convert rich blocks into markdown text (heading `#`, quote `>`, fenced code, lists). */
export function blocksToMarkdown(blocks: readonly RichBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph':
        parts.push(block.text);
        break;
      case 'heading':
        parts.push(`${'#'.repeat(block.level)} ${block.text}`);
        break;
      case 'code':
        parts.push(`\`\`\`${block.language}\n${block.text}\n\`\`\``);
        break;
      case 'quote':
        parts.push(block.text.split('\n').map((l) => `> ${l}`).join('\n'));
        break;
      case 'list': {
        const lines = block.items.map((item, i) => (block.ordered ? `${i + 1}. ${item}` : `- ${item}`));
        parts.push(lines.join('\n'));
        break;
      }
      case 'divider':
        parts.push('---');
        break;
    }
  }
  return parts.join('\n\n');
}

/** Parse markdown text back into rich blocks (inverse of blocksToMarkdown). */
export function markdownToBlocks(md: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  const lines = md.split('\n');
  let para: string[] = [];
  const flushPara = (): void => {
    if (para.length > 0) {
      blocks.push({ type: 'paragraph', text: para.join('\n') });
      para = [];
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trimStart().startsWith('```')) {
      flushPara();
      const lang = line.trim().slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith('```')) {
        body.push(lines[i]!);
        i++;
      }
      i++;
      blocks.push({ type: 'code', language: lang, text: body.join('\n') });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      blocks.push({ type: 'heading', level: heading[1]!.length, text: heading[2]! });
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara();
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: quoteLines.join('\n') });
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      flushPara();
      blocks.push({ type: 'divider' });
      i++;
      continue;
    }
    const ul = /^[-*]\s+(.*)$/.exec(line);
    const ol = /^\d+\.\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const ordered = ol !== null;
      const items: string[] = [];
      while (i < lines.length) {
        const m = ordered ? /^\d+\.\s+(.*)$/.exec(lines[i]!) : /^[-*]\s+(.*)$/.exec(lines[i]!);
        if (!m) break;
        items.push(m[1]!);
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }
    if (line.trim().length === 0) {
      flushPara();
      i++;
      continue;
    }
    para.push(line);
    i++;
  }
  flushPara();
  return blocks;
}

/* ------------------------------------------------------------------ */
/* Common platform shape (reference mapper used by mocks + suites)     */
/* ------------------------------------------------------------------ */

/**
 * The "greatest common denominator" chat message shape. Platform mappers
 * whose native model nests these fields can delegate to
 * `normalizeCommonMessage`; others implement `MessageMapper` directly.
 */
export interface CommonPlatformMessage {
  id: string;
  channel_id: string;
  channel_type?: 'channel' | 'dm' | 'group-dm' | 'thread';
  thread_id?: string | null;
  parent_id?: string | null;
  author_id: string;
  author_username?: string | null;
  author_display_name?: string | null;
  author_is_bot?: boolean;
  author_is_self?: boolean;
  /** Platform-formatted body. */
  text?: string;
  created_at: number;
  edited_at?: number | null;
  deleted_at?: number | null;
  attachments?: Array<Record<string, unknown>>;
  reactions?: Array<{ emoji: string; count: number; user_ids?: string[] }>;
  mentions?: NormalizedMention[];
  mentions_are_markdown?: boolean;
  pinned?: boolean;
  silent?: boolean;
}

/** Options controlling the common-shape mapper. */
export interface CommonMapperOptions {
  platform: string;
  mentionStrategy: MentionStrategy;
  /** Map raw attachment records via the attachments adapters. */
  mapAttachment: (raw: Record<string, unknown>) => NormalizedAttachment;
  /** Text is already markdown (true) or platform markup (false, converted). */
  textIsMarkdown?: boolean;
}

/**
 * Reference implementation of the inbound direction: platform-shaped
 * payload → NormalizedMessage. Mentions are extracted from the platform
 * text (when not supplied) and the text is converted to markdown.
 */
export function normalizeCommonMessage(raw: CommonPlatformMessage, opts: CommonMapperOptions, ctx?: InboundContext): NormalizedMessage {
  if (!raw.id || !raw.channel_id || !raw.author_id) {
    throw new ConnectorValidationError(
      `common message from '${opts.platform}' missing id/channel_id/author_id`,
      opts.platform,
      Object.keys(raw).map((k) => ({ path: k, message: 'present' })),
    );
  }
  const platformText = raw.text ?? '';
  const { text, mentions } =
    opts.textIsMarkdown === true
      ? { text: platformText, mentions: raw.mentions ?? [] }
      : mentionsToMarkdown(platformText, opts.mentionStrategy);
  const message = NormalizedMessageSchema.parse({
    id: raw.id,
    platform: opts.platform,
    channelId: raw.channel_id,
    channelType: raw.channel_type ?? 'channel',
    threadId: raw.thread_id ?? null,
    parentId: raw.parent_id ?? null,
    author: {
      platformUserId: raw.author_id,
      username: raw.author_username ?? null,
      displayName: raw.author_display_name ?? null,
      isBot: raw.author_is_bot ?? false,
      isSelf: raw.author_is_self ?? false,
    },
    text,
    blocks: markdownToBlocks(text),
    attachments: (raw.attachments ?? []).map((a) => opts.mapAttachment(a)),
    mentions: mentions.length > 0 ? mentions : (raw.mentions ?? []),
    reactions: (raw.reactions ?? []).map((r) => ({ emoji: r.emoji, count: r.count, userIds: r.user_ids ?? [] })),
    createdAt: raw.created_at,
    editedAt: raw.edited_at ?? null,
    deletedAt: raw.deleted_at ?? null,
    delivery: { status: 'sent', at: raw.created_at, error: null },
    language: null,
    pinned: raw.pinned ?? false,
    silent: raw.silent ?? false,
    raw: raw as unknown,
  });
  void ctx;
  return message;
}

/* ------------------------------------------------------------------ */
/* Previews + thread helpers                                          */
/* ------------------------------------------------------------------ */

/** Plain-text preview: markdown mentions rendered, attachments summarized, truncated. */
export function textPreview(message: NormalizedMessage, maxChars = 160): string {
  let text = message.text.replace(/\s+/g, ' ').trim();
  for (const attachment of message.attachments) {
    text += ` ${attachmentSummary(attachment)}`;
  }
  if (text.length === 0) text = '(no text)';
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

/** True when the message was authored by the connected account. */
export function isSelfEcho(message: NormalizedMessage, selfPlatformUserId: string): boolean {
  return message.author.platformUserId === selfPlatformUserId || message.author.isSelf;
}

/** The effective thread root for a reply chain. */
export function threadRoot(message: NormalizedMessage): string {
  return message.threadId ?? message.parentId ?? message.id;
}

/** Build a MessageMapper from an options bundle (sugar for suites). */
export function commonMapper(opts: CommonMapperOptions): MessageMapper<CommonPlatformMessage> {
  return {
    platform: opts.platform,
    platformSchemaName: 'CommonPlatformMessage',
    toNormalized: (raw, ctx) => normalizeCommonMessage(raw, opts, ctx),
    fromNormalized: (input) => ({
      channel_id: input.channelId,
      thread_id: input.threadId,
      parent_id: input.parentId,
      text: input.text,
      attachments: input.attachments.map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType, url: a.uploadRef ?? a.url })),
      mentions: input.mentions.map((m) => ({ platformUserId: m.platformUserId, username: m.username })),
      silent: input.silent,
      clientTag: input.clientTag,
    }),
  };
}

/** Validate the channelType field against the schema enum (helper for mappers). */
export function isValidChannelType(v: string): boolean {
  return ChannelTypeSchema.safeParse(v).success;
}
