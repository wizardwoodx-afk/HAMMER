/**
 * Discord REST API surface (personal connector): every REST call the
 * connector makes through the PlatformClient port — channel messages CRUD,
 * reactions, bulk delete, typing, guild/DM channel listing, gateway URL
 * bootstrap, interaction callbacks and followups (Discord API v10).
 */
import type { PlatformClient } from '../platform-client.js';
import {
  DiscordChannelSchema,
  DiscordMessageSchema,
  type DiscordChannel,
  type DiscordMessage,
} from './schemas.js';
import { ConnectorPlatformError } from '../../core/errors/index.js';

/** Outbound message body (content + reply reference + silent flags). */
export interface DiscordMessageInput {
  channelId: string;
  content: string;
  /** Reply target message id (message_reference). */
  referenceMessageId?: string | null;
  /** Text-to-speech flag (silent = false by default). */
  tts?: boolean;
  /** Suppress push notification (silent sends). */
  suppressNotifications?: boolean;
}

/** REST API wrapper. */
export class DiscordRestApi {
  constructor(private readonly http: PlatformClient) {}

  /** GET /gateway/bot → the WSS URL to open. */
  async gatewayUrl(signal?: AbortSignal): Promise<string> {
    const res = await this.http.request<{ url: string }>({ method: 'GET', path: '/gateway/bot', bucket: 'discord:gateway' , signal });
    const json = res.json;
    if (json === null || typeof json.url !== 'string') {
      throw new ConnectorPlatformError('discord /gateway/bot missing url', 'discord', { status: res.status });
    }
    return json.url;
  }

  /** POST /channels/{id}/messages. */
  async createMessage(input: DiscordMessageInput, signal?: AbortSignal): Promise<DiscordMessage> {
    const body: Record<string, unknown> = { content: input.content, tts: input.tts ?? false };
    if (input.referenceMessageId) {
      body['message_reference'] = { message_id: input.referenceMessageId };
    }
    if (input.suppressNotifications) {
      body['flags'] = 4096; // SUPPRESS_NOTIFICATIONS
    }
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `/channels/${input.channelId}/messages`,
      body,
      bucket: 'discord:messages',
      signal,
    });
    return DiscordMessageSchema.parse(res.json);
  }

  /** PATCH /channels/{id}/messages/{mid}. */
  async editMessage(channelId: string, messageId: string, content: string, signal?: AbortSignal): Promise<DiscordMessage> {
    const res = await this.http.request<unknown>({
      method: 'PATCH',
      path: `/channels/${channelId}/messages/${messageId}`,
      body: { content },
      bucket: 'discord:messages',
      signal,
    });
    return DiscordMessageSchema.parse(res.json);
  }

  /** DELETE /channels/{id}/messages/{mid}. */
  async deleteMessage(channelId: string, messageId: string, signal?: AbortSignal): Promise<void> {
    await this.http.request({ method: 'DELETE', path: `/channels/${channelId}/messages/${messageId}`, bucket: 'discord:messages', signal });
  }

  /** POST /channels/{id}/messages/bulk-delete (2-100 ids). */
  async bulkDelete(channelId: string, messageIds: readonly string[], signal?: AbortSignal): Promise<void> {
    if (messageIds.length < 2 || messageIds.length > 100) {
      throw new ConnectorPlatformError(`bulk delete requires 2-100 message ids (got ${messageIds.length})`, 'discord', { status: 400 });
    }
    await this.http.request({
      method: 'POST',
      path: `/channels/${channelId}/messages/bulk-delete`,
      body: { messages: [...messageIds] },
      bucket: 'discord:messages',
      signal,
    });
  }

  /** PUT /channels/{id}/messages/{mid}/reactions/{emoji}/@me. */
  async addReaction(channelId: string, messageId: string, emoji: string, signal?: AbortSignal): Promise<void> {
    await this.http.request({
      method: 'PUT',
      path: `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/%40me`,
      bucket: 'discord:reactions',
      signal,
    });
  }

  /** DELETE /channels/{id}/messages/{mid}/reactions/{emoji}/@me. */
  async removeReaction(channelId: string, messageId: string, emoji: string, signal?: AbortSignal): Promise<void> {
    await this.http.request({
      method: 'DELETE',
      path: `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/%40me`,
      bucket: 'discord:reactions',
      signal,
    });
  }

  /** POST /channels/{id}/typing. */
  async triggerTyping(channelId: string, signal?: AbortSignal): Promise<void> {
    await this.http.request({ method: 'POST', path: `/channels/${channelId}/typing`, bucket: 'discord:typing', signal });
  }

  /** GET /guilds/{gid}/channels (guild text channels + threads). */
  async listGuildChannels(guildId: string, signal?: AbortSignal): Promise<DiscordChannel[]> {
    const res = await this.http.request<unknown[]>({ method: 'GET', path: `/guilds/${guildId}/channels`, bucket: 'discord:guilds', signal });
    const list = Array.isArray(res.json) ? res.json : [];
    return list.map((raw) => DiscordChannelSchema.parse(raw));
  }

  /** GET /users/@me/channels (DM channels the bot participates in). */
  async listDmChannels(signal?: AbortSignal): Promise<DiscordChannel[]> {
    const res = await this.http.request<unknown[]>({ method: 'GET', path: '/users/@me/channels', bucket: 'discord:users', signal });
    const list = Array.isArray(res.json) ? res.json : [];
    return list.map((raw) => DiscordChannelSchema.parse(raw));
  }

  /** GET /channels/{id}/messages (history page, before-cursor). */
  async channelHistory(channelId: string, opts: { before?: string | null; limit?: number } = {}, signal?: AbortSignal): Promise<{ messages: DiscordMessage[]; hasMore: boolean }> {
    const limit = opts.limit ?? 50;
    const res = await this.http.request<unknown[]>({
      method: 'GET',
      path: `/channels/${channelId}/messages`,
      query: { limit, before: opts.before ?? undefined },
      bucket: 'discord:messages',
      signal,
    });
    const list = Array.isArray(res.json) ? res.json : [];
    const messages = list.map((raw) => DiscordMessageSchema.parse(raw));
    return { messages, hasMore: messages.length === limit };
  }
}

/* ------------------------------------------------------------------ */
/* Interaction callbacks (unauthenticated) + followups                */
/* ------------------------------------------------------------------ */

/** Callback response types (§Interactions). */
export const INTERACTION_CALLBACK = {
  /** Reply with a message immediately. */
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  /** ACK without a message; content arrives via followup. */
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
} as const;

/** One followup / initial message body. */
export interface InteractionMessageBody {
  content: string;
  /** Visible only to the invoking user. */
  ephemeral?: boolean;
}

/**
 * InteractionEndpoint — the unauthenticated callback + followup surface for
 * one INTERACTION_CREATE: ACK first (Discord requires a 3s response), then
 * optionally follow up through the application webhook.
 */
export class InteractionEndpoint {
  constructor(
    private readonly http: PlatformClient,
    private readonly interaction: { id: string; token: string; applicationId: string },
  ) {}

  /** ACK the interaction (deferred or with an immediate message). */
  async ack(body: InteractionMessageBody | null, signal?: AbortSignal): Promise<void> {
    const payload =
      body === null
        ? { type: INTERACTION_CALLBACK.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: null }
        : {
            type: INTERACTION_CALLBACK.CHANNEL_MESSAGE_WITH_SOURCE,
            data: { content: body.content, flags: body.ephemeral ? 64 : 0 },
          };
    await this.http.request({
      method: 'POST',
      path: `/interactions/${this.interaction.id}/${this.interaction.token}/callback`,
      body: payload,
      bucket: 'discord:interactions',
      signal,
    });
  }

  /** Followup after a deferred ACK (or a second message after a reply). */
  async followup(body: InteractionMessageBody, signal?: AbortSignal): Promise<void> {
    await this.http.request({
      method: 'POST',
      path: `/webhooks/${this.interaction.applicationId}/${this.interaction.token}`,
      body: { content: body.content, flags: body.ephemeral ? 64 : 0 },
      bucket: 'discord:interactions',
      signal,
    });
  }
}
