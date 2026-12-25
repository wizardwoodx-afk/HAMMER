/**
 * Discord personal connector: discord.js-style gateway (identify + heartbeat +
 * READY + RESUME via the core websocket transport), REST outbound through the
 * PlatformClient port, MESSAGE_CREATE/UPDATE/DELETE + reactions + typing
 * inbound mapping, permission checks before send, chunking at 2000 chars,
 * slash-command interaction ACK → followup, embeds, bulk delete, and the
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
import { RateLimitQueue, PRIORITY } from '../../core/ratelimits/limiter.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { planChunks } from '../../core/message-mapping/chunking.js';
import { applyDelete, applyEdit } from '../../core/message-mapping/edits.js';
import type { SocketDialer } from '../../core/connection/transports.js';
import { buildSafetyBridge, ConnectorEventFanout, realClock, type ManualClock } from '../connector-base.js';
import { FetchPlatformClient, type PlatformClient } from '../platform-client.js';
import { browserSocketDialer } from '../ws-adapter.js';
import {
  DiscordConnectorConfigSchema,
  type DiscordConnectorConfig,
  type DiscordInteraction,
} from './schemas.js';
import { GatewayClient, requireGatewayReady } from './gateway.js';
import { DiscordRestApi, InteractionEndpoint } from './rest.js';
import { InteractionDispatcher, type SlashCommandHandler } from './interactions.js';
import {
  discordChannelType,
  discordDeleteEvent,
  discordMessageToNormalized,
  discordReactionEvent,
  discordSendPayload,
  discordTypingEvent,
  discordUpdateToEditEvent,
  parseDiscordMessage,
  parseInteraction,
} from './mapper.js';

/** Capabilities of the Discord personal connector. */
export function discordCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: true,
    threads: true,
    reactions: true,
    presence: false,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: true,
    mentionLookup: true,
    dataRecords: false,
    fileUpload: false,
    history: true,
    maxMessageLength,
    maxAttachments: 10,
    maxFileSizeBytes: 26_214_400, // 25 MiB Discord attachment cap
  };
}

/** Metadata descriptor. */
export function discordMetadata(): ConnectorMetadata {
  return {
    platformId: 'discord',
    displayName: 'Discord (personal)',
    description: 'Gateway + REST connector for personal Discord servers and DMs',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['bot-token'],
    features: ['threads', 'reactions', 'embeds', 'slash-commands', 'typing', 'bulk-delete', 'permissions'],
    docsUrl: 'https://discord.com/developers/docs/events',
  };
}

/** Injected transports (config keys; tests provide scripted fakes). */
export interface DiscordTransportInjection {
  dial?: SocketDialer;
  http?: PlatformClient;
  clock?: ManualClock;
}

/**
 * DiscordConnector — implements the ChannelConnector port. Inbound: gateway
 * DISPATCH events. Outbound: REST messages/reactions through the rate-limited
 * queue with pre-send permission checks (VIEW_CHANNEL + SEND_MESSAGES from
 * the READY guild bitfields), all gated by the safety bridge.
 */
export class DiscordConnector implements ChannelConnector {
  readonly id: string;
  readonly mode = 'personal' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = discordMetadata();

  private readonly config: DiscordConnectorConfig;
  private readonly fanout: ConnectorEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly http: PlatformClient;
  private readonly api: DiscordRestApi;
  private readonly queue: RateLimitQueue;
  private readonly rateModel: RateLimitModel;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: ManualClock | typeof realClock;
  private readonly dial: SocketDialer;
  private readonly interactions: InteractionDispatcher;
  private gateway: GatewayClient | null = null;
  private selfUserId = '';
  private applicationId = '';
  /** guild id → permission bitfield (from READY; base, no overwrites). */
  private readonly guildPermissions = new Map<string, string>();
  /** channel id → last known channel info (listChannels cache). */
  private readonly channelCache = new Map<string, ChannelInfo>();
  /** Outbound message id → envelope. */
  private readonly outboundById = new Map<string, NormalizedMessage>();

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = DiscordConnectorConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid discord connector config', 'discord', parsed.error.issues.map((i) => ({ path: String(i.path), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = discordCapabilities(this.config.maxMessageLength);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? realClock;
    this.bridge = buildSafetyBridge('discord', ctx.config);
    this.dial = injection.dial ?? browserSocketDialer({ platform: 'discord' });
    this.rateModel = new RateLimitModel('discord', () => this.clock.now());
    this.http =
      injection.http ??
      new FetchPlatformClient({
        apiBase: this.config.apiBase,
        platform: 'discord',
        authHeader: (token) => ({ name: 'authorization', value: `Bot ${token}` }),
        rateModel: this.rateModel,
      });
    this.api = new DiscordRestApi(this.http);
    this.fanout = new ConnectorEventFanout(ctx);
    this.interactions = new InteractionDispatcher(this.http);
    this.queue = new RateLimitQueue({
      platform: 'discord',
      clock: { now: () => this.clock.now(), sleep: (ms, signal) => this.clock.sleep(ms, signal) },
      callsPerSecond: 25, // Discord per-route averages ~5/s; smoothed bursts
      onRateLimit: (event) => {
        void this.bridge.recordRateLimitHit(event, this.id);
        this.fanout.emit(event);
      },
    });
    this.sm = new ConnectionStateMachine({
      platform: 'discord',
      onTransition: (event) => this.fanout.emit(event),
      clock: () => this.clock.now(),
    });
  }

  /* ---------------- lifecycle ---------------- */

  /** Connect: fetch the gateway URL, connect, wait for READY. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await this.bridge.recordLifecycle('connect', { instanceId: this.id }, this.id);
    try {
      const url = await this.queue.submit(() => this.api.gatewayUrl(signal), { priority: PRIORITY.interactive, bucket: 'discord:gateway' });
      this.gateway = new GatewayClient({
        platform: 'discord',
        gatewayUrl: url,
        token: this.config.botToken,
        intents: this.config.intents,
        dial: this.dial,
        clock: this.clock,
        helloTimeoutMs: 10_000,
        signal,
        onReady: (ready) => {
          this.selfUserId = ready.user.id;
          this.applicationId = ready.application?.id ?? '';
          for (const guild of ready.guilds) {
            this.guildPermissions.set(guild.id, guild.permissions);
          }
          this.sm.markConnected();
        },
        onDispatch: (dispatch) => this.handleDispatch(dispatch),
        onLifecycle: (event) => {
          if (event.kind === 'open') {
            // backoff → connecting → connected (direct backoff → connected is
            // an illegal transition; beginConnect steps through it)
            if (this.sm.current === 'backoff') this.sm.beginConnect();
            if (this.sm.current !== 'connected' && this.gateway?.isReady) this.sm.markConnected();
          } else if (event.kind === 'close') {
            // idempotent: op-7 RECONNECT surfaces a synthetic close before
            // the real socket close — only the first backoff transition is legal
            if (this.sm.current !== 'disconnected' && this.sm.canTransition('backoff')) this.sm.markBackoff(`gateway closed: ${event.detail ?? ''}`);
          } else if (this.sm.current === 'connected') {
            this.sm.markDegraded(event.detail ?? 'gateway error');
          }
        },
      });
      await this.gateway.connect(signal);
      // the READY callback marks connected; gateway.connect resolves only
      // after READY — mark here when the callback has not run yet
      if (this.sm.current === 'connecting') this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'discord');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  /** Disconnect (idempotent). */
  async disconnect(reason = 'user-request'): Promise<void> {
    this.gateway?.stop(reason);
    this.gateway = null;
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
    await this.bridge.recordLifecycle('disconnect', { reason }, this.id);
  }

  /** Health snapshot (never throws). */
  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    const gateway = this.gateway;
    if (snap.state === 'connected' && gateway?.isReady) {
      return { status: 'healthy', detail: `user ${this.selfUserId}`, checkedAt: this.clock.now(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') {
      return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock.now() };
    }
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock.now() };
  }

  /* ---------------- outbound ---------------- */

  /** Send a message with pre-send permission checks + chunking at 2000 chars. */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    requireGatewayReady(this.gateway!, 'discord');
    await this.bridge.authorizeOutboundMessage(input, { traceId: this.id });
    this.checkSendPermissions(input.channelId);
    const payload = discordSendPayload(input);
    const content = String(payload['content'] ?? '');
    const plan = planChunks(content, 'discord', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const posted = await this.queue.submit(
        () =>
          this.api.createMessage(
            {
              channelId: input.channelId,
              content: chunk.text,
              referenceMessageId: count === 1 ? input.parentId : null,
              suppressNotifications: input.silent,
            },
            signal,
          ),
        { priority: PRIORITY.userMessage, bucket: 'discord:messages' },
      );
      const message = this.toOutboundEnvelope(input, posted.id, chunk.text, count === 1 ? input.attachments : []);
      this.outboundById.set(posted.id, message);
      last = message;
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /** Edit a sent message (PATCH; Discord allows author edits indefinitely). */
  async editMessage(target: MessageTarget & { messageId: string }, text: string, signal?: AbortSignal): Promise<NormalizedMessage> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.discord.editMessage', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    await this.queue.submit(() => this.api.editMessage(target.channelId, target.messageId, text, signal), { priority: PRIORITY.userMessage, bucket: 'discord:messages' });
    const base = this.outboundById.get(target.messageId) ?? this.toOutboundEnvelope(
      { channelId: target.channelId, text, threadId: target.threadId ?? null, parentId: target.parentId ?? null, attachments: [], mentions: [], silent: false, clientTag: null },
      target.messageId,
      text,
      [],
    );
    const edited = applyEdit(base, text, this.clock.now()).message;
    this.outboundById.set(edited.id, edited);
    this.fanout.emit({ type: 'message.edited', messageId: edited.id, platform: 'discord', channelId: target.channelId, newText: text, editedAt: edited.editedAt ?? this.clock.now() });
    return edited;
  }

  /** Delete a sent message. */
  async deleteMessage(target: MessageTarget & { messageId: string }, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.discord.deleteMessage', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    await this.queue.submit(() => this.api.deleteMessage(target.channelId, target.messageId, signal), { priority: PRIORITY.userMessage, bucket: 'discord:messages' });
    const existing = this.outboundById.get(target.messageId);
    if (existing) {
      const { message, event } = applyDelete(existing, this.clock.now());
      this.outboundById.set(message.id, message);
      this.fanout.emit(event);
    } else {
      this.fanout.emit({ type: 'message.deleted', messageId: target.messageId, platform: 'discord', channelId: target.channelId, threadId: target.threadId ?? null, deletedAt: this.clock.now() });
    }
  }

  /**
   * Platform extension: bulk delete 2-100 messages (MANAGE_MESSAGES
   * required — checked against the READY guild bitfields).
   */
  async bulkDeleteMessages(channelId: string, messageIds: readonly string[], signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.discord.bulkDelete', params: { channelId, count: messageIds.length } }, { traceId: this.id });
    this.checkGuildPermission(channelId, 'MANAGE_MESSAGES', 'bulk delete');
    await this.queue.submit(() => this.api.bulkDelete(channelId, messageIds, signal), { priority: PRIORITY.interactive, bucket: 'discord:messages' });
    const at = this.clock.now();
    for (const messageId of messageIds) {
      this.fanout.emit({ type: 'message.deleted', messageId, platform: 'discord', channelId, threadId: null, deletedAt: at });
    }
  }

  /** Fire a typing indicator (POST /channels/{id}/typing, ~10s validity). */
  async setTyping(channelId: string, _threadId?: string | null, _durationMs?: number, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.discord.setTyping', params: { channelId } }, { traceId: this.id });
    this.checkSendPermissions(channelId);
    await this.queue.submit(() => this.api.triggerTyping(channelId, signal), { priority: PRIORITY.interactive, bucket: 'discord:typing' });
  }

  /** Add a reaction. */
  async addReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.discord.addReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    this.checkGuildPermission(input.channelId, 'ADD_REACTIONS', 'add reaction');
    await this.queue.submit(() => this.api.addReaction(input.channelId, input.messageId, input.emoji, signal), { priority: PRIORITY.interactive, bucket: 'discord:reactions' });
    this.fanout.emit({ type: 'reaction.changed', platform: 'discord', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: this.selfUserId || 'self', added: true, at: this.clock.now() });
  }

  /** Remove a reaction. */
  async removeReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.discord.removeReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    await this.queue.submit(() => this.api.removeReaction(input.channelId, input.messageId, input.emoji, signal), { priority: PRIORITY.interactive, bucket: 'discord:reactions' });
    this.fanout.emit({ type: 'reaction.changed', platform: 'discord', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: this.selfUserId || 'self', added: false, at: this.clock.now() });
  }

  /* ---------------- enumeration + lookup ---------------- */

  /** List guild text channels + DM channels (cached). */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    requireGatewayReady(this.gateway!, 'discord');
    if (this.channelCache.size > 0) return [...this.channelCache.values()];
    const guildIds = [...this.guildPermissions.keys()];
    const out: ChannelInfo[] = [];
    for (const guildId of guildIds) {
      const channels = await this.queue.submit(() => this.api.listGuildChannels(guildId, signal), { priority: PRIORITY.background, bucket: 'discord:guilds' });
      for (const channel of channels) {
        const info = this.toChannelInfo(channel);
        if (info.type === 'channel' || info.type === 'thread') {
          out.push(info);
          this.channelCache.set(info.id, info);
        }
      }
    }
    const dms = await this.queue.submit(() => this.api.listDmChannels(signal), { priority: PRIORITY.background, bucket: 'discord:users' });
    for (const channel of dms) {
      const info = this.toChannelInfo(channel);
      out.push(info);
      this.channelCache.set(info.id, info);
    }
    return out;
  }

  /** Resolve a mention: the bot's own user or DM partners by username. */
  async resolveMention(query: { username?: string; platformUserId?: string }): Promise<NormalizedMention | null> {
    if (query.platformUserId === this.selfUserId) {
      return { platformUserId: this.selfUserId, username: 'self', displayName: null, broadcast: false, channelId: null };
    }
    for (const channel of this.channelCache.values()) {
      const other = channel.name.startsWith('dm:');
      if (other && channel.name.slice(3) === query.username) {
        return { platformUserId: channel.id, username: query.username ?? null, displayName: null, broadcast: false, channelId: null };
      }
    }
    return null;
  }

  /* ---------------- events ---------------- */

  /** Subscribe to connector events. */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  /** Register a slash-command handler (INTERACTION_CREATE). */
  onSlashCommand(name: string, handler: SlashCommandHandler): void {
    this.interactions.register(name, handler);
  }

  /* ---------------- history + presence ---------------- */

  /** Fetch channel history (before-cursor pagination). */
  async fetchHistory(channelId: string, opts: { cursor?: string | null; limit?: number } = {}, signal?: AbortSignal): Promise<MessageHistoryPage> {
    this.sm.requireState('connected', 'degraded');
    const page = await this.queue.submit(
      () => this.api.channelHistory(channelId, { before: opts.cursor ?? null, limit: opts.limit }, signal),
      { priority: PRIORITY.background, bucket: 'discord:messages' },
    );
    return {
      messages: page.messages.map((raw) => discordMessageToNormalized(raw, this.selfUserId)),
      cursor: page.hasMore ? page.messages[page.messages.length - 1]?.id ?? null : null,
      hasMore: page.hasMore,
    };
  }

  /** Presence requires gateway presences intent — throws (capability false). */
  async presence(): Promise<UserPresence[]> {
    throw new ConnectorStateError('discord connector does not subscribe to presence', 'discord', this.sm.current, 'connected');
  }

  /** Update delivery status of an outbound message. */
  updateDeliveryStatus(_channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundById.get(messageId);
    if (!existing) return;
    this.outboundById.set(messageId, { ...existing, delivery: { status, at: at ?? this.clock.now(), error: null } });
  }

  /* ---------------- internals ---------------- */

  /** Gateway session id (RESUME diagnostics + tests). */
  get gatewaySessionId(): string | null {
    return this.gateway?.session ?? null;
  }

  /** Last dispatch sequence (RESUME cursor). */
  get gatewaySequence(): number | null {
    return this.gateway?.sequence ?? null;
  }

  private handleDispatch(dispatch: { t: string; d: unknown; at: number }): void {
    switch (dispatch.t) {
      case 'MESSAGE_CREATE': {
        try {
          const raw = parseDiscordMessage(dispatch.d);
          if (raw.guild_id !== null) this.channelGuild.set(raw.channel_id, raw.guild_id);
          const normalized = discordMessageToNormalized(raw, this.selfUserId);
          void this.dispatchInbound(normalized);
        } catch (e) {
          this.markMalformed(e);
        }
        return;
      }
      case 'MESSAGE_UPDATE': {
        try {
          const raw = parseDiscordMessage(dispatch.d);
          const edit = discordUpdateToEditEvent(raw, this.selfUserId);
          this.fanout.emit({ type: 'message.edited', messageId: edit.messageId, platform: 'discord', channelId: edit.channelId, newText: edit.newText, editedAt: this.clock.now() });
        } catch (e) {
          this.markMalformed(e);
        }
        return;
      }
      case 'MESSAGE_DELETE': {
        const del = discordDeleteEvent(dispatch.d);
        if (del) {
          this.fanout.emit({ type: 'message.deleted', messageId: del.messageId, platform: 'discord', channelId: del.channelId, threadId: null, deletedAt: this.clock.now() });
        }
        return;
      }
      case 'MESSAGE_REACTION_ADD': {
        const reaction = discordReactionEvent(dispatch.d);
        if (reaction) {
          this.fanout.emit({ type: 'reaction.changed', platform: 'discord', channelId: reaction.channelId, messageId: reaction.messageId, emoji: reaction.emoji, userId: reaction.userId, added: true, at: this.clock.now() });
        }
        return;
      }
      case 'TYPING_START': {
        const typing = discordTypingEvent(dispatch.d);
        if (typing) {
          this.fanout.emit({ type: 'typing', platform: 'discord', channelId: typing.channelId, userId: typing.userId, startedAt: typing.startedAt, durationMs: null });
        }
        return;
      }
      case 'INTERACTION_CREATE': {
        const interaction = parseInteraction(dispatch.d);
        if (interaction) {
          void this.handleInteraction(interaction, dispatch.at);
        }
        return;
      }
      default:
        return; // unsubscribed / ignored intents
    }
  }

  private async handleInteraction(interaction: DiscordInteraction, at: number): Promise<void> {
    try {
      await this.interactions.handle(interaction, at);
      const invocation = this.interactions.parseInvocation(interaction, at);
      if (invocation !== null) {
        // surface the command to the agent as an inbound message (audit path)
        const message = NormalizedMessageSchema.parse({
          id: `interaction-${interaction.id}`,
          platform: 'discord',
          channelId: interaction.channel_id ?? 'unknown',
          channelType: 'channel',
          threadId: null,
          parentId: null,
          author: { platformUserId: invocation.userId, username: invocation.username, displayName: null, isBot: false, isSelf: false },
          text: `/${invocation.name}${[...invocation.options.entries()].map(([k, v]) => ` ${k}:${v}`).join('')}`,
          blocks: [],
          attachments: [],
          mentions: [],
          reactions: [],
          createdAt: at,
          editedAt: null,
          deletedAt: null,
          delivery: { status: 'sent', at, error: null },
          language: null,
          pinned: false,
          silent: false,
          raw: null,
        });
        await this.dispatchInbound(message);
      }
    } catch (e) {
      this.markMalformed(e);
    }
  }

  private async dispatchInbound(message: NormalizedMessage): Promise<void> {
    try {
      const result = await this.bridge.processInbound(message, { traceId: this.id });
      this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock.now() });
    } catch (e) {
      const err = toConnectorError(e, 'discord');
      this.sm.markDegraded(`inbound pipeline failed: ${err.message}`);
    }
  }

  /** Pre-send permission check: VIEW_CHANNEL + SEND_MESSAGES in the guild. */
  private checkSendPermissions(channelId: string): void {
    this.checkGuildPermission(channelId, 'SEND_MESSAGES', 'send messages');
    this.checkGuildPermission(channelId, 'VIEW_CHANNEL', 'view channel');
  }

  private checkGuildPermission(channelId: string, permission: 'SEND_MESSAGES' | 'VIEW_CHANNEL' | 'MANAGE_MESSAGES' | 'ADD_REACTIONS', action: string): void {
    const guildId = this.guildIdForChannel(channelId);
    if (guildId === null) return; // DM or unresolved channel: platform enforces
    const gateway = this.gateway;
    if (!gateway || !gateway.guildPermission(guildId, permission)) {
      throw new ConnectorStateError(
        `missing ${permission} permission to ${action} in channel '${channelId}' (guild '${guildId}')`,
        'discord',
        this.sm.current,
        'connected',
      );
    }
  }

  /** Resolve a channel → guild id (channelGuild warmed by inbound events). */
  private guildIdForChannel(channelId: string): string | null {
    const fromCache = this.channelGuild.get(channelId);
    if (fromCache !== undefined) return fromCache;
    const cached = this.channelCache.get(channelId);
    if (cached === undefined || cached.parentId === null) return null;
    return this.channelGuild.get(cached.parentId) ?? null;
  }

  /** channel id → guild id, warmed from inbound gateway events. */
  private readonly channelGuild = new Map<string, string>();

  private toChannelInfo(channel: { id: string; type: number; name: string | null; topic: string | null; recipients: Array<{ username: string }>; parent_id: string | null }): ChannelInfo {
    const isDm = channel.type === 1 || channel.type === 3;
    return {
      id: channel.id,
      name: isDm ? `dm:${channel.recipients[0]?.username ?? channel.id}` : channel.name ?? channel.id,
      type: discordChannelType(channel.type),
      parentId: channel.parent_id,
      topic: channel.topic,
      memberCount: isDm ? channel.recipients.length : null,
      isPrivate: isDm,
      lastActiveAt: null,
    };
  }

  private toOutboundEnvelope(input: SendMessageInput, id: string, text: string, attachments: SendMessageInput['attachments']): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id,
      platform: 'discord',
      channelId: input.channelId,
      channelType: 'channel',
      threadId: input.threadId,
      parentId: input.parentId,
      author: { platformUserId: this.selfUserId || 'SELF', username: 'self', displayName: null, isBot: true, isSelf: true },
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

  private markMalformed(e: unknown): void {
    const err = toConnectorError(e, 'discord');
    this.sm.markDegraded(`malformed gateway event: ${err.message}`);
  }

  /** Internal state for tests/diagnostics. */
  get connectionState(): string {
    return this.sm.current;
  }

  /** The interactions dispatcher (tests register handlers directly). */
  get slashCommands(): InteractionDispatcher {
    return this.interactions;
  }

  /** Expose an InteractionEndpoint for advanced manual flows. */
  interactionEndpoint(interaction: { id: string; token: string }): InteractionEndpoint {
    return new InteractionEndpoint(this.http, {
      id: interaction.id,
      token: interaction.token,
      applicationId: this.applicationId,
    });
  }
}

/** Extract transport injection from config (typed shape check). */
function extractInjection(config: Record<string, unknown>): DiscordTransportInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: DiscordTransportInjection = {};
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
export const discordConnectorFactory = (ctx: ConnectorContext): DiscordConnector => new DiscordConnector(ctx);
