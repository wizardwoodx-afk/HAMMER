/**
 * Telegram personal connector: Telegraf-style Bot API over the PlatformClient
 * port with two ingestion modes — getUpdates long polling through the core
 * LongPollTransport (offset cursor persisted for resume) or webhook mode via
 * setWebhook + the secret-token receiver. Full bidirectional mapping with
 * MarkdownV2 escaping, inline keyboards + callback queries, business-mode
 * messages, chat member presence events, file downloads (getFile → binary),
 * chunking at 4096 chars, rate limits via the core RateLimitQueue, and the
 * safety gate + audit through the core ConnectorSafetyBridge.
 */
import {
  ConnectorStateError,
  ConnectorValidationError,
  toConnectorError,
} from '../../core/errors/index.js';
import type {
  ChannelConnector,
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorHealth,
  ConnectorMetadata,
  EventSubscription,
  MessageTarget,
  MessageHistoryPage,
  ReactionInput,
  UserPresence,
} from '../../core/ports.js';
import type {
  ChannelInfo,
  NormalizedMessage,
  NormalizedMention,
  SendResult,
  SendMessageInput,
} from '../../core/schemas/message.js';
import { NormalizedMessageSchema } from '../../core/schemas/message.js';
import type { ConnectorEvent } from '../../core/schemas/events.js';
import type { ConnectorSafetyBridge } from '../../core/safety-bridge/bridge.js';
import { ConnectionStateMachine } from '../../core/connection/state-machine.js';
import { LongPollTransport, type PollFn, type TransportClock } from '../../core/connection/transports.js';
import { MemoryCursorStore, ResumeTracker } from '../../core/connection/cursor.js';
import { RateLimitQueue, PRIORITY } from '../../core/ratelimits/limiter.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { planChunks } from '../../core/message-mapping/chunking.js';
import { applyDelete, applyEdit } from '../../core/message-mapping/edits.js';
import { buildSafetyBridge, ConnectorEventFanout, realClock, type ManualClock } from '../connector-base.js';
import { FetchPlatformClient, type PlatformClient } from '../platform-client.js';
import {
  TelegramConnectorConfigSchema,
  type InlineKeyboardMarkup,
  type TelegramConnectorConfig,
  type TelegramUpdate,
} from './schemas.js';
import { TelegramBotApi } from './bot-api.js';
import { TelegramWebhookReceiver } from './webhook.js';
import {
  parseTelegramUpdate,
  telegramCallbackToNormalized,
  telegramEscapeChunk,
  telegramMemberStatusToPresence,
  telegramMessageToNormalized,
  telegramSendPayload,
} from './mapper.js';

/** Binary download port (getFile follow-up). */
export type FileDownloadPort = (url: string, signal?: AbortSignal) => Promise<Uint8Array>;

/** Fetch-backed default download (media bytes). */
export const fetchFileDownloader: FileDownloadPort = async (url, signal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new ConnectorStateError(`telegram file download failed: ${response.status}`, 'telegram', 'connected', 'connected');
  }
  return new Uint8Array(await response.arrayBuffer());
};

/** Injected transports (config keys; tests provide scripted fakes). */
export interface TelegramTransportInjection {
  http?: PlatformClient;
  /** Overrides the long-poll source entirely (tests script rounds directly). */
  poll?: PollFn;
  clock?: ManualClock;
  download?: FileDownloadPort;
}

/** Capabilities of the Telegram personal connector. */
export function telegramCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: false, // Bot API has no typing indicator for bots
    threads: false, // no threads in Bot API (forum topics are separate)
    reactions: false, // reaction API is not part of the public bot API
    presence: false,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: true,
    mentionLookup: true,
    dataRecords: false,
    fileUpload: false, // sends reference existing file_ids (uploadRef)
    history: false,
    maxMessageLength,
    maxAttachments: 10,
    maxFileSizeBytes: 20 * 1024 * 1024, // Bot API download cap 20 MiB
  };
}

/** Metadata descriptor. */
export function telegramMetadata(): ConnectorMetadata {
  return {
    platformId: 'telegram',
    displayName: 'Telegram (personal bot)',
    description: 'Telegraf-style Bot API connector: polling or webhook, MarkdownV2, inline keyboards',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['bot-token'],
    features: ['long-polling', 'webhook', 'markdownv2', 'inline-keyboards', 'callback-queries', 'business-messages', 'file-download', 'chat-member-events'],
    docsUrl: 'https://core.telegram.org/bots/api',
  };
}

/**
 * TelegramConnector — implements the ChannelConnector port. Inbound:
 * getUpdates long poll (core LongPollTransport with persisted offset cursor)
 * or webhook deliveries (secret-token receiver). Outbound: sendMessage /
 * sendPhoto / sendDocument / editMessageText through the rate-limited queue,
 * all gated by the safety bridge.
 */
export class TelegramConnector implements ChannelConnector {
  readonly id: string;
  readonly mode = 'personal' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = telegramMetadata();

  private readonly config: TelegramConnectorConfig;
  private readonly fanout: ConnectorEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly http: PlatformClient;
  private readonly api: TelegramBotApi;
  private readonly queue: RateLimitQueue;
  private readonly rateModel: RateLimitModel;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: ManualClock | typeof realClock;
  private readonly injection: TelegramTransportInjection;
  private readonly tracker: ResumeTracker;
  private readonly cursorStore = new MemoryCursorStore();
  private poll: LongPollTransport | null = null;
  private webhook: TelegramWebhookReceiver | null = null;
  private selfBotId = 0;
  /** chat id string → chat info (warmed by getChat + inbound messages). */
  private readonly chatCache = new Map<string, ChannelInfo>();
  private readonly outboundById = new Map<string, NormalizedMessage>();
  private callbackHandler: ((query: { id: string; data: string; chatId: string; messageId: string }) => Promise<string> | string) | null = null;

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = TelegramConnectorConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid telegram connector config', 'telegram', parsed.error.issues.map((i) => ({ path: String(i.path), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = telegramCapabilities(this.config.maxMessageLength);
    this.injection = extractInjection(ctx.config);
    this.clock = this.injection.clock ?? realClock;
    this.bridge = buildSafetyBridge('telegram', ctx.config);
    this.rateModel = new RateLimitModel('telegram', () => this.clock.now());
    this.http =
      this.injection.http ??
      new FetchPlatformClient({
        apiBase: `${this.config.apiBase}/bot${this.config.botToken}`,
        platform: 'telegram',
        rateModel: this.rateModel,
      });
    this.api = new TelegramBotApi(this.http);
    this.tracker = new ResumeTracker('telegram', this.cursorStore, 'getUpdates-offset');
    this.fanout = new ConnectorEventFanout(ctx);
    this.queue = new RateLimitQueue({
      platform: 'telegram',
      clock: { now: () => this.clock.now(), sleep: (ms, signal) => this.clock.sleep(ms, signal) },
      callsPerSecond: 25, // Bot API ~30 msg/s broadcast cap, conservatively smoothed
      onRateLimit: (event) => {
        void this.bridge.recordRateLimitHit(event, this.id);
        this.fanout.emit(event);
      },
    });
    this.sm = new ConnectionStateMachine({
      platform: 'telegram',
      onTransition: (event) => this.fanout.emit(event),
      clock: () => this.clock.now(),
    });
  }

  /* ---------------- lifecycle ---------------- */

  /** Connect: getMe, then start polling or register the webhook. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await this.bridge.recordLifecycle('connect', { instanceId: this.id, mode: this.config.mode }, this.id);
    try {
      const me = await this.queue.submit(() => this.api.getMe(signal), { priority: PRIORITY.interactive, bucket: 'telegram:getMe' });
      this.selfBotId = me.id;
      this.warmChat(`-${this.selfBotId}`, { type: 'channel', title: `${me.username} channel`, username: me.username, first_name: null });
      if (this.config.mode === 'webhook') {
        if (this.config.webhookUrl === null || this.config.webhookSecretToken === null) {
          throw new ConnectorValidationError('webhook mode requires webhookUrl + webhookSecretToken', 'telegram', []);
        }
        await this.queue.submit(() => this.api.setWebhook(this.config.webhookUrl!, this.config.webhookSecretToken, signal), { priority: PRIORITY.interactive, bucket: 'telegram:setWebhook' });
        this.webhook = new TelegramWebhookReceiver({
          secretToken: this.config.webhookSecretToken,
          clock: this.clock,
          onFrame: (frame) => this.handleUpdateFrame(frame.data, frame.at),
          onRejected: (delivery) => {
            this.sm.markDegraded(`webhook rejected: ${delivery.reason}`);
          },
        });
      } else {
        const initialCursor = this.config.persistCursor ? await this.tracker.current() : null;
        const pollFn: PollFn = async (cursor, pollSignal) => {
          const offset = cursor !== null ? Number(cursor) : null;
          const { updates, nextOffset } = await this.queue.submit(
            () => this.api.getUpdates(offset, this.config.pollTimeoutS, pollSignal),
            { priority: PRIORITY.background, bucket: 'telegram:getUpdates' },
          );
          if (nextOffset !== null) {
            await this.tracker.advance(String(nextOffset), this.clock.now());
          }
          return {
            events: updates.map((u) => JSON.stringify(u)),
            cursor: nextOffset !== null ? String(nextOffset) : cursor,
          };
        };
        this.poll = new LongPollTransport({
          platform: 'telegram',
          poll: this.injection.poll ?? pollFn,
          clock: this.clock as TransportClock,
          idleDelayMs: this.config.idleDelayMs,
          initialCursor,
          onFrame: (frame) => this.handleUpdateFrame(frame.data, frame.at),
          onLifecycle: (event) => {
            if (event.kind === 'error') this.sm.markDegraded(`poll error: ${event.detail ?? ''}`);
          },
          signal,
        });
        void this.poll.start(signal).catch(() => undefined);
      }
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'telegram');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  /** Disconnect: stop the poller or remove the webhook (idempotent). */
  async disconnect(reason = 'user-request'): Promise<void> {
    this.poll?.stop();
    this.poll = null;
    if (this.config.mode === 'webhook' && this.sm.current === 'connected') {
      try {
        await this.queue.submit(() => this.api.deleteWebhook(), { priority: PRIORITY.interactive, bucket: 'telegram:deleteWebhook' });
      } catch {
        // best effort: platform may already be down
      }
    }
    this.webhook = null;
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
    await this.bridge.recordLifecycle('disconnect', { reason }, this.id);
  }

  /** Health snapshot (never throws). */
  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      return { status: 'healthy', detail: `bot ${this.selfBotId}`, checkedAt: this.clock.now(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') {
      return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock.now() };
    }
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock.now() };
  }

  /* ---------------- outbound ---------------- */

  /** Send a message: chunk markdown at 4096, escape each chunk to MarkdownV2. */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutboundMessage(input, { traceId: this.id });
    const plan = planChunks(input.text, 'telegram', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const escaped = telegramEscapeChunk(chunk.text);
      const posted = await this.queue.submit(
        () =>
          this.api.sendMessage(
            {
              chatId: input.channelId,
              markdown: chunk.text,
              markdownV2: escaped,
              replyToMessageId: count === 1 && input.parentId !== null ? Number(input.parentId) : null,
              disableNotification: input.silent,
            },
            signal,
          ),
        { priority: PRIORITY.userMessage, bucket: 'telegram:sendMessage' },
      );
      const message = this.toOutboundEnvelope(input, String(posted.message_id), chunk.text, count === 1 ? input.attachments : []);
      this.outboundById.set(message.id, message);
      last = message;
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /** Platform extension: sendMessage with an inline keyboard. */
  async sendMessageWithKeyboard(input: SendMessageInput, keyboard: InlineKeyboardMarkup, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutboundMessage(input, { traceId: this.id });
    const { text, replyToMessageId } = telegramSendPayload(input);
    const posted = await this.queue.submit(
      () =>
        this.api.sendMessage(
          { chatId: input.channelId, markdown: input.text, markdownV2: text, replyToMessageId, keyboard, disableNotification: input.silent },
          signal,
        ),
      { priority: PRIORITY.userMessage, bucket: 'telegram:sendMessage' },
    );
    const message = this.toOutboundEnvelope(input, String(posted.message_id), input.text, input.attachments);
    this.outboundById.set(message.id, message);
    this.fanout.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    return { messageId: message.id, message, chunked: false, chunkCount: 1 };
  }

  /** Platform extension: send a photo by file_id (uploadRef). */
  async sendPhoto(chatId: string, fileId: string, caption?: string, keyboard?: InlineKeyboardMarkup, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound(
      { kind: 'tool-call', name: 'connector.telegram.sendMessage', params: { chatId, fileId: fileId.slice(0, 12) } },
      { traceId: this.id },
    );
    const posted = await this.queue.submit(() => this.api.sendPhoto({ chatId, fileId, caption, keyboard }, signal), { priority: PRIORITY.userMessage, bucket: 'telegram:sendPhoto' });
    const message = this.toOutboundEnvelope(
      { channelId: chatId, text: caption ?? '', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null },
      String(posted.message_id),
      caption ?? '',
      [],
    );
    this.outboundById.set(message.id, message);
    this.fanout.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    return { messageId: message.id, message, chunked: false, chunkCount: 1 };
  }

  /** Platform extension: send a document by file_id. */
  async sendDocument(chatId: string, fileId: string, caption?: string, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound(
      { kind: 'tool-call', name: 'connector.telegram.sendMessage', params: { chatId, fileId: fileId.slice(0, 12) } },
      { traceId: this.id },
    );
    const posted = await this.queue.submit(() => this.api.sendDocument({ chatId, fileId, caption }, signal), { priority: PRIORITY.userMessage, bucket: 'telegram:sendDocument' });
    const message = this.toOutboundEnvelope(
      { channelId: chatId, text: caption ?? '', threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null },
      String(posted.message_id),
      caption ?? '',
      [],
    );
    this.outboundById.set(message.id, message);
    this.fanout.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    return { messageId: message.id, message, chunked: false, chunkCount: 1 };
  }

  /** Edit a sent message (editMessageText, 48h window). */
  async editMessage(target: MessageTarget & { messageId: string }, text: string, signal?: AbortSignal): Promise<NormalizedMessage> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.telegram.editMessage', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    const escaped = telegramEscapeChunk(text);
    await this.queue.submit(() => this.api.editMessageText(target.channelId, Number(target.messageId), escaped, null, signal), { priority: PRIORITY.userMessage, bucket: 'telegram:editMessageText' });
    const base = this.outboundById.get(target.messageId) ?? this.toOutboundEnvelope(
      { channelId: target.channelId, text, threadId: target.threadId ?? null, parentId: target.parentId ?? null, attachments: [], mentions: [], silent: false, clientTag: null },
      target.messageId,
      text,
      [],
    );
    const edited = applyEdit(base, text, this.clock.now()).message;
    this.outboundById.set(edited.id, edited);
    this.fanout.emit({ type: 'message.edited', messageId: edited.id, platform: 'telegram', channelId: target.channelId, newText: text, editedAt: edited.editedAt ?? this.clock.now() });
    return edited;
  }

  /** Delete a sent message (deleteMessage). */
  async deleteMessage(target: MessageTarget & { messageId: string }, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.telegram.deleteMessage', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    await this.queue.submit(() => this.api.deleteMessage(target.channelId, Number(target.messageId), signal), { priority: PRIORITY.userMessage, bucket: 'telegram:deleteMessage' });
    const existing = this.outboundById.get(target.messageId);
    if (existing) {
      const { message, event } = applyDelete(existing, this.clock.now());
      this.outboundById.set(message.id, message);
      this.fanout.emit(event);
    } else {
      this.fanout.emit({ type: 'message.deleted', messageId: target.messageId, platform: 'telegram', channelId: target.channelId, threadId: null, deletedAt: this.clock.now() });
    }
  }

  /** Typing: Bot API has no typing indicator for bots — documented no-op. */
  async setTyping(_channelId?: string, _threadId?: string | null, _durationMs?: number): Promise<void> {
    return;
  }

  /** Reactions are not in the public Bot API — throws (capability false). */
  async addReaction(_input?: ReactionInput, _signal?: AbortSignal): Promise<void> {
    throw new ConnectorStateError('telegram Bot API has no reaction endpoint', 'telegram', this.sm.current, 'connected');
  }

  /** Reactions are not in the public Bot API — throws (capability false). */
  async removeReaction(_input?: ReactionInput, _signal?: AbortSignal): Promise<void> {
    throw new ConnectorStateError('telegram Bot API has no reaction endpoint', 'telegram', this.sm.current, 'connected');
  }

  /* ---------------- enumeration + lookup ---------------- */

  /** List known chats (warmed from inbound traffic; getChat refresh). */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    const out: ChannelInfo[] = [];
    for (const [chatId, info] of this.chatCache) {
      void chatId;
      void signal;
      out.push(info);
    }
    return out;
  }

  /** Resolve @username → chat id via the chat cache (Bot API has no user search). */
  async resolveMention(query: { username?: string; platformUserId?: string }): Promise<NormalizedMention | null> {
    if (query.username !== undefined) {
      for (const [chatId, info] of this.chatCache) {
        if (info.name === query.username || info.name === `@${query.username}`) {
          return { platformUserId: chatId, username: query.username, displayName: info.name, broadcast: false, channelId: null };
        }
      }
      return null;
    }
    if (query.platformUserId !== undefined && this.chatCache.has(query.platformUserId)) {
      return { platformUserId: query.platformUserId, username: this.chatCache.get(query.platformUserId)!.name, displayName: null, broadcast: false, channelId: null };
    }
    return null;
  }

  /* ---------------- events ---------------- */

  /** Subscribe to connector events. */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  /** Register a callback-query handler (returns the answerCallbackQuery text). */
  onCallbackQuery(handler: (query: { id: string; data: string; chatId: string; messageId: string }) => Promise<string> | string): void {
    this.callbackHandler = handler;
  }

  /** Webhook mode: feed one verified HTTP delivery (host adapter calls this). */
  webhookReceiver(): TelegramWebhookReceiver | null {
    return this.webhook;
  }

  /* ---------------- history + presence ---------------- */

  /** History requires MTProto (Bot API has no getHistory) — throws. */
  async fetchHistory(_channelId?: string, _opts?: { cursor?: string | null; limit?: number }): Promise<MessageHistoryPage> {
    throw new ConnectorStateError('telegram Bot API has no history endpoint', 'telegram', this.sm.current, 'connected');
  }

  /** Presence: only chat_member events map (member=online, left=offline). */
  async presence(userIds: readonly string[]): Promise<UserPresence[]> {
    return userIds.map((id) => ({ platformUserId: id, status: this.presenceCache.get(id) ?? 'offline' }));
  }

  private readonly presenceCache = new Map<string, 'online' | 'offline'>();

  /** Update delivery status of an outbound message. */
  updateDeliveryStatus(_channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundById.get(messageId);
    if (!existing) return;
    this.outboundById.set(messageId, { ...existing, delivery: { status, at: at ?? this.clock.now(), error: null } });
  }

  /* ---------------- platform extensions ---------------- */

  /** Download a file: getFile → file_path → binary bytes. */
  async downloadFile(fileId: string, signal?: AbortSignal): Promise<{ filename: string; bytes: Uint8Array; mimeType: string }> {
    this.sm.requireState('connected', 'degraded');
    const file = await this.queue.submit(() => this.api.getFile(fileId, signal), { priority: PRIORITY.interactive, bucket: 'telegram:getFile' });
    if (file.file_path === null) {
      throw new ConnectorStateError(`telegram file '${fileId}' has no downloadable path`, 'telegram', this.sm.current, 'connected');
    }
    const url = `${this.config.apiBase}/file/bot${this.config.botToken}/${file.file_path}`;
    const bytes = await (this.injection.download ?? fetchFileDownloader)(url, signal);
    const filename = file.file_path.split('/').pop() ?? file.file_unique_id;
    const ext = filename.includes('.') ? filename.split('.').pop()! : '';
    const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : ext === 'mp3' || ext === 'ogg' ? 'audio/ogg' : ext === 'mp4' ? 'video/mp4' : 'application/octet-stream';
    return { filename, bytes, mimeType };
  }

  /** Persisted offset cursor (resume + tests). */
  get resumeCursor(): string | null {
    return this.poll?.resumeCursor ?? null;
  }

  /* ---------------- internals ---------------- */

  /** Handle one raw update JSON (from polling frames or webhook deliveries). */
  private handleUpdateFrame(data: string, at: number): void {
    let update: TelegramUpdate;
    try {
      update = parseTelegramUpdate(JSON.parse(data));
    } catch (e) {
      this.sm.markDegraded(`malformed telegram update: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (update.message !== null) {
      this.warmChatFromMessage(update.message);
      void this.dispatchInbound(telegramMessageToNormalized(update.message, this.selfBotId));
      return;
    }
    if (update.edited_message !== null) {
      const normalized = telegramMessageToNormalized(update.edited_message, this.selfBotId);
      this.fanout.emit({ type: 'message.edited', messageId: normalized.id, platform: 'telegram', channelId: normalized.channelId, newText: normalized.text, editedAt: normalized.editedAt ?? at });
      return;
    }
    if (update.business_message !== null) {
      // Telegram Business: message on behalf of a business connection
      const normalized = telegramMessageToNormalized(update.business_message, this.selfBotId, {
        channelId: `business:${update.business_message.business_connection_id ?? String(update.business_message.chat.id)}`,
        kind: 'business_message',
      });
      void this.dispatchInbound(normalized);
      return;
    }
    if (update.callback_query !== null) {
      void this.handleCallback(update.callback_query, at);
      return;
    }
    if (update.chat_member !== null || update.my_chat_member !== null) {
      const member = update.chat_member ?? update.my_chat_member!;
      const presence = telegramMemberStatusToPresence(member);
      this.presenceCache.set(presence.userId, presence.status);
      this.fanout.emit({ type: 'presence', platform: 'telegram', userId: presence.userId, status: presence.status, changedAt: at });
      return;
    }
  }

  private async handleCallback(query: TelegramUpdate['callback_query'], at: number): Promise<void> {
    if (query === null) return;
    const normalized = telegramCallbackToNormalized(query, at);
    await this.queue.submit(() => this.api.answerCallbackQuery(query.id), { priority: PRIORITY.interactive, bucket: 'telegram:answerCallbackQuery' });
    if (this.callbackHandler !== null) {
      const answer = await this.callbackHandler({
        id: query.id,
        data: query.data ?? '',
        chatId: normalized.channelId,
        messageId: normalized.parentId ?? '',
      });
      await this.queue.submit(() => this.api.answerCallbackQuery(query.id, answer), { priority: PRIORITY.interactive, bucket: 'telegram:answerCallbackQuery' });
    }
    await this.dispatchInbound(normalized);
  }

  private async dispatchInbound(message: NormalizedMessage): Promise<void> {
    try {
      const result = await this.bridge.processInbound(message, { traceId: this.id });
      this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock.now() });
    } catch (e) {
      const err = toConnectorError(e, 'telegram');
      this.sm.markDegraded(`inbound pipeline failed: ${err.message}`);
    }
  }

  private warmChatFromMessage(message: TelegramUpdate['message']): void {
    if (message === null) return;
    this.warmChat(String(message.chat.id), message.chat);
  }

  private warmChat(chatId: string, chat: { type: string; title: string | null; username: string | null; first_name: string | null }): void {
    if (this.chatCache.has(chatId)) return;
    const type = chat.type === 'private' ? 'dm' : chat.type === 'channel' ? 'channel' : 'group-dm';
    this.chatCache.set(chatId, {
      id: chatId,
      name: chat.username !== null ? `@${chat.username}` : chat.title ?? chat.first_name ?? chatId,
      type,
      parentId: null,
      topic: null,
      memberCount: null,
      isPrivate: type === 'dm',
      lastActiveAt: this.clock.now(),
    });
  }

  private toOutboundEnvelope(input: SendMessageInput, id: string, text: string, attachments: SendMessageInput['attachments']): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id,
      platform: 'telegram',
      channelId: input.channelId,
      channelType: 'dm',
      threadId: null,
      parentId: input.parentId,
      author: { platformUserId: String(this.selfBotId), username: 'self', displayName: null, isBot: true, isSelf: true },
      text,
      blocks: [],
      attachments,
      mentions: input.mentions,
      reactions: [],
      createdAt: this.clock.now(),
      editedAt: null,
      deletedAt: null,
      delivery: { status: 'sent', at: this.clock.now(), error: null },
      language: null,
      pinned: false,
      silent: input.silent,
      raw: null,
    });
  }

  /** Internal state for tests/diagnostics. */
  get connectionState(): string {
    return this.sm.current;
  }
}

/** Extract transport injection from config (typed shape check). */
function extractInjection(config: Record<string, unknown>): TelegramTransportInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: TelegramTransportInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as PlatformClient;
  }
  const poll = rec['poll'];
  if (typeof poll === 'function') out.poll = poll as PollFn;
  const clock = rec['clock'];
  if (clock !== null && clock !== undefined && typeof clock === 'object' && typeof (clock as Record<string, unknown>)['now'] === 'function' && typeof (clock as Record<string, unknown>)['advance'] === 'function') {
    out.clock = clock as ManualClock;
  }
  const download = rec['download'];
  if (typeof download === 'function') out.download = download as FileDownloadPort;
  return out;
}

/** Connector factory registered in personal/index.ts. */
export const telegramConnectorFactory = (ctx: ConnectorContext): TelegramConnector => new TelegramConnector(ctx);
