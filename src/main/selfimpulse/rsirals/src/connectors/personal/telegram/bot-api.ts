/**
 * Telegram Bot API surface (personal connector): Telegraf-style methods over
 * the PlatformClient port — getUpdates (offset-cursored), sendMessage /
 * sendPhoto / sendDocument (with reply markup), editMessageText,
 * answerCallbackQuery, getMe, getChat / getChatMember, setWebhook /
 * deleteWebhook, and getFile (file download bootstrap). Every response is
 * validated against the Bot API envelope ({ ok, result, description }).
 */
import type { PlatformClient } from '../platform-client.js';
import { ConnectorPlatformError } from '../../core/errors/index.js';
import type { InlineKeyboardMarkup, TelegramChatResult, TelegramGetFileResult, TelegramMe, TelegramMessageResult, TelegramUpdate } from './schemas.js';
import {
  TelegramChatMemberResultSchema,
  TelegramChatResultSchema,
  TelegramGetFileResultSchema,
  TelegramMeSchema,
  TelegramMessageResultSchema,
  TelegramUpdateSchema,
  type TelegramUpdateKind,
} from './schemas.js';

/** Outbound message options (sendMessage). */
export interface TelegramSendOptions {
  chatId: string;
  /** Markdown text (converted to MarkdownV2 by the mapper; raw when null). */
  markdown: string;
  /** Pre-rendered MarkdownV2 text (takes precedence over markdown). */
  markdownV2?: string;
  /** Reply target message id. */
  replyToMessageId?: number | null;
  /** Inline keyboard markup. */
  keyboard?: InlineKeyboardMarkup | null;
  /** Disable push notification (silent). */
  disableNotification?: boolean;
}

/** Photo / document send options. */
export interface TelegramMediaOptions {
  chatId: string;
  /** Platform file_id of a previously uploaded file (uploadRef). */
  fileId: string;
  caption?: string;
  keyboard?: InlineKeyboardMarkup | null;
  disableNotification?: boolean;
}

/**
 * TelegramBotApi — typed wrapper. `call` unwraps the Bot API envelope: an
 * `ok:false` body is HTTP 200 but maps to ConnectorPlatformError with the
 * API's description (e.g. 'Too Many Requests' carries retry_after).
 */
export class TelegramBotApi {
  constructor(private readonly http: PlatformClient) {}

  /** getMe: bot identity (self id + username). */
  async getMe(signal?: AbortSignal): Promise<TelegramMe> {
    return this.call('getMe', {}, TelegramMeSchema, signal);
  }

  /**
   * getUpdates: long poll for updates. `offset` = update_id of the LAST
   * processed update + 1 (the cursor contract of the core LongPollTransport).
   */
  async getUpdates(offset: number | null, timeoutS: number, signal?: AbortSignal): Promise<{ updates: TelegramUpdate[]; nextOffset: number | null }> {
    const body: Record<string, unknown> = { timeout: timeoutS, limit: 100 };
    if (offset !== null) body['offset'] = offset;
    const result = await this.call('getUpdates', body, TelegramUpdateSchema.array(), signal);
    let nextOffset: number | null = null;
    for (const update of result) {
      nextOffset = Math.max(nextOffset ?? 0, update.update_id + 1);
    }
    return { updates: result, nextOffset };
  }

  /** sendMessage (MarkdownV2 parse mode). */
  async sendMessage(opts: TelegramSendOptions, signal?: AbortSignal): Promise<TelegramMessageResult> {
    const body: Record<string, unknown> = {
      chat_id: opts.chatId,
      text: opts.markdownV2 ?? opts.markdown,
      parse_mode: 'MarkdownV2',
    };
    if (opts.replyToMessageId !== null && opts.replyToMessageId !== undefined) body['reply_to_message_id'] = opts.replyToMessageId;
    if (opts.keyboard) body['reply_markup'] = opts.keyboard;
    if (opts.disableNotification) body['disable_notification'] = true;
    return this.call('sendMessage', body, TelegramMessageResultSchema, signal);
  }

  /** sendPhoto by file_id. */
  async sendPhoto(opts: TelegramMediaOptions, signal?: AbortSignal): Promise<TelegramMessageResult> {
    const body: Record<string, unknown> = { chat_id: opts.chatId, photo: opts.fileId };
    if (opts.caption) body['caption'] = opts.caption;
    if (opts.keyboard) body['reply_markup'] = opts.keyboard;
    if (opts.disableNotification) body['disable_notification'] = true;
    return this.call('sendPhoto', body, TelegramMessageResultSchema, signal);
  }

  /** sendDocument by file_id. */
  async sendDocument(opts: TelegramMediaOptions, signal?: AbortSignal): Promise<TelegramMessageResult> {
    const body: Record<string, unknown> = { chat_id: opts.chatId, document: opts.fileId };
    if (opts.caption) body['caption'] = opts.caption;
    if (opts.keyboard) body['reply_markup'] = opts.keyboard;
    if (opts.disableNotification) body['disable_notification'] = true;
    return this.call('sendDocument', body, TelegramMessageResultSchema, signal);
  }

  /** editMessageText (message_id form). */
  async editMessageText(chatId: string, messageId: number, markdownV2: string, keyboard?: InlineKeyboardMarkup | null, signal?: AbortSignal): Promise<void> {
    const body: Record<string, unknown> = { chat_id: chatId, message_id: messageId, text: markdownV2, parse_mode: 'MarkdownV2' };
    if (keyboard) body['reply_markup'] = keyboard;
    await this.call('editMessageText', body, TelegramMessageResultSchema.nullable(), signal);
  }

  /** deleteMessage. */
  async deleteMessage(chatId: string, messageId: number, signal?: AbortSignal): Promise<void> {
    await this.call('deleteMessage', { chat_id: chatId, message_id: messageId }, zUnknownNull(), signal);
  }

  /** answerCallbackQuery (stops the client-side spinner). */
  async answerCallbackQuery(callbackQueryId: string, text?: string, signal?: AbortSignal): Promise<void> {
    const body: Record<string, unknown> = { callback_query_id: callbackQueryId };
    if (text) body['text'] = text;
    await this.call('answerCallbackQuery', body, zUnknownNull(), signal);
  }

  /** getChat (chat enumeration). */
  async getChat(chatId: string, signal?: AbortSignal): Promise<TelegramChatResult> {
    return this.call('getChat', { chat_id: chatId }, TelegramChatResultSchema, signal);
  }

  /** getChatMember. */
  async getChatMember(chatId: string, userId: number, signal?: AbortSignal): Promise<{ status: string; userId: number }> {
    const member = await this.call(
      'getChatMember',
      { chat_id: chatId, user_id: userId },
      TelegramChatMemberResultSchema,
      signal,
    );
    return { status: member.status, userId: member.user.id };
  }

  /** getFile: resolves a file_id into a partial download path. */
  async getFile(fileId: string, signal?: AbortSignal): Promise<TelegramGetFileResult> {
    return this.call('getFile', { file_id: fileId }, TelegramGetFileResultSchema, signal);
  }

  /** setWebhook (secret token verification, drop pending updates optional). */
  async setWebhook(url: string, secretToken: string | null, signal?: AbortSignal): Promise<void> {
    const body: Record<string, unknown> = { url, allowed_updates: ['message', 'edited_message', 'business_message', 'callback_query', 'chat_member', 'my_chat_member'] };
    if (secretToken !== null) body['secret_token'] = secretToken;
    await this.call('setWebhook', body, zUnknownNull(), signal);
  }

  /** deleteWebhook (switch back to polling). */
  async deleteWebhook(signal?: AbortSignal): Promise<void> {
    await this.call('deleteWebhook', { drop_pending_updates: false }, zUnknownNull(), signal);
  }

  /* ---------------- internals ---------------- */

  private async call<T>(method: string, body: Record<string, unknown>, schema: { parse: (input: unknown) => T }, signal?: AbortSignal): Promise<T> {
    // apiBase carries the /bot<token> segment (set by the connector); each
    // method is one path segment below it (core.telegram.org/bots/api#authorizing-your-bot).
    const res = await this.http.request<unknown>({ method: 'POST', path: `/${method}`, body, bucket: `telegram:${method}`, signal });
    const envelope = res.json as { ok?: boolean; result?: unknown; description?: string } | null;
    if (envelope === null || typeof envelope !== 'object' || typeof envelope.ok !== 'boolean') {
      throw new ConnectorPlatformError(`telegram ${method} returned a malformed envelope`, 'telegram', { status: res.status });
    }
    if (!envelope.ok) {
      const description = typeof envelope.description === 'string' ? envelope.description : 'unknown error';
      throw new ConnectorPlatformError(`telegram ${method} failed: ${description}`, 'telegram', {
        platformCode: description,
        status: res.status,
        retryable: /too many requests|retry/i.test(description),
        details: { method },
      });
    }
    return schema.parse(envelope.result);
  }
}

/** The update kinds the connector subscribes to (allowed_updates). */
export function allowedUpdateKinds(): readonly TelegramUpdateKind[] {
  return ['message', 'edited_message', 'business_message', 'callback_query', 'chat_member', 'my_chat_member'];
}

/** Trivial "any JSON is fine" schema for void endpoints. */
function zUnknownNull(): { parse: (input: unknown) => unknown } {
  return { parse: (input: unknown) => input };
}
