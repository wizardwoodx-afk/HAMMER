/**
 * WhatsApp personal connector: whatsapp-web.js-style bridge connector —
 * QR-pairing session lifecycle (QR events for the Electron renderer, session
 * persistence, re-pair on invalidation), event feed via the core
 * LongPollTransport (cursor-driven), text/media/voice-note sends, group vs
 * DM chats, chat_presence typing, multi-device account model, message status
 * (sent/delivered/read) mapping, and the ToS-risk banner surfaced in the
 * connector descriptor. All outbound actions are gated + audited through the
 * core ConnectorSafetyBridge.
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
import { RateLimitQueue, PRIORITY } from '../../core/ratelimits/limiter.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { planChunks } from '../../core/message-mapping/chunking.js';
import { buildSafetyBridge, ConnectorEventFanout, realClock, type ManualClock } from '../connector-base.js';
import { FetchPlatformClient, type PlatformClient } from '../platform-client.js';
import { WhatsAppConnectorConfigSchema, type WhatsAppConnectorConfig } from './schemas.js';
import { WhatsAppEditEventSchema, WhatsAppPresenceEventSchema } from './schemas.js';
import { WhatsAppBridgeApi } from './api.js';
import { MemoryWhatsAppSessionStore, WhatsAppSessionManager, type WhatsAppSessionStore } from './session.js';
import {
  ackToDelivery,
  parseWhatsAppAck,
  parseWhatsAppRevoke,
  whatsappMessageToNormalized,
  whatsappMediaPayload,
  whatsappSendPayload,
  whatsappTypingUser,
} from './mapper.js';

/**
 * ToS-risk banner: automating WhatsApp Web outside the official Business API
 * may violate the WhatsApp Terms of Service; accounts can be banned. This
 * string is surfaced in the connector descriptor and the personal README so
 * users make an informed choice before linking a personal account.
 */
export const WHATSAPP_TOS_RISK_BANNER =
  'ToS-risk: this connector drives an unofficial WhatsApp Web bridge. Automating a personal WhatsApp account may violate the WhatsApp Terms of Service and can lead to account bans. Prefer the official Business API for production use.';

/** Injected transports (config keys; tests provide scripted fakes). */
export interface WhatsAppTransportInjection {
  http?: PlatformClient;
  poll?: PollFn;
  clock?: ManualClock;
  sessionStore?: WhatsAppSessionStore;
}

/** Capabilities of the WhatsApp personal connector. */
export function whatsappCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: true,
    threads: false, // WhatsApp has replies (parentId) but no threads
    reactions: false, // bridge does not expose reaction sends
    presence: true,
    channelEnumeration: true,
    editMessages: false, // bridge receive-side only (message_edit events)
    deleteMessages: false, // bridge receive-side only (message_revoke)
    mentionLookup: true,
    dataRecords: false,
    fileUpload: true, // media upload through the bridge (base64)
    history: false,
    maxMessageLength,
    maxAttachments: 1, // one media item per WhatsApp message
    maxFileSizeBytes: 64 * 1024 * 1024,
  };
}

/** Metadata descriptor — carries the ToS-risk banner in features + description. */
export function whatsappMetadata(): ConnectorMetadata {
  return {
    platformId: 'whatsapp',
    displayName: 'WhatsApp (personal, unofficial bridge)',
    description: `QR-paired personal WhatsApp connector over a local web bridge. ${WHATSAPP_TOS_RISK_BANNER}`,
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['static'],
    features: ['qr-pairing', 'session-persistence', 'multi-device', 'voice-notes', 'chat-presence', 'message-status', 'groups', 'tos-risk:unofficial-bridge'],
    docsUrl: 'https://wwebjs.dev/',
  };
}

/**
 * WhatsAppConnector — implements the ChannelConnector port. Inbound: the
 * bridge event feed via the core LongPollTransport (session + message events
 * share the cursor). Outbound: text/media sends + presence through the
 * rate-limited queue, all gated by the safety bridge. The session lifecycle
 * (QR → authenticated → ready) is owned by WhatsAppSessionManager; QR events
 * are re-emitted as connector events for the Electron renderer.
 */
export class WhatsAppConnector implements ChannelConnector {
  readonly id: string;
  readonly mode = 'personal' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = whatsappMetadata();

  private readonly config: WhatsAppConnectorConfig;
  private readonly fanout: ConnectorEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly http: PlatformClient;
  private readonly api: WhatsAppBridgeApi;
  private readonly queue: RateLimitQueue;
  private readonly rateModel: RateLimitModel;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: ManualClock | typeof realClock;
  private readonly session: WhatsAppSessionManager;
  private feed: LongPollTransport | null = null;
  private readonly injection: WhatsAppTransportInjection;
  /** QR codes pending renderer confirmation (the last few). */
  private readonly qrHistory: string[] = [];
  private readonly chatCache = new Map<string, ChannelInfo>();
  private readonly outboundById = new Map<string, NormalizedMessage>();

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = WhatsAppConnectorConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid whatsapp connector config', 'whatsapp', parsed.error.issues.map((i) => ({ path: String(i.path), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = whatsappCapabilities(this.config.maxMessageLength);
    this.injection = extractInjection(ctx.config);
    this.clock = this.injection.clock ?? realClock;
    this.bridge = buildSafetyBridge('whatsapp', ctx.config);
    this.rateModel = new RateLimitModel('whatsapp', () => this.clock.now());
    this.http =
      this.injection.http ??
      new FetchPlatformClient({
        apiBase: this.config.bridgeBase,
        platform: 'whatsapp',
        rateModel: this.rateModel,
      });
    this.api = new WhatsAppBridgeApi(this.http);
    this.fanout = new ConnectorEventFanout(ctx);
    const store = this.injection.sessionStore ?? new MemoryWhatsAppSessionStore(this.config.storedSession);
    this.session = new WhatsAppSessionManager({
      store,
      pairing: this.api,
      clock: this.clock,
      qrRefreshMs: this.config.qrRefreshMs,
      onEvent: (event) => this.handleSessionLifecycle(event),
    });
    this.queue = new RateLimitQueue({
      platform: 'whatsapp',
      clock: { now: () => this.clock.now(), sleep: (ms, signal) => this.clock.sleep(ms, signal) },
      callsPerSecond: 10, // bridge-side throttle to stay ban-safe
      onRateLimit: (event) => {
        void this.bridge.recordRateLimitHit(event, this.id);
        this.fanout.emit(event);
      },
    });
    this.sm = new ConnectionStateMachine({
      platform: 'whatsapp',
      onTransition: (event) => this.fanout.emit(event),
      clock: () => this.clock.now(),
    });
  }

  /* ---------------- lifecycle ---------------- */

  /**
   * Connect: run the QR/session lifecycle (QR events surface for the
   * renderer), then start the event feed. Resolves only when ready — a
   * connector cannot operate while unpaired.
   */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected' && this.session.sessionState === 'ready') return;
    // A re-pair after a feed invalidation starts from a non-disconnected state
    // (connected-but-invalidated / degraded) — snap to a legal connect start.
    if (this.sm.current !== 'disconnected') this.sm.reset();
    this.sm.beginConnect();
    await this.bridge.recordLifecycle('connect', { instanceId: this.id, tosRisk: 'unofficial-bridge' }, this.id);
    try {
      await this.session.begin(signal);
      if (this.session.sessionState !== 'ready') {
        throw new ConnectorStateError(
          `whatsapp pairing incomplete (state '${this.session.sessionState}'): scan the emitted QR to continue`,
          'whatsapp',
          'connecting',
          'ready',
        );
      }
      this.sm.markConnected();
      const pollFn: PollFn = async (cursor, pollSignal) => {
        const batch = await this.queue.submit(() => this.api.feed(cursor, pollSignal), { priority: PRIORITY.background, bucket: 'whatsapp:feed' });
        const events: string[] = [
          ...batch.sessionEvents.map((e) => JSON.stringify(e)),
          ...batch.messageEvents.map((e) => JSON.stringify(e)),
        ];
        return { events, cursor: batch.cursor };
      };
      this.feed = new LongPollTransport({
        platform: 'whatsapp',
        poll: this.injection.poll ?? pollFn,
        clock: this.clock as TransportClock,
        idleDelayMs: this.config.idleDelayMs,
        onFrame: (frame) => this.handleFeedFrame(frame.data),
        onLifecycle: (event) => {
          if (event.kind === 'error') this.sm.markDegraded(`feed error: ${event.detail ?? ''}`);
        },
        signal,
      });
      void this.feed.start(signal).catch(() => undefined);
    } catch (e) {
      const err = toConnectorError(e, 'whatsapp');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  /** Disconnect (idempotent). */
  async disconnect(reason = 'user-request'): Promise<void> {
    this.feed?.stop();
    this.feed = null;
    this.session.stopRefresh();
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
    await this.bridge.recordLifecycle('disconnect', { reason }, this.id);
  }

  /** Health snapshot (never throws). */
  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected' && this.session.sessionState === 'ready') {
      return { status: 'healthy', detail: `linked ${this.session.linkedAccount?.wid ?? 'unknown'}`, checkedAt: this.clock.now(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (this.session.sessionState === 'conflict') {
      return { status: 'unhealthy', detail: 'device conflict: another device took the link', checkedAt: this.clock.now() };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') {
      return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock.now() };
    }
    return { status: 'unhealthy', detail: `session '${this.session.sessionState}'`, checkedAt: this.clock.now() };
  }

  /* ---------------- outbound ---------------- */

  /** Send a text message (chunked at the 65k cap; mentions rendered). */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    this.session.requireReady();
    await this.bridge.authorizeOutboundMessage(input, { traceId: this.id });
    const payload = whatsappSendPayload(input);
    const body = String(payload['body'] ?? '');
    const plan = planChunks(body, 'whatsapp', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const sent = await this.queue.submit(() => this.api.sendText(input.channelId, chunk.text, signal), { priority: PRIORITY.userMessage, bucket: 'whatsapp:send' });
      const message = this.toOutboundEnvelope(input, sent.id, chunk.text, count === 1 ? input.attachments : []);
      this.outboundById.set(sent.id, message);
      last = message;
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /**
   * Platform extension: send a voice-note placeholder — the attachment's
   * uploadRef carries the bridge media id (a real voice note uploads the ogg
   * bytes; tests use the placeholder to verify the shape).
   */
  async sendVoiceNotePlaceholder(chatId: string, durationMs: number, transcript = '', signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    this.session.requireReady();
    await this.bridge.authorizeOutbound(
      { kind: 'tool-call', name: 'connector.whatsapp.sendMessage', params: { chatId, kind: 'voice-note', durationMs } },
      { traceId: this.id },
    );
    const sent = await this.queue.submit(
      () =>
        this.api.sendMedia(
          chatId,
          {
            type: 'ptt',
            base64: '',
            filename: `voice-note-${durationMs}ms.opus`,
            mimetype: 'audio/ogg; codecs=opus',
          },
          transcript,
          signal,
        ),
      { priority: PRIORITY.userMessage, bucket: 'whatsapp:send' },
    );
    const message = this.toOutboundEnvelope(
      { channelId: chatId, text: transcript, threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null },
      sent.id,
      transcript,
      [],
    );
    this.outboundById.set(sent.id, message);
    this.fanout.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    return { messageId: sent.id, message, chunked: false, chunkCount: 1 };
  }

  /** Platform extension: upload + send media (image/video/audio/document). */
  async sendMediaMessage(chatId: string, media: { kind: 'image' | 'video' | 'audio' | 'document'; base64: string; filename: string; mimeType: string }, caption = '', signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    this.session.requireReady();
    await this.bridge.authorizeOutbound(
      { kind: 'tool-call', name: 'connector.whatsapp.sendMessage', params: { chatId, kind: 'media', filename: media.filename } },
      { traceId: this.id },
    );
    const sent = await this.queue.submit(
      () => this.api.sendMedia(chatId, { type: media.kind, base64: media.base64, filename: media.filename, mimetype: media.mimeType }, caption, signal),
      { priority: PRIORITY.userMessage, bucket: 'whatsapp:send' },
    );
    const message = this.toOutboundEnvelope(
      { channelId: chatId, text: caption, threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null },
      sent.id,
      caption,
      [],
    );
    this.outboundById.set(sent.id, message);
    this.fanout.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    return { messageId: sent.id, message, chunked: false, chunkCount: 1 };
  }

  /** Media upload body for an existing normalized attachment (helper). */
  mediaPayloadFor(attachment: { kind: string; filename: string; mimeType: string; uploadRef: string | null }): Record<string, unknown> {
    return whatsappMediaPayload(attachment);
  }

  /** Edits are receive-side only on the bridge — throws (capability false). */
  async editMessage(_target?: MessageTarget & { messageId: string }, _text?: string): Promise<NormalizedMessage> {
    throw new ConnectorStateError('whatsapp bridge does not support outbound edits', 'whatsapp', this.sm.current, 'connected');
  }

  /** Deletes are receive-side only on the bridge — throws (capability false). */
  async deleteMessage(_target?: MessageTarget & { messageId: string }): Promise<void> {
    throw new ConnectorStateError('whatsapp bridge does not support outbound deletes', 'whatsapp', this.sm.current, 'connected');
  }

  /** Typing indicator (chat_presence typing). */
  async setTyping(channelId: string, _threadId?: string | null, durationMs?: number, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.whatsapp.setTyping', params: { channelId } }, { traceId: this.id });
    const presence = durationMs === 0 ? 'paused' : 'typing';
    await this.queue.submit(() => this.api.chatPresence(channelId, presence, signal), { priority: PRIORITY.interactive, bucket: 'whatsapp:presence' });
  }

  /** Reactions are not exposed by the bridge — throws (capability false). */
  async addReaction(_input?: ReactionInput, _signal?: AbortSignal): Promise<void> {
    throw new ConnectorStateError('whatsapp bridge does not expose reaction sends', 'whatsapp', this.sm.current, 'connected');
  }

  /** Reactions are not exposed by the bridge — throws (capability false). */
  async removeReaction(_input?: ReactionInput, _signal?: AbortSignal): Promise<void> {
    throw new ConnectorStateError('whatsapp bridge does not expose reaction sends', 'whatsapp', this.sm.current, 'connected');
  }

  /* ---------------- enumeration + lookup ---------------- */

  /** List chats (group vs DM) from the bridge. */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    const chats = await this.queue.submit(() => this.api.listChats(signal), { priority: PRIORITY.background, bucket: 'whatsapp:chats' });
    const out: ChannelInfo[] = [];
    for (const chat of chats) {
      const info: ChannelInfo = {
        id: chat.id,
        name: chat.name ?? chat.id,
        type: chat.isGroup ? 'group-dm' : 'dm',
        parentId: null,
        topic: null,
        memberCount: chat.participantCount,
        isPrivate: !chat.isGroup,
        lastActiveAt: null,
      };
      this.chatCache.set(chat.id, info);
      out.push(info);
    }
    return out;
  }

  /** Resolve a phone-number mention (`@+15551234567`) ↔ chat. */
  async resolveMention(query: { username?: string; platformUserId?: string }): Promise<NormalizedMention | null> {
    const target = query.platformUserId ?? query.username ?? null;
    if (target === null) return null;
    const phone = target.replace(/^@/, '');
    if (!/^\+\d{6,18}$/.test(phone)) return null;
    const chatId = `${phone}@c.us`;
    return { platformUserId: chatId, username: phone, displayName: this.chatCache.get(chatId)?.name ?? null, broadcast: false, channelId: null };
  }

  /* ---------------- events ---------------- */

  /** Subscribe to connector events. */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  /** Last emitted QR (renderer bridge) + history. */
  get lastQr(): string | null {
    return this.qrHistory.length > 0 ? this.qrHistory[this.qrHistory.length - 1]! : null;
  }

  /* ---------------- history + presence ---------------- */

  /** History is not exposed by the bridge — throws (capability false). */
  async fetchHistory(_channelId?: string, _opts?: { cursor?: string | null; limit?: number }): Promise<MessageHistoryPage> {
    throw new ConnectorStateError('whatsapp bridge does not expose history', 'whatsapp', this.sm.current, 'connected');
  }

  /** Presence from chat_presence events (bridge best-effort). */
  async presence(userIds: readonly string[]): Promise<UserPresence[]> {
    return userIds.map((id) => ({ platformUserId: id, status: this.presenceCache.get(id) ?? 'offline' }));
  }

  private readonly presenceCache = new Map<string, 'online' | 'away' | 'dnd' | 'offline'>();

  /** Update delivery status (message_ack: 1/2/3 → sent/delivered/read). */
  updateDeliveryStatus(_channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundById.get(messageId);
    if (!existing) return;
    this.outboundById.set(messageId, { ...existing, delivery: { status, at: at ?? this.clock.now(), error: null } });
  }

  /* ---------------- internals ---------------- */

  private handleSessionLifecycle(event: { kind: string; qr?: { qr: string; attempt: number; expiresAt: number } }): void {
    if (event.kind === 'qr' && event.qr !== undefined) {
      this.qrHistory.push(event.qr.qr);
      if (this.qrHistory.length > 8) this.qrHistory.shift();
    }
  }

  private handleFeedFrame(data: string): void {
    let parsed: { kind: string; payload?: unknown };
    try {
      parsed = JSON.parse(data) as { kind: string; payload?: unknown };
    } catch {
      this.sm.markDegraded('malformed whatsapp feed frame');
      return;
    }
    switch (parsed.kind) {
      case 'message': {
        try {
          const normalized = whatsappMessageToNormalized(parsed.payload as never, this.session.linkedAccount?.wid ?? '');
          this.warmChatFromMessage(normalized);
          void this.dispatchInbound(normalized);
        } catch (e) {
          this.sm.markDegraded(`malformed message: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
      case 'message_ack': {
        try {
          const ack = parseWhatsAppAck(parsed.payload);
          this.updateDeliveryStatus(ack.chatId, ack.id, ackToDelivery(ack.ack), ack.at ?? this.clock.now());
        } catch {
          this.sm.markDegraded('malformed ack');
        }
        return;
      }
      case 'message_edit': {
        const edit = WhatsAppEditEventSchema.parse(parsed.payload);
        this.fanout.emit({ type: 'message.edited', messageId: edit.id, platform: 'whatsapp', channelId: edit.chatId, newText: edit.newBody, editedAt: edit.editTimestamp });
        return;
      }
      case 'message_revoke': {
        try {
          const revoke = parseWhatsAppRevoke(parsed.payload);
          this.fanout.emit({ type: 'message.deleted', messageId: revoke.id, platform: 'whatsapp', channelId: revoke.chatId, threadId: null, deletedAt: revoke.at });
        } catch {
          this.sm.markDegraded('malformed revoke');
        }
        return;
      }
      case 'chat_presence': {
        const presence = WhatsAppPresenceEventSchema.parse(parsed.payload);
        const typing = whatsappTypingUser(presence);
        this.presenceCache.set(
          presence.userId,
          presence.presence === 'available' ? 'online' : presence.presence === 'unavailable' ? 'offline' : 'online',
        );
        if (typing.isTyping) {
          this.fanout.emit({ type: 'typing', platform: 'whatsapp', channelId: typing.channelId, userId: typing.userId, startedAt: presence.at, durationMs: null });
        }
        return;
      }
      default: {
        // session events on the feed fold into the lifecycle machine
        if (parsed.kind.startsWith('pairing.') || parsed.kind === 'qr' || parsed.kind === 'ready' || parsed.kind === 'authenticated' || parsed.kind === 'disconnected') {
          void this.session
            .handleSessionEvent(parsed as never)
            .then(() => {
              const state = this.session.sessionState;
              if (state === 'ready' && this.sm.current !== 'connected') this.sm.markConnected();
              // an invalidated / logged-out / conflicted session makes the
              // connection unusable — surface it instead of sitting 'connected'
              if ((state === 'qr_pending' || state === 'logged_out' || state === 'conflict') && this.sm.current === 'connected') {
                this.sm.markDegraded(`session '${state}': re-pair required`);
              }
            })
            .catch(() => undefined);
        }
        return;
      }
    }
  }

  private async dispatchInbound(message: NormalizedMessage): Promise<void> {
    try {
      const result = await this.bridge.processInbound(message, { traceId: this.id });
      this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock.now() });
    } catch (e) {
      const err = toConnectorError(e, 'whatsapp');
      this.sm.markDegraded(`inbound pipeline failed: ${err.message}`);
    }
  }

  private warmChatFromMessage(message: NormalizedMessage): void {
    if (this.chatCache.has(message.channelId)) return;
    this.chatCache.set(message.channelId, {
      id: message.channelId,
      name: message.channelId,
      type: message.channelType === 'group-dm' ? 'group-dm' : 'dm',
      parentId: null,
      topic: null,
      memberCount: null,
      isPrivate: message.channelType === 'dm',
      lastActiveAt: message.createdAt,
    });
  }

  private toOutboundEnvelope(input: SendMessageInput, id: string, text: string, attachments: SendMessageInput['attachments']): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id,
      platform: 'whatsapp',
      channelId: input.channelId,
      channelType: input.channelId.endsWith('@g.us') ? 'group-dm' : 'dm',
      threadId: null,
      parentId: input.parentId,
      author: { platformUserId: this.session.linkedAccount?.wid ?? 'me@c.us', username: 'me', displayName: this.session.linkedAccount?.pushname ?? null, isBot: false, isSelf: true },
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

  /** Session state (qr_pending / ready / conflict ...). */
  get pairingState(): string {
    return this.session.sessionState;
  }
}

/** Extract transport injection from config (typed shape check). */
function extractInjection(config: Record<string, unknown>): WhatsAppTransportInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: WhatsAppTransportInjection = {};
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
  const sessionStore = rec['sessionStore'];
  if (sessionStore !== null && sessionStore !== undefined && typeof sessionStore === 'object' && typeof (sessionStore as Record<string, unknown>)['load'] === 'function') {
    out.sessionStore = sessionStore as WhatsAppSessionStore;
  }
  return out;
}

/** Connector factory registered in personal/index.ts. */
export const whatsappConnectorFactory = (ctx: ConnectorContext): WhatsAppConnector => new WhatsAppConnector(ctx);
