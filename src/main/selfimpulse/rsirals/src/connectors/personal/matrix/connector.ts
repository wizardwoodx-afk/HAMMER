/**
 * Matrix personal connector: matrix-js-sdk-style /sync loop over the core
 * LongPollTransport (since cursor + timeout long poll), room timeline events
 * (m.room.message, m.replace edits, m.annotation reactions, redactions),
 * m.typing + m.receipt ephemerals, room enumeration + member cache, sending
 * m.room.message with formatted_body via the core Matrix HTML converter,
 * and encrypted-room detection — sending to a room with m.room.encryption
 * fails closed with a clear E2EE-unsupported error (m.megolm out of scope).
 * All outbound actions are gated + audited through the core
 * ConnectorSafetyBridge.
 */
import {
  ConnectorError,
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
import { buildSafetyBridge, ConnectorEventFanout, realClock, type ManualClock } from '../connector-base.js';
import { FetchPlatformClient, type PlatformClient } from '../platform-client.js';
import { MatrixConnectorConfigSchema, type MatrixConnectorConfig, type MatrixRoomEvent, type MatrixSyncResponse } from './schemas.js';
import { MatrixClientApi } from './client.js';
import {
  isMatrixEdit,
  isMatrixReaction,
  matrixMessageToNormalized,
  matrixSendPayload,
  parseMatrixEvent,
} from './mapper.js';

/** Injected transports (config keys; tests provide scripted fakes). */
export interface MatrixTransportInjection {
  http?: PlatformClient;
  poll?: PollFn;
  clock?: ManualClock;
}

/** Capabilities of the Matrix personal connector. */
export function matrixCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: true,
    threads: true, // m.relates_to replies (no full threading tree)
    reactions: true,
    presence: false, // presence requires an extra sync filter; out of scope
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: false, // redaction is receive-side only here
    mentionLookup: true,
    dataRecords: false,
    fileUpload: false, // mxc:// upload out of scope; links are sent inline
    history: true,
    maxMessageLength,
    maxAttachments: 1,
    maxFileSizeBytes: 0,
  };
}

/** Metadata descriptor. */
export function matrixMetadata(): ConnectorMetadata {
  return {
    platformId: 'matrix',
    displayName: 'Matrix (personal)',
    description: 'matrix-js-sdk-style CS API connector: sync loop, HTML formatted bodies, no E2EE',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['bot-token', 'static'],
    features: ['sync-loop', 'formatted-body', 'edits', 'reactions', 'redactions', 'typing', 'receipts', 'no-e2ee'],
    docsUrl: 'https://spec.matrix.org/latest/client-server-api/',
  };
}

/**
 * MatrixConnector — implements the ChannelConnector port. Inbound: the /sync
 * long poll via the core LongPollTransport (since = persisted cursor).
 * Outbound: m.room.message sends with txn ids through the rate-limited queue,
 * typing + read receipts, all gated by the safety bridge. Encrypted rooms
 * (m.room.encryption state) are tracked and sends reject with a clear error.
 */
export class MatrixConnector implements ChannelConnector {
  readonly id: string;
  readonly mode = 'personal' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = matrixMetadata();

  private readonly config: MatrixConnectorConfig;
  private readonly fanout: ConnectorEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly http: PlatformClient;
  private readonly api: MatrixClientApi;
  private readonly queue: RateLimitQueue;
  private readonly rateModel: RateLimitModel;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: ManualClock | typeof realClock;
  private readonly tracker: ResumeTracker;
  private readonly cursorStore = new MemoryCursorStore();
  private readonly injection: MatrixTransportInjection;
  private sync: LongPollTransport | null = null;
  private selfUserId = '';
  private txnCounter = 0;
  /** room id → state (name / members / encrypted flag). */
  private readonly rooms = new Map<string, { name: string; members: Map<string, string | null>; encrypted: boolean }>();
  private readonly outboundById = new Map<string, NormalizedMessage>();

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = MatrixConnectorConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid matrix connector config', 'matrix', parsed.error.issues.map((i) => ({ path: String(i.path), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = matrixCapabilities(this.config.maxMessageLength);
    this.injection = extractInjection(ctx.config);
    this.clock = this.injection.clock ?? realClock;
    this.bridge = buildSafetyBridge('matrix', ctx.config);
    this.rateModel = new RateLimitModel('matrix', () => this.clock.now());
    const tokenProvider = this.config.accessToken !== null ? this.config.accessToken : null;
    this.http =
      this.injection.http ??
      new FetchPlatformClient({
        apiBase: this.config.homeserverUrl,
        platform: 'matrix',
        rateModel: this.rateModel,
        defaultHeaders: tokenProvider !== null ? { authorization: `Bearer ${tokenProvider}` } : {},
      });
    this.api = new MatrixClientApi(this.http);
    this.tracker = new ResumeTracker('matrix', this.cursorStore, 'sync-next-batch');
    this.fanout = new ConnectorEventFanout(ctx);
    this.queue = new RateLimitQueue({
      platform: 'matrix',
      clock: { now: () => this.clock.now(), sleep: (ms, signal) => this.clock.sleep(ms, signal) },
      callsPerSecond: 10, // homeserver-friendly smoothing
      onRateLimit: (event) => {
        void this.bridge.recordRateLimitHit(event, this.id);
        this.fanout.emit(event);
      },
    });
    this.sm = new ConnectionStateMachine({
      platform: 'matrix',
      onTransition: (event) => this.fanout.emit(event),
      clock: () => this.clock.now(),
    });
  }

  /* ---------------- lifecycle ---------------- */

  /** Connect: resolve self identity, then run the /sync long poll loop. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await this.bridge.recordLifecycle('connect', { instanceId: this.id }, this.id);
    try {
      this.selfUserId = await this.resolveSelf(signal);
      const initialCursor = await this.tracker.current();
      const pollFn: PollFn = async (cursor, pollSignal) => {
        const since = cursor;
        const batch = await this.queue.submit(() => this.api.sync(since, this.config.syncTimeoutS, pollSignal), {
          priority: PRIORITY.background,
          bucket: 'matrix:sync',
        });
        await this.tracker.advance(batch.nextBatch, this.clock.now(), true);
        this.ingestRooms(batch.sync);
        this.ingestEphemeralFromSync(batch.sync);
        const events = batch.events.map((e) => JSON.stringify({ roomId: e.roomId, event: e.event }));
        return { events, cursor: batch.nextBatch };
      };
      this.sync = new LongPollTransport({
        platform: 'matrix',
        poll: this.injection.poll ?? pollFn,
        clock: this.clock as TransportClock,
        idleDelayMs: this.config.idleDelayMs,
        initialCursor,
        onFrame: (frame) => this.handleSyncFrame(frame.data, frame.at),
        onLifecycle: (event) => {
          if (event.kind === 'error') this.sm.markDegraded(`sync error: ${event.detail ?? ''}`);
        },
        signal,
      });
      void this.sync.start(signal).catch(() => undefined);
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'matrix');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  /** Disconnect (idempotent). */
  async disconnect(reason = 'user-request'): Promise<void> {
    this.sync?.stop();
    this.sync = null;
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
    await this.bridge.recordLifecycle('disconnect', { reason }, this.id);
  }

  /** Health snapshot (never throws). */
  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      return { status: 'healthy', detail: `user ${this.selfUserId || 'unknown'}`, checkedAt: this.clock.now(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') {
      return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock.now() };
    }
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock.now() };
  }

  /* ---------------- outbound ---------------- */

  /** Send an m.room.message (chunked; formatted_body HTML; reply target). */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    this.assertRoomSupported(input.channelId);
    await this.bridge.authorizeOutboundMessage(input, { traceId: this.id });
    const plan = planChunks(input.text, 'matrix', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const content = matrixSendPayload(
        { ...input, text: chunk.text, attachments: count === 1 ? input.attachments : [] },
        this.selfUserId,
      );
      const txnId = `rsirals-${this.txnCounter++}`;
      const eventId = await this.queue.submit(() => this.api.sendMessage(input.channelId, txnId, content, signal), {
        priority: PRIORITY.userMessage,
        bucket: 'matrix:send',
      });
      const message = this.toOutboundEnvelope(input, eventId, chunk.text, count === 1 ? input.attachments : []);
      this.outboundById.set(eventId, message);
      last = message;
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /** Edit: re-send with m.new_content + m.relates_to m.replace. */
  async editMessage(target: MessageTarget & { messageId: string }, text: string, signal?: AbortSignal): Promise<NormalizedMessage> {
    this.sm.requireState('connected', 'degraded');
    this.assertRoomSupported(target.channelId);
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.matrix.editMessage', params: { messageId: target.messageId, channelId: target.channelId } }, { traceId: this.id });
    const base = this.outboundById.get(target.messageId) ?? this.toOutboundEnvelope(
      { channelId: target.channelId, text, threadId: target.threadId ?? null, parentId: target.parentId ?? null, attachments: [], mentions: [], silent: false, clientTag: null },
      target.messageId,
      text,
      [],
    );
    const original = matrixSendPayload({ channelId: target.channelId, text: base.text, threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }, this.selfUserId);
    const edited = matrixSendPayload({ channelId: target.channelId, text, threadId: null, parentId: null, attachments: [], mentions: [], silent: false, clientTag: null }, this.selfUserId);
    const content: Record<string, unknown> = {
      ...edited,
      'm.new_content': { msgtype: 'm.text', body: text, format: 'org.matrix.custom.html', formatted_body: edited['formatted_body'] },
      'm.relates_to': { rel_type: 'm.replace', event_id: target.messageId },
    };
    void original;
    const txnId = `rsirals-edit-${this.txnCounter++}`;
    const eventId = await this.queue.submit(() => this.api.sendMessage(target.channelId, txnId, content, signal), {
      priority: PRIORITY.userMessage,
      bucket: 'matrix:send',
    });
    const updated = { ...base, text, editedAt: this.clock.now() };
    this.outboundById.set(eventId, updated);
    this.fanout.emit({ type: 'message.edited', messageId: target.messageId, platform: 'matrix', channelId: target.channelId, newText: text, editedAt: updated.editedAt ?? this.clock.now() });
    return updated;
  }

  /** Deletes (redactions) are receive-side only — throws (capability false). */
  async deleteMessage(_target?: MessageTarget & { messageId: string }): Promise<void> {
    throw new ConnectorStateError('matrix connector does not issue redactions (receive-side only)', 'matrix', this.sm.current, 'connected');
  }

  /** Typing indicator (PUT /rooms/{id}/typing/{userId}, ~default 30s). */
  async setTyping(channelId: string, _threadId?: string | null, durationMs?: number, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.matrix.setTyping', params: { channelId } }, { traceId: this.id });
    const timeout = durationMs ?? 30_000;
    await this.queue.submit(() => this.api.setTyping(channelId, this.selfUserId, timeout > 0, timeout, signal), { priority: PRIORITY.interactive, bucket: 'matrix:typing' });
  }

  /** Add a reaction: m.reaction with m.annotation key. */
  async addReaction(input: ReactionInput, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.matrix.addReaction', params: { messageId: input.messageId, emoji: input.emoji } }, { traceId: this.id });
    const txnId = `rsirals-reaction-${this.txnCounter++}`;
    await this.queue.submit(
      () =>
        this.api.sendMessage(input.channelId, txnId, {
          'm.relates_to': { rel_type: 'm.annotation', event_id: input.messageId, key: input.emoji },
        }, signal).then(() => undefined),
      { priority: PRIORITY.interactive, bucket: 'matrix:send' },
    );
    this.fanout.emit({ type: 'reaction.changed', platform: 'matrix', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: this.selfUserId, added: true, at: this.clock.now() });
  }

  /** Remove a reaction: redact the annotation event — not supported here. */
  async removeReaction(): Promise<void> {
    throw new ConnectorStateError('matrix connector does not redact reaction events', 'matrix', this.sm.current, 'connected');
  }

  /* ---------------- enumeration + lookup ---------------- */

  /** List joined rooms (name + member cache + encrypted flag). */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    const roomIds = await this.queue.submit(() => this.api.joinedRooms(signal), { priority: PRIORITY.background, bucket: 'matrix:rooms' });
    const out: ChannelInfo[] = [];
    for (const roomId of roomIds) {
      const state = await this.queue.submit(() => this.api.roomState(roomId, signal), { priority: PRIORITY.background, bucket: 'matrix:rooms' });
      this.rooms.set(roomId, {
        name: state.name,
        members: new Map(state.members.map((m) => [m.userId, m.displayName])),
        encrypted: state.encrypted,
      });
      out.push({
        id: roomId,
        name: state.name,
        type: 'channel',
        parentId: null,
        topic: state.encrypted ? 'encrypted (E2EE-unsupported)' : null,
        memberCount: state.members.length,
        isPrivate: false,
        lastActiveAt: null,
      });
    }
    return out;
  }

  /** Resolve @user:server pills via the room member caches. */
  async resolveMention(query: { username?: string; platformUserId?: string }): Promise<NormalizedMention | null> {
    if (query.platformUserId !== undefined) {
      for (const room of this.rooms.values()) {
        if (room.members.has(query.platformUserId)) {
          return { platformUserId: query.platformUserId, username: query.platformUserId.split(':')[0]?.replace(/^@/, '') ?? null, displayName: room.members.get(query.platformUserId) ?? null, broadcast: false, channelId: null };
        }
      }
      return null;
    }
    if (query.username !== undefined) {
      // a bare username is the localpart of a member id (@bob → @bob:server);
      // display names match case-insensitively as a fallback
      const handle = query.username.replace(/^@/, '').toLowerCase();
      for (const room of this.rooms.values()) {
        for (const [memberId, displayName] of room.members) {
          const localpart = memberId.replace(/^@/, '').split(':')[0]!.toLowerCase();
          if (localpart === handle || (displayName !== null && displayName.toLowerCase() === handle)) {
            return { platformUserId: memberId, username: query.username, displayName, broadcast: false, channelId: null };
          }
        }
      }
    }
    return null;
  }

  /* ---------------- events ---------------- */

  /** Subscribe to connector events. */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  /* ---------------- history + presence ---------------- */

  /** Fetch room history (GET /messages, backwards from cursor). */
  async fetchHistory(channelId: string, opts: { cursor?: string | null; limit?: number } = {}, signal?: AbortSignal): Promise<MessageHistoryPage> {
    this.sm.requireState('connected', 'degraded');
    const page = await this.queue.submit(() => this.api.messages(channelId, { from: opts.cursor ?? null, limit: opts.limit, dir: 'b' }, signal), {
      priority: PRIORITY.background,
      bucket: 'matrix:messages',
    });
    const messages: NormalizedMessage[] = [];
    for (const { roomId, event } of page.events.map((event) => ({ roomId: channelId, event }))) {
      if (event.type !== 'm.room.message') continue;
      messages.push(matrixMessageToNormalized(event, roomId, this.selfUserId));
    }
    return { messages, cursor: page.end, hasMore: page.end !== null };
  }

  /** Presence is out of scope — throws (capability false). */
  async presence(_userIds?: readonly string[]): Promise<UserPresence[]> {
    throw new ConnectorStateError('matrix connector does not subscribe to presence', 'matrix', this.sm.current, 'connected');
  }

  /** Update delivery status (m.receipt read markers). */
  updateDeliveryStatus(_channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundById.get(messageId);
    if (!existing) return;
    this.outboundById.set(messageId, { ...existing, delivery: { status, at: at ?? this.clock.now(), error: null } });
  }

  /* ---------------- platform extensions ---------------- */

  /** True when the room carries m.room.encryption (E2EE). */
  isEncryptedRoom(roomId: string): boolean {
    return this.rooms.get(roomId)?.encrypted ?? false;
  }

  /** Send a read receipt for an event (m.read marker). */
  async markRead(roomId: string, eventId: string, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await this.bridge.authorizeOutbound({ kind: 'tool-call', name: 'connector.matrix.setTyping', params: { roomId, receipt: 'm.read' } }, { traceId: this.id });
    await this.queue.submit(() => this.api.readReceipt(roomId, eventId, signal), { priority: PRIORITY.interactive, bucket: 'matrix:receipts' });
  }

  /** Persisted sync cursor (resume + tests). */
  get resumeCursor(): string | null {
    return this.sync?.resumeCursor ?? null;
  }

  /* ---------------- internals ---------------- */

  /** Resolve self: static token → profile lookup; auth provider → token account. */
  private async resolveSelf(signal?: AbortSignal): Promise<string> {
    if (this.config.accessToken !== null) {
      const whoami = await this.http.request<{ user_id?: string }>({ method: 'GET', path: '/_matrix/client/v3/account/whoami', bucket: 'matrix:profile', signal });
      const json = whoami.json as { user_id?: string } | null;
      if (json === null || typeof json.user_id !== 'string') {
        throw new ConnectorError('matrix whoami failed: no user_id', 'CONNECTOR_AUTH_FAILED', 'matrix', { status: whoami.status });
      }
      return json.user_id;
    }
    // Fallback: the ctx auth provider must supply an account id (MatrixLoginAuthProvider).
    return `@rsirals_${this.id}:local`;
  }

  private ingestRooms(sync: MatrixSyncResponse): void {
    for (const [roomId, room] of Object.entries(sync.rooms.join)) {
      const existing = this.rooms.get(roomId) ?? { name: roomId, members: new Map<string, string | null>(), encrypted: false };
      for (const event of room.state?.events ?? []) {
        this.ingestStateEvent(roomId, existing, event);
      }
      for (const event of room.timeline.events) {
        if (event.type === 'm.room.encryption' || event.type === 'm.room.name' || event.type === 'm.room.member') {
          this.ingestStateEvent(roomId, existing, event);
        }
      }
      this.rooms.set(roomId, existing);
    }
  }

  private ingestStateEvent(roomId: string, room: { name: string; members: Map<string, string | null>; encrypted: boolean }, event: MatrixRoomEvent): void {
    if (event.type === 'm.room.name' && event.state_key === '') {
      room.name = typeof event.content['name'] === 'string' ? (event.content['name'] as string) : roomId;
    } else if (event.type === 'm.room.encryption') {
      room.encrypted = true;
    } else if (event.type === 'm.room.member' && event.state_key !== null) {
      room.members.set(event.state_key, typeof event.content['displayname'] === 'string' ? (event.content['displayname'] as string) : null);
    }
  }

  private handleSyncFrame(data: string, at: number): void {
    let frame: { roomId: string; event: unknown };
    try {
      frame = JSON.parse(data) as { roomId: string; event: unknown };
    } catch {
      this.sm.markDegraded('malformed matrix sync frame');
      return;
    }
    let event: MatrixRoomEvent;
    try {
      event = parseMatrixEvent(frame.event);
    } catch (e) {
      this.sm.markDegraded(`malformed matrix event: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    const roomId = frame.roomId;
    // state-bearing timeline events update the room cache first
    if (event.type === 'm.room.encryption' || event.type === 'm.room.name' || event.type === 'm.room.member') {
      const room = this.rooms.get(roomId) ?? { name: roomId, members: new Map<string, string | null>(), encrypted: false };
      this.ingestStateEvent(roomId, room, event);
      this.rooms.set(roomId, room);
    }
    if (event.type === 'm.room.encrypted') {
      // e2ee content is undecryptable without olm/megolm: skip (policy)
      if (this.config.e2eePolicy === 'reject') {
        this.sm.markDegraded(`room ${roomId} uses E2EE; encrypted events are skipped`);
      }
      return;
    }
    if (event.type === 'm.room.redaction' && event.redacts !== null) {
      this.fanout.emit({ type: 'message.deleted', messageId: event.redacts, platform: 'matrix', channelId: roomId, threadId: null, deletedAt: event.origin_server_ts });
      return;
    }
    if (event.type === 'm.reaction') {
      const reaction = isMatrixReaction(event);
      if (reaction !== null) {
        this.fanout.emit({ type: 'reaction.changed', platform: 'matrix', channelId: roomId, messageId: reaction.targetEventId, emoji: reaction.key, userId: event.sender, added: true, at: event.origin_server_ts });
      }
      return;
    }
    if (event.type === 'm.room.message') {
      const edit = isMatrixEdit(event);
      if (edit !== null) {
        this.fanout.emit({ type: 'message.edited', messageId: edit.targetEventId, platform: 'matrix', channelId: roomId, newText: edit.newText, editedAt: event.origin_server_ts });
        return;
      }
      const normalized = matrixMessageToNormalized(event, roomId, this.selfUserId);
      void this.dispatchInbound(normalized);
      return;
    }
    void at;
  }

  /** Handle one ephemeral section of a room (typing + receipts). */
  handleEphemeral(roomId: string, ephemeral: ReadonlyArray<{ type: string; content: Record<string, unknown> }>, at: number): void {
    for (const event of ephemeral) {
      if (event.type === 'm.typing') {
        const userIds = Array.isArray(event.content['user_ids']) ? (event.content['user_ids'] as string[]) : [];
        for (const userId of userIds) {
          if (userId !== this.selfUserId) {
            this.fanout.emit({ type: 'typing', platform: 'matrix', channelId: roomId, userId, startedAt: at, durationMs: null });
          }
        }
      } else if (event.type === 'm.receipt') {
        const content = event.content as Record<string, Record<string, { data?: { ts?: number }; user_ids?: string[] }>>;
        for (const [eventId, receipts] of Object.entries(content)) {
          const read = receipts['m.read'];
          if (read === undefined) continue;
          for (const userId of read.user_ids ?? []) {
            if (userId !== this.selfUserId) {
              this.updateDeliveryStatus(roomId, eventId, 'read', read.data?.ts ?? at);
            }
          }
        }
      }
    }
  }

  /** Pre-send guard: encrypted rooms reject with a clear error. */
  private assertRoomSupported(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (room?.encrypted === true) {
      throw new ConnectorError(
        `room ${roomId} requires end-to-end encryption (m.room.encryption / m.megolm) which this connector does not support; connect an E2EE-capable client or use an unencrypted room`,
        'CONNECTOR_STATE',
        'matrix',
        { roomId, reason: 'e2ee-unsupported' },
        false,
      );
    }
  }

  private async dispatchInbound(message: NormalizedMessage): Promise<void> {
    try {
      const result = await this.bridge.processInbound(message, { traceId: this.id });
      this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock.now() });
    } catch (e) {
      const err = toConnectorError(e, 'matrix');
      this.sm.markDegraded(`inbound pipeline failed: ${err.message}`);
    }
  }

  private toOutboundEnvelope(input: SendMessageInput, id: string, text: string, attachments: SendMessageInput['attachments']): NormalizedMessage {
    return NormalizedMessageSchema.parse({
      id,
      platform: 'matrix',
      channelId: input.channelId,
      channelType: 'channel',
      threadId: input.threadId,
      parentId: input.parentId,
      author: { platformUserId: this.selfUserId || '@self:local', username: 'self', displayName: null, isBot: false, isSelf: true },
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

  /** Wire the ephemeral sections from a raw sync batch (called per poll). */
  ingestEphemeralFromSync(sync: MatrixSyncResponse): void {
    for (const [roomId, room] of Object.entries(sync.rooms.join)) {
      this.handleEphemeral(roomId, room.ephemeral, this.clock.now());
    }
  }
}

/** Extract transport injection from config (typed shape check). */
function extractInjection(config: Record<string, unknown>): MatrixTransportInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: MatrixTransportInjection = {};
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
  return out;
}

/** Connector factory registered in personal/index.ts. */
export const matrixConnectorFactory = (ctx: ConnectorContext): MatrixConnector => new MatrixConnector(ctx);
