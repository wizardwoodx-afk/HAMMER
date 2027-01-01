/**
 * Discord payload schemas (personal connector): Zod validation for gateway
 * DISPATCH frames (READY, MESSAGE_CREATE/UPDATE/DELETE, MESSAGE_REACTION_ADD,
 * INTERACTION_CREATE, TYPING_START) and REST responses (posted messages,
 * channel listings, interaction callbacks). Field names mirror the Discord
 * API v10 developer docs so raw JSON maps 1:1.
 */
import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Gateway frames                                                     */
/* ------------------------------------------------------------------ */

/** Gateway op codes (Discord API v10 §Gateway). */
export const DISCORD_OP = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  PRESENCE_UPDATE: 3,
  RESUME: 6,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
} as const;

/** Every gateway intent the connector may subscribe to (v10). */
export const DISCORD_INTENTS = {
  Guilds: 1 << 0,
  GuildMessages: 1 << 9,
  GuildMessageReactions: 1 << 10,
  GuildMessageTyping: 1 << 11,
  DirectMessages: 1 << 12,
  DirectMessageReactions: 1 << 13,
  DirectMessageTyping: 1 << 14,
  MessageContent: 1 << 15,
} as const;
export type DiscordIntentName = keyof typeof DISCORD_INTENTS;

/** Permission bits used by the connector's pre-send checks (v10 §Permissions). */
export const DISCORD_PERMISSIONS = {
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  EMBED_LINKS: 1n << 14n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MANAGE_MESSAGES: 1n << 13n,
  ADD_REACTIONS: 1n << 6n,
} as const;
export type DiscordPermissionName = keyof typeof DISCORD_PERMISSIONS;

/** One raw gateway frame (op + t/s/d envelope). */
export const DiscordGatewayFrameSchema = z.object({
  op: z.number().int().min(0).max(11),
  s: z.number().int().nonnegative().nullable().default(null),
  t: z.string().nullable().default(null),
  d: z.unknown(),
});

/** READY dispatch payload (d). */
export const DiscordReadySchema = z.object({
  v: z.number().int().positive(),
  user: z.object({
    id: z.string().min(1),
    username: z.string().min(1),
    bot: z.boolean().default(true),
  }),
  session_id: z.string().min(1),
  /** The bot's base permissions per guild (bitfield strings, no overwrites). */
  guilds: z
    .array(
      z.object({
        id: z.string().min(1),
        permissions: z.string().default('0'),
        unavailable: z.boolean().optional(),
      }),
    )
    .default([]),
  application: z.object({ id: z.string().min(1) }).partial({ id: true }).optional(),
});

/** Author of a message (user or webhook/bot). */
export const DiscordAuthorSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  global_name: z.string().nullable().default(null),
  bot: z.boolean().default(false),
});

/** One message attachment. */
export const DiscordAttachmentSchema = z.object({
  id: z.string().min(1),
  filename: z.string().default(''),
  content_type: z.string().nullable().default(null),
  size: z.number().int().nonnegative().default(0),
  url: z.string().nullable().default(null),
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
});

/** One embed (link previews, rich embeds). */
export const DiscordEmbedSchema = z.object({
  title: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
  type: z.string().default('rich'),
  fields: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
  thumbnail: z.object({ url: z.string().nullable().default(null) }).nullable().default(null),
  image: z.object({ url: z.string().nullable().default(null) }).nullable().default(null),
});

/** Reaction aggregate on a message. */
export const DiscordReactionSchema = z.object({
  count: z.number().int().nonnegative().default(0),
  me: z.boolean().default(false),
  emoji: z.object({
    id: z.string().nullable().default(null),
    name: z.string().nullable().default(null),
  }),
});

/** MESSAGE_CREATE / MESSAGE_UPDATE payload (d). */
export const DiscordMessageSchema = z.object({
  id: z.string().min(1),
  channel_id: z.string().min(1),
  guild_id: z.string().nullable().default(null),
  author: DiscordAuthorSchema,
  content: z.string().default(''),
  timestamp: z.string().min(1),
  edited_timestamp: z.string().nullable().default(null),
  tts: z.boolean().default(false),
  mention_everyone: z.boolean().default(false),
  attachments: z.array(DiscordAttachmentSchema).default([]),
  embeds: z.array(DiscordEmbedSchema).default([]),
  reactions: z.array(DiscordReactionSchema).default([]),
  pinned: z.boolean().default(false),
  type: z.number().int().nonnegative().default(0),
  /** Reply reference: {message_id, channel_id}. */
  message_reference: z
    .object({
      message_id: z.string().nullable().default(null),
      channel_id: z.string().nullable().default(null),
      guild_id: z.string().nullable().default(null),
    })
    .nullable()
    .default(null),
  /** Thread parent channel id when the message belongs to a thread channel. */
  thread: z
    .object({
      id: z.string().min(1),
      parent_id: z.string().nullable().default(null),
      name: z.string().default(''),
    })
    .nullable()
    .default(null),
});

/** MESSAGE_DELETE payload — only ids, no body. */
export const DiscordMessageDeleteSchema = z.object({
  id: z.string().min(1),
  channel_id: z.string().min(1),
  guild_id: z.string().nullable().default(null),
});

/** MESSAGE_REACTION_ADD payload. */
export const DiscordReactionAddSchema = z.object({
  user_id: z.string().min(1),
  channel_id: z.string().min(1),
  message_id: z.string().min(1),
  guild_id: z.string().nullable().default(null),
  emoji: z.object({
    id: z.string().nullable().default(null),
    name: z.string().nullable().default(null),
  }),
});

/** TYPING_START payload. */
export const DiscordTypingSchema = z.object({
  channel_id: z.string().min(1),
  user_id: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
});

/** INTERACTION_CREATE payload (application commands). */
export const DiscordInteractionSchema = z.object({
  id: z.string().min(1),
  application_id: z.string().min(1),
  /** 2 = APPLICATION_COMMAND, 3 = MESSAGE_COMPONENT, 4 = AUTOCOMPLETE... */
  type: z.number().int().positive(),
  token: z.string().min(1),
  channel_id: z.string().nullable().default(null),
  guild_id: z.string().nullable().default(null),
  /** Present for user-installed / DM contexts; member for guild contexts. */
  user: DiscordAuthorSchema.nullable().default(null),
  member: z
    .object({
      user: DiscordAuthorSchema.nullable().default(null),
      permissions: z.string().optional(),
    })
    .nullable()
    .default(null),
  data: z
    .object({
      name: z.string().min(1),
      options: z
        .array(z.object({ name: z.string(), value: z.string().nullable().default(null) }))
        .default([]),
    })
    .nullable()
    .default(null),
});

/** Channel record from REST listings. */
export const DiscordChannelSchema = z.object({
  id: z.string().min(1),
  type: z.number().int().nonnegative(),
  name: z.string().nullable().default(null),
  topic: z.string().nullable().default(null),
  /** DM channels carry the recipients. */
  recipients: z.array(DiscordAuthorSchema).default([]),
  guild_id: z.string().nullable().default(null),
  parent_id: z.string().nullable().default(null),
});

export type DiscordGatewayFrame = z.infer<typeof DiscordGatewayFrameSchema>;
export type DiscordReady = z.infer<typeof DiscordReadySchema>;
export type DiscordMessage = z.infer<typeof DiscordMessageSchema>;
export type DiscordMessageDelete = z.infer<typeof DiscordMessageDeleteSchema>;
export type DiscordReactionAdd = z.infer<typeof DiscordReactionAddSchema>;
export type DiscordTyping = z.infer<typeof DiscordTypingSchema>;
export type DiscordInteraction = z.infer<typeof DiscordInteractionSchema>;
export type DiscordChannel = z.infer<typeof DiscordChannelSchema>;
export type DiscordEmbed = z.infer<typeof DiscordEmbedSchema>;

/** Connector configuration (validated from the registry config record). */
export const DiscordConnectorConfigSchema = z.object({
  /** Bot token (the part after 'Bot ' — stored, never logged). */
  botToken: z.string().min(1),
  /** REST base (default https://discord.com/api/v10). */
  apiBase: z.string().default('https://discord.com/api/v10'),
  /** Gateway intents to request (default: Guilds, GuildMessages, MessageContent, DirectMessages). */
  intents: z.array(z.enum(Object.keys(DISCORD_INTENTS) as [DiscordIntentName, ...DiscordIntentName[]])).default([
    'Guilds',
    'GuildMessages',
    'MessageContent',
    'DirectMessages',
  ]),
  /** Message length cap before chunking (Discord hard limit 2000). */
  maxMessageLength: z.number().int().positive().default(2000),
  /** Gateway version query (default v=10). */
  gatewayVersion: z.number().int().positive().default(10),
});

export type DiscordConnectorConfig = z.infer<typeof DiscordConnectorConfigSchema>;

/** Compute the intents bitmask from names. */
export function intentsMask(names: readonly DiscordIntentName[]): number {
  return names.reduce((mask, name) => mask | DISCORD_INTENTS[name], 0);
}

/** True when a permission bitfield (string or bigint) contains the permission. */
export function hasPermission(bitfield: string | bigint, permission: DiscordPermissionName): boolean {
  const bits = typeof bitfield === 'bigint' ? bitfield : BigInt(/^\d+$/.test(bitfield) ? bitfield : '0');
  return (bits & DISCORD_PERMISSIONS[permission]) !== 0n;
}
