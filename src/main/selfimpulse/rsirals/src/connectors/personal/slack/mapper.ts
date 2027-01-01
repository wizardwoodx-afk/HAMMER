/**
 * Slack message mapping (personal connector): bidirectional translation
 * between Slack Events API payloads and NormalizedMessage using the core
 * message-mapping engine — mrkdwn conversion (markdown.ts), mention
 * extraction/rendering (mentions.ts, slackMentionStrategy), attachment
 * mapping (attachments.ts, mapSlackAttachment) and thread semantics
 * (thread_ts ↔ threadId). Subtypes (message_changed / message_deleted /
 * file_share / message_replies) map onto edit/delete/attachment events.
 */
import type { MessageMapper, InboundContext } from '../../core/message-mapping/envelope.js';
import type { NormalizedMessage, SendMessageInput } from '../../core/schemas/message.js';
import { NormalizedMessageSchema } from '../../core/schemas/message.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { slackMrkdwnConverter } from '../../core/message-mapping/markdown.js';
import { mentionsToMarkdown, renderMentions, slackMentionStrategy } from '../../core/message-mapping/mentions.js';
import { mapSlackAttachment } from '../../core/message-mapping/attachments.js';
import { blocksToMarkdown, markdownToBlocks } from '../../core/message-mapping/envelope.js';
import type { SlackAppMentionEvent, SlackEventCallback, SlackMessageEvent } from './schemas.js';
import { SlackEventCallbackSchema } from './schemas.js';
import { tsToMs } from './socket-mode.js';

/** Slack channel_type → normalized ChannelType. */
function channelTypeOf(event: SlackMessageEvent): 'channel' | 'group-dm' | 'dm' | 'thread' {
  switch (event.channel_type) {
    case 'im':
      return 'dm';
    case 'mpim':
      return 'group-dm';
    case 'group':
      return 'channel';
    case 'channel':
    default:
      return event.thread_ts !== null ? 'thread' : 'channel';
  }
}

/**
 * Inbound: a Slack Events API message or app_mention event → NormalizedMessage.
 * The text is mrkdwn (converted via the core converter) and mentions (`<@U123>`,
 * `<!here>`, `<#C1|general>`) are extracted into the envelope + replaced with
 * `@handle` tokens in the normalized markdown text. app_mention events (the
 * bot being @-mentioned) carry the same core fields minus subtypes/files.
 */
export function slackEventToNormalized(
  callback: SlackEventCallback,
  selfBotUserId: string,
  resolveUsername?: (platformUserId: string) => string | null,
): NormalizedMessage {
  const event = callback.event;
  if (event.type === 'app_mention') {
    return appMentionToNormalized(callback, event, selfBotUserId, resolveUsername);
  }
  if (event.type !== 'message') {
    throw new ConnectorValidationError(`slack mapper expects a message event, got '${event.type}'`, 'slack', []);
  }
  // message_changed: the new inner message is the source of truth.
  const isEdit = event.subtype === 'message_changed' && event.message !== null;
  const source = isEdit ? event.message! : event;
  const rawText = source.text ?? '';
  const { text, mentions } = mentionsToMarkdown(rawText, slackMentionStrategy, {
    displayName: resolveUsername,
  });
  // mrkdwn → canonical markdown
  const markdown = slackMrkdwnConverter.toMarkdown(text);
  const authorId = source.user ?? event.user ?? event.bot_id ?? 'B_UNKNOWN';
  const isBotSelf = authorId === selfBotUserId;
  const files = [...(event.files ?? []), ...(event.file !== null ? [event.file] : [])];

  const message = NormalizedMessageSchema.parse({
    id: source.ts,
    platform: 'slack',
    channelId: event.channel,
    channelType: channelTypeOf(event),
    threadId: source.thread_ts ?? null,
    parentId: event.thread_ts ?? null,
    author: {
      platformUserId: authorId,
      username: resolveUsername?.(authorId) ?? null,
      displayName: resolveUsername?.(authorId) ?? null,
      isBot: event.bot_id !== null,
      isSelf: isBotSelf,
    },
    text: markdown,
    blocks: markdownToBlocks(markdown),
    attachments: files.map((f) => mapSlackAttachment(f as unknown as Record<string, unknown>)),
    mentions,
    reactions: [],
    createdAt: tsToMs(source.ts),
    editedAt: isEdit && source.edited !== null ? tsToMs(String(source.edited)) : null,
    deletedAt: event.subtype === 'message_deleted' && event.deleted_ts !== null ? tsToMs(event.deleted_ts) : null,
    delivery: { status: 'sent', at: tsToMs(source.ts), error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: callback as unknown,
  });
  return message;
}

/**
 * Inbound: an app_mention event → NormalizedMessage. The bot's own mention
 * token should already be stripped by the caller (stripSelfMention); the
 * mention payload is otherwise a message-shaped record without subtypes.
 */
function appMentionToNormalized(
  callback: SlackEventCallback,
  event: SlackAppMentionEvent,
  selfBotUserId: string,
  resolveUsername?: (platformUserId: string) => string | null,
): NormalizedMessage {
  const { text, mentions } = mentionsToMarkdown(event.text, slackMentionStrategy, { displayName: resolveUsername });
  const markdown = slackMrkdwnConverter.toMarkdown(text);
  return NormalizedMessageSchema.parse({
    id: event.ts,
    platform: 'slack',
    channelId: event.channel,
    channelType: event.thread_ts !== null ? 'thread' : 'channel',
    threadId: event.thread_ts,
    parentId: event.thread_ts,
    author: {
      platformUserId: event.user,
      username: resolveUsername?.(event.user) ?? null,
      displayName: resolveUsername?.(event.user) ?? null,
      isBot: false,
      isSelf: event.user === selfBotUserId,
    },
    text: markdown,
    blocks: markdownToBlocks(markdown),
    attachments: [],
    mentions,
    reactions: [],
    createdAt: tsToMs(event.ts),
    editedAt: null,
    deletedAt: null,
    delivery: { status: 'sent', at: tsToMs(event.ts), error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: callback as unknown,
  });
}
/**
 * Outbound: SendMessageInput (canonical markdown) → chat.postMessage body.
 * Mentions are rendered into `<@U123>` slack markup, the text is converted to
 * mrkdwn, and thread replies carry thread_ts.
 */
export function slackSendPayload(input: SendMessageInput): Record<string, unknown> {
  // Convert FIRST, render mentions SECOND: the mrkdwn conversion escapes
  // stray < / > as entities, which would mangle the Slack-native <@U123>
  // mention markup rendered from the mentions list.
  const mrkdwn = slackMrkdwnConverter.fromMarkdown(input.text);
  const rendered = renderMentions(mrkdwn, input.mentions, slackMentionStrategy);
  const body: Record<string, unknown> = {
    channel: input.channelId,
    text: rendered,
    link_names: false,
  };
  if (input.threadId !== null) {
    body['thread_ts'] = input.threadId;
  }
  if (input.attachments.length > 0) {
    // File sharing: links/files already uploaded carry url_private or uploadRef.
    body['attachments'] = input.attachments.map((a) => ({
      fallback: a.filename || a.title || 'file',
      title: a.title ?? a.filename,
      title_link: a.url,
      text: a.description ?? '',
    }));
  }
  if (input.silent) body['unfurl_media'] = false;
  if (input.clientTag !== null) body['metadata'] = { event_type: 'rsirals_send', event_payload: { tag: input.clientTag } };
  return body;
}

/**
 * Strip the bot's own mention from an inbound text: Slack app mentions arrive
 * as `<@U123BOT>` inside the text; the agent wants the prompt without it.
 * Returns the cleaned text and whether the bot was mentioned.
 */
export function stripSelfMention(text: string, selfBotUserId: string): { text: string; mentioned: boolean } {
  const token = `<@${selfBotUserId}>`;
  if (text.includes(token)) {
    return { text: text.split(token).join('').trim(), mentioned: true };
  }
  // labeled form `<@U123|name>`
  const labeled = new RegExp(`<@${escapeRegExp(selfBotUserId)}\\|[^>]*>`, 'g');
  if (labeled.test(text)) {
    return { text: text.replace(labeled, '').trim(), mentioned: true };
  }
  return { text, mentioned: false };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Convert normalized blocks to a Slack mrkdwn preview (blocks → md → mrkdwn). */
export function blocksToSlackMrkdwn(blocks: NormalizedMessage['blocks']): string {
  return slackMrkdwnConverter.fromMarkdown(blocksToMarkdown(blocks));
}

/** The MessageMapper port implementation for Slack. */
export const slackMessageMapper: MessageMapper<SlackEventCallback> = {
  platform: 'slack',
  platformSchemaName: 'SlackEventCallback',
  toNormalized(raw, ctx?: InboundContext): NormalizedMessage {
    const parsed = SlackEventCallbackSchema.safeParse(raw);
    if (!parsed.success) {
      throw ConnectorValidationError.fromZod('slack', parsed.error);
    }
    void ctx;
    return slackEventToNormalized(parsed.data, 'SELF_UNKNOWN');
  },
  fromNormalized(input: SendMessageInput): Record<string, unknown> {
    return slackSendPayload(input);
  },
};
