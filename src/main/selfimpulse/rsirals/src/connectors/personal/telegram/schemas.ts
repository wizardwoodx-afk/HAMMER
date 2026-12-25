/**
 * Telegram Bot API payload schemas (personal connector): Zod validation for
 * `Update` and its nested message / callback_query / chat_member shapes, the
 * reply-markup model (inline keyboards), file objects, and the getUpdates /
 * sendMessage / getFile response envelopes. Field names mirror core.telegram.org/bots/api.
 */
import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Core objects                                                        */
/* ------------------------------------------------------------------ */

/** A chat (private / group / supergroup / channel). */
export const TelegramChatSchema = z.object({
  id: z.number().int(),
  type: z.enum(['private', 'group', 'supergroup', 'channel']),
  title: z.string().nullable().default(null),
  username: z.string().nullable().default(null),
  first_name: z.string().nullable().default(null),
});

/** A user (from / callback from). */
export const TelegramUserSchema = z.object({
  id: z.number().int(),
  is_bot: z.boolean().default(false),
  username: z.string().nullable().default(null),
  first_name: z.string().nullable().default(null),
});

/** A file object as carried inline in messages (file_id + metadata). */
export const TelegramFileSchema = z.object({
  file_id: z.string().min(1),
  file_unique_id: z.string().min(1),
  file_name: z.string().nullable().default(null),
  mime_type: z.string().nullable().default(null),
  file_size: z.number().int().nonnegative().nullable().default(null),
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
  duration: z.number().int().positive().nullable().default(null),
});

/** Message entity (mention positions / formatting hints). */
export const TelegramEntitySchema = z.object({
  type: z.string().min(1),
  offset: z.number().int().nonnegative(),
  length: z.number().int().nonnegative(),
  url: z.string().nullable().default(null),
  user: TelegramUserSchema.nullable().default(null),
});

/** Inline keyboard button. */
export const InlineKeyboardButtonSchema = z.object({
  text: z.string().min(1),
  callback_data: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
});

/** Inline keyboard markup (rows of buttons). */
export const InlineKeyboardMarkupSchema = z.object({
  inline_keyboard: z.array(z.array(InlineKeyboardButtonSchema)),
});
export type InlineKeyboardMarkup = z.infer<typeof InlineKeyboardMarkupSchema>;

/** A message (message / edited_message / business_message share this shape). */
export const TelegramMessageSchema = z.object({
  message_id: z.number().int().positive(),
  date: z.number().int().nonnegative(),
  edit_date: z.number().int().nonnegative().nullable().default(null),
  chat: TelegramChatSchema,
  from: TelegramUserSchema.nullable().default(null),
  text: z.string().nullable().default(null),
  caption: z.string().nullable().default(null),
  entities: z.array(TelegramEntitySchema).default([]),
  photo: z.array(TelegramFileSchema).default([]),
  document: TelegramFileSchema.nullable().default(null),
  audio: TelegramFileSchema.nullable().default(null),
  voice: TelegramFileSchema.nullable().default(null),
  video: TelegramFileSchema.nullable().default(null),
  reply_to_message: z.unknown().nullable().default(null),
  reply_markup: InlineKeyboardMarkupSchema.nullable().default(null),
  /** Telegram Business connection id (business messages only). */
  business_connection_id: z.string().nullable().default(null),
  /** Sent by the connected bot itself (self-echo). */
  via_bot: TelegramUserSchema.nullable().default(null),
});
export type TelegramMessage = z.infer<typeof TelegramMessageSchema>;

/** callback_query (inline keyboard taps). */
export const TelegramCallbackQuerySchema = z.object({
  id: z.string().min(1),
  from: TelegramUserSchema,
  data: z.string().nullable().default(null),
  message: TelegramMessageSchema.nullable().default(null),
});
export type TelegramCallbackQuery = z.infer<typeof TelegramCallbackQuerySchema>;

/** chat_member status change (user / my member updates). */
export const TelegramChatMemberUpdatedSchema = z.object({
  chat: TelegramChatSchema,
  from: TelegramUserSchema,
  date: z.number().int().nonnegative(),
  old_chat_member: z.object({ status: z.string(), user: TelegramUserSchema }),
  new_chat_member: z.object({ status: z.string(), user: TelegramUserSchema }),
});
export type TelegramChatMemberUpdated = z.infer<typeof TelegramChatMemberUpdatedSchema>;

/** The unified Update envelope. */
export const TelegramUpdateSchema = z.object({
  update_id: z.number().int().positive(),
  message: TelegramMessageSchema.nullable().default(null),
  edited_message: TelegramMessageSchema.nullable().default(null),
  business_message: TelegramMessageSchema.nullable().default(null),
  callback_query: TelegramCallbackQuerySchema.nullable().default(null),
  chat_member: TelegramChatMemberUpdatedSchema.nullable().default(null),
  my_chat_member: TelegramChatMemberUpdatedSchema.nullable().default(null),
});
export type TelegramUpdate = z.infer<typeof TelegramUpdateSchema>;

/** Which update kinds a connector wants (allowed_updates filter). */
export const TELEGRAM_UPDATE_KINDS = [
  'message',
  'edited_message',
  'business_message',
  'callback_query',
  'chat_member',
  'my_chat_member',
] as const;
export type TelegramUpdateKind = (typeof TELEGRAM_UPDATE_KINDS)[number];

/* ------------------------------------------------------------------ */
/* API response envelopes                                              */
/* ------------------------------------------------------------------ */

/** Bot API response envelope: { ok: true, result } | { ok: false, description }. */
export const TelegramResponseSchema = z.object({
  ok: z.boolean(),
  description: z.string().nullable().default(null),
});

/** getMe result (bot identity). */
export const TelegramMeSchema = z.object({
  id: z.number().int(),
  is_bot: z.literal(true),
  username: z.string().min(1),
  first_name: z.string().default(''),
});

/** sendMessage / sendPhoto / sendDocument result. */
export const TelegramMessageResultSchema = z.object({
  message_id: z.number().int().positive(),
  date: z.number().int().nonnegative(),
  chat: TelegramChatSchema,
  text: z.string().nullable().default(null),
});

/** getFile result (partial file path). */
export const TelegramGetFileResultSchema = z.object({
  file_id: z.string().min(1),
  file_unique_id: z.string().min(1),
  file_path: z.string().nullable().default(null),
  file_size: z.number().int().nonnegative().nullable().default(null),
});

/** Chat member snapshot (getChatMember). */
export const TelegramChatMemberResultSchema = z.object({
  status: z.string().min(1),
  user: TelegramUserSchema,
});

/** getChat result. */
export const TelegramChatResultSchema = z.object({
  id: z.number().int(),
  type: z.enum(['private', 'group', 'supergroup', 'channel']),
  title: z.string().nullable().default(null),
  username: z.string().nullable().default(null),
  first_name: z.string().nullable().default(null),
});

export type TelegramMe = z.infer<typeof TelegramMeSchema>;
export type TelegramMessageResult = z.infer<typeof TelegramMessageResultSchema>;
export type TelegramGetFileResult = z.infer<typeof TelegramGetFileResultSchema>;
export type TelegramChatResult = z.infer<typeof TelegramChatResultSchema>;

/** Connector configuration (validated from the registry config record). */
export const TelegramConnectorConfigSchema = z.object({
  /** Bot token from @BotFather. */
  botToken: z.string().min(1),
  /** API base (default https://api.telegram.org). */
  apiBase: z.string().default('https://api.telegram.org'),
  /** Update ingestion: 'polling' (getUpdates long poll) or 'webhook'. */
  mode: z.enum(['polling', 'webhook']).default('polling'),
  /** Long-poll timeout (seconds, default 25). */
  pollTimeoutS: z.number().int().positive().max(50).default(25),
  /** Webhook public URL (mode=webhook). */
  webhookUrl: z.string().nullable().default(null),
  /** Webhook secret token (X-Telegram-Bot-Api-Secret-Token). */
  webhookSecretToken: z.string().nullable().default(null),
  /** Message length cap before chunking (Telegram hard limit 4096). */
  maxMessageLength: z.number().int().positive().default(4096),
  /** Pause between empty polls (default 1s). */
  idleDelayMs: z.number().int().positive().default(1000),
  /** Persisted offset store key (cursor resume). */
  persistCursor: z.boolean().default(true),
});

export type TelegramConnectorConfig = z.infer<typeof TelegramConnectorConfigSchema>;
