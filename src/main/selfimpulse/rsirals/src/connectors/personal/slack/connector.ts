/**
 * Slack personal-workspace connector: Socket Mode inbound (core websocket
 * transport), Web API outbound (PlatformClient port), full bidirectional
 * message mapping (mrkdwn + mentions + threads via core message-mapping),
 * reactions, user/channel enumeration cache, bot-mention stripping, file
 * sharing links, chunking at the 4000-char limit, rate-limit queueing via
 * the core RateLimitQueue, and the safety gate + audit through the core
 * ConnectorSafetyBridge. Typing indicators: Slack has no native outbound
 * typing API — policy is to skip silently (documented, capability false).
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
import { ResumeTracker, MemoryCursorStore } from '../../core/connection/cursor.js';
import { RateLimitQueue, PRIORITY } from '../../core/ratelimits/limiter.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { planChunks } from '../../core/message-mapping/chunking.js';
import { EDIT_POLICIES, applyDelete, applyEdit } from '../../core/message-mapping/edits.js';
import type { SocketDialer } from '../../core/connection/transports.js';
import { buildSafetyBridge, ConnectorEventFanout, realClock, type ManualClock } from '../connector-base.js';
import { FetchPlatformClient, type PlatformClient } from '../platform-client.js';
import { browserSocketDialer } from '../ws-adapter.js';
import { SlackConnectorConfigSchema, type SlackConnectorConfig, type SlackEventCallback, type SlackHistoryMessage } from './schemas.js';
import { SlackWebApi } from './api.js';
import { SocketModeClient, slackReactionName, tsToMs } from './socket-mode.js';
import { slackEventToNormalized, slackSendPayload, stripSelfMention } from './mapper.js';

/** Capabilities of the Slack personal connector. */
export function slackCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: false, // no native Slack typing API — setTyping is a documented no-op
    threads: true,
    reactions: true,
    presence: false,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: true,
    mentionLookup: true,
    dataRecords: false,
    fileUpload: false, // file sharing via links + existing uploads only
    history: true,
    maxMessageLength,
    maxAttachments: 10,
    maxFileSizeBytes: 0,
  };
}

/** Metadata descriptor (registered in the core registry by personal/index.ts). */
export function slackMetadata(): ConnectorMetadata {
  return {
    platformId: 'slack',
    displayName: 'Slack (personal workspace)',
    description: 'Socket Mode + Web API connector for a personal Slack workspace',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['bot-token', 'oauth2-pkce'],
    features: ['threads', 'reactions', 'ephemeral', 'blocks', 'file-links', 'mention-parse', 'typing:skip-policy'],
    docsUrl: 'https://api.slack.com/apis/connections/socket',
  };
}

/** Injected transports (config keys; tests provide scripted fakes). */
export interface SlackTransportInjection {
  /** Socket dialer for Socket Mode (default: WHATWG WebSocket adapter). */
  dial?: SocketDialer;
  /** HTTP client port (default: fetch-backed PlatformClient). */
  http?: PlatformClient;
  /** Deterministic clock for tests. */
  clock?: ManualClock;
}

/**
 * SlackConnector — implements the ChannelConnector port for a personal Slack
 * workspace. Inbound: Socket Mode events (message / reaction / app_mention).
 * Outbound: chat.postMessage / postEphemeral / chat.update / chat.delete /
 * reactions.* through the rate-limited queue, all gated by the safety bridge.
 */
export class SlackConnector implements ChannelConnector {
  readonly id: string;
  readonly mode = 'personal' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = slackMetadata();

  private readonly config: SlackConnectorConfig;
  private readonly fanout: ConnectorEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly api: SlackWebApi;
  private readonly queue: RateLimitQueue;
  private readonly rateModel: RateLimitModel;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: ManualClock | typeof realClock;
  private readonly dial: SocketDialer;
  private socketMode: SocketModeClient | null = null;
  private selfBotUserId: string | null = null;

  /** user id → cached user (TTL refresh). */
  private readonly userCache = new Map<string, { name: string; realName: string | null; at: number }>();
  /** channel id → cached channel info. */
  private readonly channelCache = new Map<string, ChannelInfo>();
  private cacheLoadedAt = 0;
  /** Outbound ts → message envelope (for self-echo status updates). */
  private readonly outboundByTs = new Map<string, NormalizedMessage>();

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = SlackConnectorConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid slack connector config', 'slack', parsed.error.issues.map((i) => ({ path: String(i.path), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = slackCapabilities(this.config.maxMessageLength);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? realClock;
    this.bridge = buildSafetyBridge('slack', ctx.config);
    this.dial = injection.dial ?? browserSocketDialer({ platform: 'slack' });
    this.rateModel = new RateLimitModel('slack', () => this.clock.now());
    this.api = new SlackWebApi(
      injection.http ??
        new FetchPlatformClient({
          apiBase: this.config.apiBase,
          platform: 'slack',
          authHeader: () => ({ name: 'authorization', value: `Bearer ${this.config.botToken}` }),
          rateModel: this.rateModel,
        }),
    );
    this.fanout = new ConnectorEventFanout(ctx);
    this.queue = new RateLimitQueue({
      platform: 'slack',
      clock: { now: () => this.clock.now(), sleep: (ms, signal) => this.clock.sleep(ms, signal) },
      callsPerSecond: 50, // Slack Tier 3-ish sustained
      onRateLimit: (event) => {
        void this.bridge.recordRateLimitHit(event, this.id);
        this.fanout.emit(event);
      },
    });
    this.sm = new ConnectionStateMachine({
      platform: 'slack',
      onTransition: (event) => this.fanout.emit(event),
      clock: () => this.clock.now(),
    });
  }

  /* ---------------- lifecycle ---------------- */

  /** Connect: auth.test for self identity, then Socket Mode hello. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await this.bridge.recordLifecycle('connect', { instanceId: this.id }, this.id);
    try {
      const auth = await this.queue.submit(() => this.api.authTest(signal), { priority: PRIORITY.interactive, bucket: 'slack:auth.test' });
      this.selfBotUserId = auth.user_id;
      this.sm.markConnected();
      const tracker = new ResumeTracker('slack', new MemoryCursorStore(), 'socket-mode');
      this.socketMode = new SocketModeClient({
        platform: 'slack',
        openConnection: (sig) => this.queue.submit(() => this.api.openConnection(sig), { priority: PRIORITY.background, bucket: 'slack:apps.connections.open' }),
        dial: this.dial,
        clock: this.clock,
        resumeTracker: tracker,
        helloTimeoutMs: 10_000,
        pingIntervalMs: 15_000,
        signal,
        onEvent: (event) => this.handleSocketEvent(event.payload),
        onLifecycle: (event) => {
          if (event.kind === 'open') {
            // backoff → connecting → connected (direct backoff → connected is
            // an illegal transition; beginConnect steps through it)
            if (this.sm.current === 'backoff') this.sm.beginConnect();
            if (this.sm.current !== 'connected') this.sm.markConnected();
          } else if (event.kind === 'close') {
            // idempotent guard: only the first close after a live connection
            // can legally enter backoff (repeated close events are ignored)
            if (this.sm.current !== 'disconnected' && this.sm.canTransition('backoff')) this.sm.markBackoff(`socket closed: ${event.detail ?? ''}`);
          } else if (this.sm.current === 'connected') {
            this.sm.markDegraded(event.detail ?? 'socket error');
          }
        },
      });
      await this.socketMode.connect(signal);
    } catch (e) {
      const err = toConnectorError(e, 'slack');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  /** Disconnect: stop Socket Mode (idempotent). */
  async disconnect(reason = 'user-request'): Promise<void> {
    this.socketMode?.stop(reason);
    this.socketMode = null;
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
    await this.bridge.recordLifecycle('disconnect', { reason }, this.id);
  }

  /** Health snapshot (never throws). */
  async health(signal?: AbortSignal): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      return { status: 'healthy', detail: `bot ${this.selfBotUserId ?? 'unknown'}`, checkedAt: this.clock.now(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') {
      return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock.now() };
    }
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock.now() };
  }

  /* ---------------- outbound ---------------- */

  /** Send a message (chunked at the Slack limit; thread replies carry thread_ts). */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutboundMessage(input, { traceId: this.id });
    const mrkdwn = String(slackSendPayload(input)['text'] ?? '');
    const plan = planChunks(mrkdwn, 'slack', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const posted = await this.queue.submit(
        () =>
          this.api.postMessage(
            {
              channelId: input.channelId,
              text: chunk.text,
              threadTs: input.threadId,
              replyBroadcast: false,
              metadata: count === 1 ? input.clientTag : null,
            },
            signal,
          ),
        { priority: PRIORITY.userMessage, bucket: 'slack:chat.postMessage' },
      );
      // attachments ride only on the first chunk
      const message = this.toOutboundEnvelope(input, posted.ts, chunk.text, count === 1 ? input.attachments : []);
      this.outboundByTs.set(posted.ts, message);
      last = message;
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /**
   * Platform extension: chat.postEphemeral — visible to one user only.
   * Gated + audited like any outbound message.
   */
  async sendEphemeral(channelId: string, text: string, userId: string, threadId?: string | null, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutboundMessage(
      { channelId, text, threadId: threadId ?? null, parentId: null, attachments: [], mentions: [], silent: true, clientTag: null },
      { traceId: this.id },
    );
    const mrkdwn = String(slackSendPayload({ channelId, text, threadId: threadId ?? null, parentId: null, attachments: [], mentions: [], silent: true, clientTag: null })['text']);
    const posted = await this.queue.submit(
      () => this.api.postMessage({ channelId, text: mrkdwn, threadTs: threadId ?? null, ephemeralUserId: userId }, signal),
      { priority: PRIORITY.userMessage, bucket: 'slack:chat.postEphemeral' },
    );
    const message = this.toOutboundEnvelope(
      { channelId, text: mrkdwn, threadId: threadId ?? null, parentId: null, attachments: [], mentions: [], silent: true, clientTag: null },
      posted.ts,
      mrkdwn,
      [],
    );
    this.outboundByTs.set(posted.ts, message);
    this.fanout.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    return { messageId: message.id, message, chunked: false, chunkCount: 1 };
  }

  /** Edit a previously sent message (chat.update, unlimited window on Slack). */
  async editMessage(target: MessageTarget & { messageId: string }, text: string, signal?: AbortSignal): Promise<NormalizedMessage> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.editMessage', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    const existing = this.outboundByTs.get(target.messageId);
    await this.queue.submit(() => this.api.chatUpdate(target.channelId, target.messageId, text, signal), { priority: PRIORITY.userMessage, bucket: 'slack:chat.update' });
    const base =
      existing ??
      this.toOutboundEnvelope(
        { channelId: target.channelId, text, threadId: target.threadId ?? null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null },
        target.messageId,
        text,
        [],
      );
    const edited = applyEdit(base, text, this.clock.now(), EDIT_POLICIES['slack']).message;
    this.outboundByTs.set(edited.id, edited);
    this.fanout.emit({ type: 'message.edited', messageId: edited.id, platform: 'slack', channelId: target.channelId, newText: text, editedAt: this.clock.now() });
    return edited;
  }

  /** Delete a sent message (chat.delete). */
  async deleteMessage(target: MessageTarget & { messageId: string }, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.deleteMessage', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    await this.queue.submit(() => this.api.chatDelete(target.channelId, target.messageId, signal), { priority: PRIORITY.userMessage, bucket: 'slack:chat.delete' });
    const existing = this.outboundByTs.get(target.messageId);
    if (existing) {
      const { message, event } = applyDelete(existing, this.clock.now());
      this.outboundByTs.set(message.id, message);
      this.fanout.emit(event);
    } else {
      this.fanout.emit({ type: 'message.deleted', messageId: target.messageId, platform: 'slack', channelId: target.channelId, threadId: target.threadId ?? null, deletedAt: this.clock.now() });
    }
  }

  /**
   * Typing indicator — POLICY: skip. Slack exposes no typing API for apps;
   * the connector advertises `typing: false` and this call resolves as a
   * documented no-op (no platform call, no event).
   */
  async setTyping(): Promise<void> {
    return;
  }

  /** Add a reaction (reactions.add). */
  async addReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.addReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    await this.queue.submit(() => this.api.addReaction(input.channelId, input.messageId, slackReactionName(input.emoji), signal), { priority: PRIORITY.interactive, bucket: 'slack:reactions.add' });
    this.fanout.emit({ type: 'reaction.changed', platform: 'slack', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: this.selfBotUserId ?? 'self', added: true, at: this.clock.now() });
  }

  /** Remove a reaction (reactions.remove). */
  async removeReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.slack.removeReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    await this.queue.submit(() => this.api.removeReaction(input.channelId, input.messageId, slackReactionName(input.emoji), signal), { priority: PRIORITY.interactive, bucket: 'slack:reactions.remove' });
    this.fanout.emit({ type: 'reaction.changed', platform: 'slack', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: this.selfBotUserId ?? 'self', added: false, at: this.clock.now() });
  }

  /* ---------------- enumeration + lookup ---------------- */

  /** List channels (cached with TTL; refresh conversations.list). */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    if (this.cacheFresh()) return [...this.channelCache.values()];
    await this.refreshCache(signal);
    return [...this.channelCache.values()];
  }

  /** Resolve @username ↔ platform user id via the users cache. */
  async resolveMention(query: { username?: string; platformUserId?: string }, signal?: AbortSignal): Promise<NormalizedMention | null> {
    this.sm.requireState('connected', 'degraded');
    if (!this.cacheFresh()) await this.refreshCache(signal);
    if (query.username !== undefined) {
      for (const [id, user] of this.userCache) {
        if (user.name === query.username) {
          return { platformUserId: id, username: user.name, displayName: user.realName, broadcast: false, channelId: null };
        }
      }
      return null;
    }
    if (query.platformUserId !== undefined) {
      const user = this.userCache.get(query.platformUserId);
      if (!user) return null;
      return { platformUserId: query.platformUserId, username: user.name, displayName: user.realName, broadcast: false, channelId: null };
    }
    return null;
  }

  /* ---------------- events ---------------- */

  /** Subscribe to connector events (messages, edits, reactions, state). */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  /* ---------------- history + presence ---------------- */

  /** Fetch channel or thread history (conversations.history / .replies). */
  async fetchHistory(channelId: string, opts: { cursor?: string | null; limit?: number; threadId?: string | null } = {}, signal?: AbortSignal): Promise<MessageHistoryPage> {
    this.sm.requireState('connected', 'degraded');
    const fetcher = async (): Promise<{ messages: SlackHistoryMessage[]; hasMore: boolean; cursor: string }> =>
      opts.threadId
        ? this.api.threadReplies(channelId, opts.threadId, { cursor: opts.cursor, limit: opts.limit }, signal)
        : this.api.channelHistory(channelId, { cursor: opts.cursor, limit: opts.limit }, signal);
    const page = await this.queue.submit(fetcher, { priority: PRIORITY.background, bucket: 'slack:history' });
    const messages = page.messages.map((raw) =>
      slackEventToNormalized(
        {
          team_id: 'T_UNKNOWN',
          event: {
            type: 'message',
            channel: channelId,
            channel_type: 'channel',
            user: raw.user,
            bot_id: raw.bot_id,
            text: raw.text,
            ts: raw.ts,
            thread_ts: raw.thread_ts,
            subtype: raw.subtype,
            hidden: false,
            files: [],
            file: null,
            message: null,
            deleted_ts: null,
            parent_user_id: null,
            edited: null,
            attachments: [],
          },
          event_id: `hist-${raw.ts}`,
          event_time: tsToMs(raw.ts),
        },
        this.selfBotUserId ?? '',
        (id) => this.userCache.get(id)?.name ?? null,
      ),
    );
    return { messages, cursor: page.cursor.length > 0 ? page.cursor : null, hasMore: page.hasMore };
  }

  /** Presence is not exposed to Slack apps — throws (capability false). */
  async presence(): Promise<UserPresence[]> {
    throw new ConnectorStateError('slack connector does not support presence', 'slack', this.sm.current, 'connected');
  }

  /** Update delivery status of an outbound message (self-echo events). */
  updateDeliveryStatus(channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundByTs.get(messageId);
    if (!existing) return;
    const updated: NormalizedMessage = { ...existing, delivery: { status, at: at ?? this.clock.now(), error: null } };
    this.outboundByTs.set(messageId, updated);
  }

  /* ---------------- internals ---------------- */

  private handleSocketEvent(payload: unknown): void {
    const callback = payload as SlackEventCallback;
    if (callback === null || typeof callback !== 'object' || !('event' in callback)) return;
    const event = callback.event;
    if (event.type === 'message') {
      this.handleMessageEvent(callback, event);
      return;
    }
    if (event.type === 'app_mention') {
      const stripped = stripSelfMention(event.text, this.selfBotUserId ?? '');
      const message = slackEventToNormalized(
        { ...callback, event: { ...event, text: stripped.text } },
        this.selfBotUserId ?? '',
        (id) => this.userCache.get(id)?.name ?? null,
      );
      void this.dispatchInbound(message);
      return;
    }
    // reaction_added / reaction_removed
    this.fanout.emit({
      type: 'reaction.changed',
      platform: 'slack',
      channelId: event.item.channel,
      messageId: event.item.ts,
      emoji: event.reaction,
      userId: event.user,
      added: event.type === 'reaction_added',
      at: tsToMs(event.event_ts),
    });
  }

  /** message events incl. message_changed / message_deleted / message_replies subtypes. */
  private handleMessageEvent(callback: SlackEventCallback, event: SlackEventCallback['event'] & { type: 'message' }): void {
    const normalized = slackEventToNormalized(callback, this.selfBotUserId ?? '', (id) => this.userCache.get(id)?.name ?? null);
    if (event.subtype === 'message_deleted' && event.deleted_ts !== null) {
      const target = this.outboundByTs.get(event.deleted_ts);
      if (target) {
        const { message, event: delEvent } = applyDelete(target, this.clock.now());
        this.outboundByTs.set(message.id, message);
        this.fanout.emit(delEvent);
      } else {
        this.fanout.emit({ type: 'message.deleted', messageId: event.deleted_ts, platform: 'slack', channelId: event.channel, threadId: event.thread_ts, deletedAt: this.clock.now() });
      }
      return;
    }
    if (event.subtype === 'message_changed') {
      this.fanout.emit({ type: 'message.edited', messageId: normalized.id, platform: 'slack', channelId: event.channel, newText: normalized.text, editedAt: normalized.editedAt ?? this.clock.now() });
      return;
    }
    if (event.subtype === 'message_replies') {
      // reply summaries arrive with the parent; individual replies arrive as
      // their own message events — nothing further to do here.
      return;
    }
    void this.dispatchInbound(normalized);
  }

  /** Inbound pipeline: PII scan + audit + bus publish + fanout. */
  private async dispatchInbound(message: NormalizedMessage): Promise<void> {
    try {
      const result = await this.bridge.processInbound(message, { traceId: this.id });
      this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock.now() });
    } catch (e) {
      const err = toConnectorError(e, 'slack');
      this.sm.markDegraded(`inbound pipeline failed: ${err.message}`);
    }
  }

  private toOutboundEnvelope(input: SendMessageInput, ts: string, text: string, attachments: SendMessageInput['attachments']): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id: ts,
      platform: 'slack',
      channelId: input.channelId,
      channelType: input.threadId !== null ? 'thread' : 'channel',
      threadId: input.threadId,
      parentId: input.parentId,
      author: { platformUserId: this.selfBotUserId ?? 'SELF', username: 'self', displayName: null, isBot: true, isSelf: true },
      text,
      blocks: [],
      attachments,
      mentions: input.mentions,
      reactions: [],
      createdAt: tsToMs(ts),
      editedAt: null,
      deletedAt: null,
      delivery: { status: 'sent', at: this.clock.now(), error: null },
      language: null,
      pinned: false,
      silent: input.silent,
      raw: null,
    });
  }

  private cacheFresh(): boolean {
    return this.cacheLoadedAt > 0 && this.clock.now() - this.cacheLoadedAt < this.config.cacheTtlMs;
  }

  private async refreshCache(signal?: AbortSignal): Promise<void> {
    const [users, channels] = await Promise.all([
      this.queue.submit(() => this.api.listUsers(signal), { priority: PRIORITY.background, bucket: 'slack:users.list' }),
      this.queue.submit(() => this.api.listChannels(signal), { priority: PRIORITY.background, bucket: 'slack:conversations.list' }),
    ]);
    this.userCache.clear();
    for (const user of users) {
      this.userCache.set(user.id, { name: user.name, realName: user.real_name, at: this.clock.now() });
    }
    this.channelCache.clear();
    for (const channel of channels) {
      this.channelCache.set(channel.id, {
        id: channel.id,
        name: channel.name,
        type: channel.is_im ? 'dm' : channel.is_group ? 'channel' : 'channel',
        parentId: null,
        topic: channel.topic?.value ?? null,
        memberCount: channel.num_members,
        isPrivate: channel.is_private,
        lastActiveAt: null,
      });
    }
    this.cacheLoadedAt = this.clock.now();
  }

  /** The transport kind used for the realtime channel (Socket Mode is ws). */
  static readonly transportKind = 'websocket' as const;

  /** Internal state for tests/diagnostics. */
  get connectionState(): string {
    return this.sm.current;
  }

  /** The dedup cursor (last processed Events API event id). */
  get lastProcessedEventId(): string | null {
    return this.socketMode?.lastCursor ?? null;
  }
}

/** Extract the transport injection record from config (typed shape check). */
function extractInjection(config: Record<string, unknown>): SlackTransportInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: SlackTransportInjection = {};
  const dial = rec['dial'];
  if (typeof dial === 'function') out.dial = dial as SocketDialer;
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as PlatformClient;
  }
  const clock = rec['clock'];
  if (clock !== null && clock !== undefined && typeof clock === 'object' && typeof (clock as Record<string, unknown>)['now'] === 'function' && typeof (clock as Record<string, unknown>)['advance'] === 'function') {
    out.clock = clock as ManualClock;
  }
  return out;
}

/** Connector factory registered in personal/index.ts. */
export const slackConnectorFactory = (ctx: ConnectorContext): SlackConnector => new SlackConnector(ctx);

