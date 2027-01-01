/**
 * Slack payload schemas (personal workspace connector): Zod validation for
 * every Slack Web API response and Events API / Socket Mode payload the
 * connector consumes. Validation is fail-closed: malformed platform data
 * throws ConnectorValidationError before mapping (message-mapping contract).
 * Field names mirror api.slack.com payloads verbatim so raw JSON maps 1:1.
 */
import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Web API responses                                                   */
/* ------------------------------------------------------------------ */

/** Universal Slack Web API envelope: { ok: true, ... } | { ok: false, error }. */
export const SlackApiOkSchema = z.object({
  ok: z.literal(true),
});

/** Error envelope (HTTP 200 with ok:false is Slack's failure convention). */
export const SlackApiErrorSchema = z.object({
  ok: z.literal(false),
  error: z.string().min(1),
});

/** auth.test → the bot's own identity. */
export const SlackAuthTestResponseSchema = z.object({
  ok: z.literal(true),
  user_id: z.string().min(1),
  user: z.string().min(1),
  team: z.string().min(1),
  team_id: z.string().min(1),
  bot_id: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
});

/** One user record inside users.list. */
export const SlackUserSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  real_name: z.string().nullable().default(null),
  deleted: z.boolean().default(false),
  is_bot: z.boolean().default(false),
  profile: z
    .object({
      display_name: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
});

export const SlackUsersListResponseSchema = z.object({
  ok: z.literal(true),
  members: z.array(SlackUserSchema),
  cache_ts: z.number().int().nonnegative().optional(),
  response_metadata: z.object({ next_cursor: z.string().default('') }).optional(),
});

/** One channel record inside conversations.list. Note: Slack returns an
 * EMPTY name for IM (DM) channels — the real name lives in the `user` field. */
export const SlackChannelSchema = z.object({
  id: z.string().min(1),
  name: z.string().default(''),
  is_channel: z.boolean().default(false),
  is_group: z.boolean().default(false),
  is_im: z.boolean().default(false),
  is_private: z.boolean().default(false),
  is_member: z.boolean().default(false),
  /** For im channels: the other participant. */
  user: z.string().nullable().default(null),
  num_members: z.number().int().nonnegative().nullable().default(null),
  topic: z.object({ value: z.string().default('') }).nullable().default(null),
  purpose: z.object({ value: z.string().default('') }).nullable().default(null),
  last_read: z.string().nullable().default(null),
});

export const SlackConversationsListResponseSchema = z.object({
  ok: z.literal(true),
  channels: z.array(SlackChannelSchema),
  response_metadata: z.object({ next_cursor: z.string().default('') }).optional(),
});

/** chat.postMessage / chat.postEphemeral response. */
export const SlackChatPostResponseSchema = z.object({
  ok: z.literal(true),
  channel: z.string().min(1),
  ts: z.string().min(1),
  message: z
    .object({
      ts: z.string().optional(),
      text: z.string().optional(),
      bot_id: z.string().nullable().optional(),
    })
    .nullable()
    .default(null),
});

/** conversations.history / conversations.replies item. */
export const SlackHistoryMessageSchema = z.object({
  ts: z.string().min(1),
  thread_ts: z.string().nullable().default(null),
  user: z.string().nullable().default(null),
  bot_id: z.string().nullable().default(null),
  text: z.string().default(''),
  subtype: z.string().nullable().default(null),
  files: z.array(z.record(z.string(), z.unknown())).default([]),
  reactions: z
    .array(z.object({ name: z.string(), count: z.number().int().nonnegative(), users: z.array(z.string()).default([]) }))
    .default([]),
  edited: z.number().int().nonnegative().nullable().default(null),
});

export const SlackHistoryResponseSchema = z.object({
  ok: z.literal(true),
  messages: z.array(SlackHistoryMessageSchema),
  has_more: z.boolean().default(false),
  response_metadata: z.object({ next_cursor: z.string().default('') }).optional(),
});
export type SlackHistoryMessage = z.infer<typeof SlackHistoryMessageSchema>;

/** apps.connections.open → the Socket Mode websocket URL. */
export const SlackAppsConnectionsOpenResponseSchema = z.object({
  ok: z.literal(true),
  url: z.string().min(1),
});

/** files.info → file objects for file-sharing links. */
export const SlackFileObjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullable().default(null),
  title: z.string().nullable().default(null),
  mimetype: z.string().nullable().default(null),
  filetype: z.string().nullable().default(null),
  size: z.number().int().nonnegative().default(0),
  url_private: z.string().nullable().default(null),
  permalink: z.string().nullable().default(null),
  thumb_360: z.string().nullable().default(null),
  original_w: z.number().int().positive().nullable().default(null),
  original_h: z.number().int().positive().nullable().default(null),
});

export const SlackFileShareEventItemSchema = SlackFileObjectSchema;

/* ------------------------------------------------------------------ */
/* Events API payloads (carried by Socket Mode envelopes)              */
/* ------------------------------------------------------------------ */

/** The inner `event` of an Events API message event. */
export const SlackMessageEventSchema = z.object({
  type: z.literal('message'),
  channel: z.string().min(1),
  channel_type: z.enum(['channel', 'group', 'im', 'mpim']).nullable().default(null),
  user: z.string().nullable().default(null),
  bot_id: z.string().nullable().default(null),
  text: z.string().default(''),
  ts: z.string().min(1),
  thread_ts: z.string().nullable().default(null),
  /** message_changed / message_deleted / message_replies / file_share subtypes. */
  subtype: z.string().nullable().default(null),
  hidden: z.boolean().default(false),
  files: z.array(SlackFileShareEventItemSchema).default([]),
  file: SlackFileShareEventItemSchema.nullable().default(null),
  /** message_changed: the new message. */
  message: z
    .object({
      ts: z.string().min(1),
      text: z.string().default(''),
      user: z.string().nullable().default(null),
      thread_ts: z.string().nullable().default(null),
      edited: z.number().int().nonnegative().nullable().default(null),
    })
    .nullable()
    .default(null),
  /** message_deleted: the removed ts. */
  deleted_ts: z.string().nullable().default(null),
  /** message_replies: parent user. */
  parent_user_id: z.string().nullable().default(null),
  edited: z.number().int().nonnegative().nullable().default(null),
  attachments: z.array(z.record(z.string(), z.unknown())).default([]),
});

/** reaction_added / reaction_removed events. */
export const SlackReactionEventSchema = z.object({
  type: z.enum(['reaction_added', 'reaction_removed']),
  user: z.string().min(1),
  reaction: z.string().min(1),
  item_user: z.string().nullable().default(null),
  item: z.object({
    type: z.string(),
    channel: z.string().min(1),
    ts: z.string().min(1),
  }),
  event_ts: z.string().min(1),
});

/** app_mention events (the bot being @-mentioned in text form). */
export const SlackAppMentionEventSchema = z.object({
  type: z.literal('app_mention'),
  channel: z.string().min(1),
  user: z.string().min(1),
  text: z.string().default(''),
  ts: z.string().min(1),
  thread_ts: z.string().nullable().default(null),
  event_ts: z.string().min(1),
});

/** Full Events API inner payload: { team_id, event: {...} }. */
export const SlackEventCallbackSchema = z.object({
  token: z.string().optional(),
  team_id: z.string().min(1),
  api_app_id: z.string().optional(),
  event: z.discriminatedUnion('type', [
    SlackMessageEventSchema,
    SlackReactionEventSchema,
    SlackAppMentionEventSchema,
  ]),
  event_id: z.string().min(1),
  event_time: z.number().int().nonnegative(),
});

export type SlackMessageEvent = z.infer<typeof SlackMessageEventSchema>;
export type SlackReactionEvent = z.infer<typeof SlackReactionEventSchema>;
export type SlackAppMentionEvent = z.infer<typeof SlackAppMentionEventSchema>;
export type SlackEventCallback = z.infer<typeof SlackEventCallbackSchema>;
export type SlackUser = z.infer<typeof SlackUserSchema>;
export type SlackChannel = z.infer<typeof SlackChannelSchema>;
export type SlackFileObject = z.infer<typeof SlackFileObjectSchema>;
export type SlackAuthTestResponse = z.infer<typeof SlackAuthTestResponseSchema>;

/* ------------------------------------------------------------------ */
/* Socket Mode envelope protocol                                      */
/* ------------------------------------------------------------------ */

/** Server → client frame types on the Socket Mode websocket. */
export const SlackSocketFrameSchema = z.object({
  type: z.string().min(1),
  envelope_id: z.string().nullable().default(null),
  payload: z.unknown().optional(),
  accepts_unknown_payload: z.boolean().nullable().default(null),
  /** `ping` frames may carry retry hints. */
  num_attempts: z.number().int().nonnegative().nullable().optional(),
});

export type SlackSocketFrame = z.infer<typeof SlackSocketFrameSchema>;

/** Connector configuration (validated from the registry config record). */
export const SlackConnectorConfigSchema = z.object({
  /** App-level token (xapp-…) for Socket Mode. */
  appToken: z.string().min(1),
  /** Bot token (xoxb-…) for Web API calls. */
  botToken: z.string().min(1),
  /** Override the Web API base (defaults to https://slack.com/api). */
  apiBase: z.string().default('https://slack.com/api'),
  /** User/channel cache TTL (ms, default 5 min). */
  cacheTtlMs: z.number().int().positive().default(300_000),
  /** Message length cap before chunking (Slack hard limit ~4000). */
  maxMessageLength: z.number().int().positive().default(4000),
});

export type SlackConnectorConfig = z.infer<typeof SlackConnectorConfigSchema>;
