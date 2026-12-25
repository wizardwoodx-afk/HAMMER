/**
 * Slack Web API surface (personal connector): every Slack REST call the
 * connector makes, issued through the PlatformClient port (real HTTP behind
 * the port; the scripted fake drives tests). Methods mirror api.slack.com:
 * auth.test, chat.postMessage, chat.postEphemeral, reactions.add/remove,
 * conversations.list/history/replies, users.list, files.info, and
 * apps.connections.open for Socket Mode bootstrapping.
 */
import type { PlatformClient } from '../platform-client.js';
import {
  SlackApiErrorSchema,
  SlackAppsConnectionsOpenResponseSchema,
  SlackAuthTestResponseSchema,
  SlackChatPostResponseSchema,
  SlackConversationsListResponseSchema,
  SlackFileObjectSchema,
  SlackHistoryResponseSchema,
  SlackUsersListResponseSchema,
  type SlackAuthTestResponse,
  type SlackChannel,
  type SlackFileObject,
  type SlackUser,
} from './schemas.js';
import { ConnectorPlatformError } from '../../core/errors/index.js';
import { z } from 'zod';

/** Minimal success shape for void-returning methods. */
const SlackVoidOkSchema = z.object({ ok: z.literal(true) });

/** One chat.postMessage call. */
export interface SlackPostMessageInput {
  channelId: string;
  /** Slack mrkdwn text (already converted from the normalized markdown). */
  text: string;
  /** Thread root ts when replying inside a thread. */
  threadTs?: string | null;
  /** Ephemeral target user (chat.postEphemeral instead of chat.postMessage). */
  ephemeralUserId?: string | null;
  /** Broadcast to the channel when replying in a thread. */
  replyBroadcast?: boolean;
  /** Slack metadata tag for idempotency/dedup. */
  metadata?: string | null;
  /** Suppress link unfurling (silent-ish sends). */
  unfurlMedia?: boolean;
}

/**
 * SlackWebApi — typed wrapper over the Web API. `call()` validates the
 * response against the schema AND checks Slack's `ok:false` convention
 * (Slack returns HTTP 200 with an error body for most app-level errors).
 */
export class SlackWebApi {
  constructor(private readonly http: PlatformClient) {}

  /** auth.test: bot identity + workspace (used on connect for self-id). */
  async authTest(signal?: AbortSignal): Promise<SlackAuthTestResponse> {
    return this.call('auth.test', {}, SlackAuthTestResponseSchema, signal);
  }

  /** apps.connections.open: bootstrap the Socket Mode websocket URL. */
  async openConnection(signal?: AbortSignal): Promise<string> {
    const res = await this.call('apps.connections.open', {}, SlackAppsConnectionsOpenResponseSchema, signal);
    return res.url;
  }

  /** chat.postMessage (or chat.postEphemeral when ephemeralUserId set). */
  async postMessage(input: SlackPostMessageInput, signal?: AbortSignal): Promise<{ channel: string; ts: string; text: string }> {
    const method = input.ephemeralUserId ? 'chat.postEphemeral' : 'chat.postMessage';
    const body: Record<string, unknown> = {
      channel: input.channelId,
      text: input.text,
      link_names: false,
      unfurl_media: input.unfurlMedia ?? true,
    };
    if (input.threadTs) body['thread_ts'] = input.threadTs;
    if (input.replyBroadcast) body['reply_broadcast'] = true;
    if (input.ephemeralUserId) body['user'] = input.ephemeralUserId;
    if (input.metadata) body['metadata'] = { event_type: 'rsirals_send', event_payload: { tag: input.metadata } };
    const res = await this.call(method, body, SlackChatPostResponseSchema, signal);
    return { channel: res.channel, ts: res.ts, text: res.message?.text ?? input.text };
  }

  /** chat.update: edit a previously sent message. */
  async chatUpdate(channelId: string, ts: string, text: string, signal?: AbortSignal): Promise<void> {
    await this.call('chat.update', { channel: channelId, ts, text }, SlackVoidOkSchema, signal);
  }

  /** chat.delete: tombstone a sent message. */
  async chatDelete(channelId: string, ts: string, signal?: AbortSignal): Promise<void> {
    await this.call('chat.delete', { channel: channelId, ts }, SlackVoidOkSchema, signal);
  }

  /** reactions.add: `name` without the colons (e.g. 'thumbsup'). */
  async addReaction(channelId: string, ts: string, name: string, signal?: AbortSignal): Promise<void> {
    await this.call('reactions.add', { channel: channelId, timestamp: ts, name }, SlackVoidOkSchema, signal);
  }

  /** reactions.remove. */
  async removeReaction(channelId: string, ts: string, name: string, signal?: AbortSignal): Promise<void> {
    await this.call('reactions.remove', { channel: channelId, timestamp: ts, name }, SlackVoidOkSchema, signal);
  }

  /** conversations.list (paginated via cursor until exhausted). */
  async listChannels(signal?: AbortSignal, maxPages = 10): Promise<SlackChannel[]> {
    const out: SlackChannel[] = [];
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const res = await this.call(
        'conversations.list',
        { types: 'public_channel,private_channel', limit: 200, cursor: cursor || undefined },
        SlackConversationsListResponseSchema,
        signal,
      );
      out.push(...res.channels);
      cursor = res.response_metadata?.next_cursor ?? '';
      if (cursor.length === 0) break;
    }
    return out;
  }

  /** users.list (paginated). */
  async listUsers(signal?: AbortSignal, maxPages = 10): Promise<SlackUser[]> {
    const out: SlackUser[] = [];
    let cursor = '';
    for (let page = 0; page < maxPages; page++) {
      const res = await this.call('users.list', { limit: 200, cursor: cursor || undefined }, SlackUsersListResponseSchema, signal);
      out.push(...res.members);
      cursor = res.response_metadata?.next_cursor ?? '';
      if (cursor.length === 0) break;
    }
    return out;
  }

  /** conversations.history (channel cursor = oldest ts to page after). */
  async channelHistory(channelId: string, opts: { cursor?: string | null; limit?: number } = {}, signal?: AbortSignal) {
    const res = await this.call(
      'conversations.history',
      { channel: channelId, limit: opts.limit ?? 50, cursor: opts.cursor || undefined },
      SlackHistoryResponseSchema,
      signal,
    );
    return { messages: res.messages, hasMore: res.has_more, cursor: res.response_metadata?.next_cursor ?? '' };
  }

  /** conversations.replies (thread timeline). */
  async threadReplies(channelId: string, threadTs: string, opts: { cursor?: string | null; limit?: number } = {}, signal?: AbortSignal) {
    const res = await this.call(
      'conversations.replies',
      { channel: channelId, ts: threadTs, limit: opts.limit ?? 50, cursor: opts.cursor || undefined },
      SlackHistoryResponseSchema,
      signal,
    );
    return { messages: res.messages, hasMore: res.has_more, cursor: res.response_metadata?.next_cursor ?? '' };
  }

  /** files.info: full file object for a shared file id (file links). */
  async fileInfo(fileId: string, signal?: AbortSignal): Promise<SlackFileObject> {
    const res = await this.call('files.info', { file: fileId }, zLoose({ file: true }), signal);
    return parseFile(res['file']);
  }

  /**
   * Core call: POST (Slack always accepts POST form or JSON; we send JSON)
   * + schema validation + Slack `ok:false` error mapping.
   */
  private async call<T>(
    method: string,
    body: Record<string, unknown>,
    schema: { parse: (input: unknown) => T },
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await this.http.request({ method: 'POST', path: `/${method}`, body, bucket: `slack:${method}` , signal });
    const json = res.json;
    if (json !== null && typeof json === 'object' && 'ok' in json) {
      if ((json as { ok: boolean }).ok === false) {
        const parsed = SlackApiErrorSchema.safeParse(json);
        const error = parsed.success ? parsed.data.error : 'unknown_error';
        throw new ConnectorPlatformError(`slack ${method} failed: ${error}`, 'slack', {
          platformCode: error,
          status: res.status,
          retryable: error === 'ratelimited' || error === 'service_unavailable',
        });
      }
    }
    return schema.parse(json);
  }
}

/** Minimal loose-object schema for files.info's wrapper. */
function zLoose(shape: Record<string, unknown>): { parse: (input: unknown) => Record<string, unknown> } {
  return {
    parse: (input: unknown): Record<string, unknown> => {
      if (input === null || typeof input !== 'object') {
        throw new ConnectorPlatformError('slack files.info returned a non-object payload', 'slack', { status: 200 });
      }
      const rec = input as Record<string, unknown>;
      for (const key of Object.keys(shape)) {
        if (!(key in rec)) {
          throw new ConnectorPlatformError(`slack files.info missing '${key}'`, 'slack', { status: 200 });
        }
      }
      return rec;
    },
  };
}

function parseFile(raw: unknown): SlackFileObject {
  return SlackFileObjectSchema.parse(raw);
}
