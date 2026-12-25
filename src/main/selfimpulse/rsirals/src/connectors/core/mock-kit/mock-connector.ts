/**
 * Mock connectors (mock-kit): complete in-memory implementations of
 * ChannelConnector + DataConnector against which suite tests and the safety
 * bridge run fully offline. Behavior mirrors the real ports contract
 * (idempotent connect, typed errors on misuse, chunking on send).
 */
import { Rng } from '../../../core/utils/rng.js';
import { ConnectorStateError, ConnectorTransportError } from '../errors/index.js';
import { EDIT_POLICIES, applyEdit, applyDelete } from '../message-mapping/edits.js';
import { planChunks } from '../message-mapping/chunking.js';
import type { EventSubscription, ChannelConnector, ConnectorCapabilities, ConnectorContext, DataConnector, MessageTarget } from '../ports.js';
import type { ConnectorEvent } from '../schemas/events.js';
import { ConnectionStateSchema } from '../schemas/events.js';
import type {
  ChannelInfo,
  NormalizedMessage,
  ReactionInput,
  SendMessageInput,
  SendResult,
  UserPresence,
  MessageHistoryPage,
} from '../ports.js';
import type { NormalizedMessage as Msg } from '../schemas/message.js';
import { NormalizedMessageSchema } from '../schemas/message.js';
import type {
  CreateRecordInput,
  NormalizedRecord,
  RecordChange,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
} from '../schemas/record.js';
import { NormalizedRecordSchema } from '../schemas/record.js';
import { ConnectionStateMachine } from '../connection/state-machine.js';

/** Shared mock capability set (a maximally capable fake platform). */
export function mockCapabilities(): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: true,
    threads: true,
    reactions: true,
    presence: true,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: true,
    mentionLookup: true,
    dataRecords: false,
    fileUpload: true,
    history: true,
    maxMessageLength: 2000,
    maxAttachments: 5,
    maxFileSizeBytes: 10 * 1024 * 1024,
  };
}

type ConnectorEventHandler = (event: ConnectorEvent) => void | Promise<void>;

/**
 * MockChannelConnector — an in-memory chat platform. Channels + messages
 * live in Maps; `deliver` injects inbound messages (simulating the platform)
 * which flow to `receive()` subscribers.
 */
export class MockChannelConnector implements ChannelConnector {
  readonly id: string;
  readonly mode: 'personal' | 'enterprise';
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = {
    platformId: 'mock',
    displayName: 'Mock Chat',
    description: 'In-memory channel connector for offline tests',
    mode: 'personal' as const,
    version: '1.0.0',
    authKinds: ['oauth2-pkce'] as const,
    features: ['threads', 'reactions', 'presence'],
  };
  readonly channels = new Map<string, ChannelInfo>();
  readonly messages = new Map<string, Msg>();
  readonly typingIndicators: Array<{ channelId: string; at: number }> = [];
  readonly reactions: Array<{ messageId: string; emoji: string; added: boolean; at: number }> = [];
  readonly presenceMap = new Map<string, UserPresence>();

  private readonly sm: ConnectionStateMachine;
  private readonly handlers = new Map<string, ConnectorEventHandler>();
  private readonly ctx: ConnectorContext;
  private readonly rng: Rng;
  private handlerSeq = 0;

  constructor(ctx: ConnectorContext, opts: { platformId?: string; mode?: 'personal' | 'enterprise'; seed?: number; capabilities?: ConnectorCapabilities } = {}) {
    this.id = ctx.instanceId;
    this.mode = opts.mode ?? 'personal';
    this.capabilities = opts.capabilities ?? mockCapabilities();
    this.ctx = ctx;
    this.rng = new Rng(opts.seed ?? 42);
    this.sm = new ConnectionStateMachine({ platform: this.metadata.platformId, onTransition: (e) => this.ctx.emit(e) });
    this.channels.set('C1', {
      id: 'C1',
      name: 'general',
      type: 'channel',
      parentId: null,
      topic: 'Testing',
      memberCount: 2,
      isPrivate: false,
      lastActiveAt: null,
    });
    this.channels.set('C2', {
      id: 'C2',
      name: 'random',
      type: 'channel',
      parentId: null,
      topic: null,
      memberCount: 2,
      isPrivate: false,
      lastActiveAt: null,
    });
  }

  /** Connect (idempotent). */
  async connect(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new ConnectorTransportError('connect aborted', 'mock', { clean: true, retryable: false });
    if (this.sm.current === 'disconnected') {
      this.sm.beginConnect();
      this.sm.markConnected();
    }
  }

  /** Disconnect (idempotent). */
  async disconnect(reason = 'user-request'): Promise<void> {
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  /** Cheap health probe. */
  async health(signal?: AbortSignal): Promise<{ status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown'; detail?: string; latencyMs?: number; checkedAt: number; connectedForMs?: number }> {
    if (signal?.aborted) return { status: 'unknown', detail: 'aborted', checkedAt: Date.now() };
    const snap = this.sm.snapshot();
    return {
      status: snap.state === 'connected' ? 'healthy' : snap.state === 'degraded' ? 'degraded' : 'unhealthy',
      detail: snap.state,
      checkedAt: Date.now(),
      connectedForMs: snap.connectedForMs ?? undefined,
    };
  }

  /** Connection state ('disconnected' | 'connecting' | ...). */
  get state(): string {
    return ConnectionStateSchema.parse(this.sm.current);
  }

  /** Send a message: chunked per maxMessageLength, echoed as message.sent. */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    if (signal?.aborted) throw new ConnectorTransportError('send aborted', 'mock', { clean: true, retryable: false });
    const plan = planChunks(input.text, 'mock', { maxChars: this.capabilities.maxMessageLength });
    let last: Msg | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const message = NormalizedMessageSchema.parse({
        id: `m-${this.rng.int(1_000_000)}`,
        platform: 'mock',
        channelId: input.channelId,
        channelType: 'channel',
        threadId: input.threadId ?? null,
        parentId: input.parentId ?? null,
        author: { platformUserId: 'self', username: 'mockbot', displayName: 'Mock Bot', isBot: true, isSelf: true },
        text: chunk.text,
        blocks: [],
        attachments: count === 1 ? input.attachments : [],
        mentions: input.mentions,
        reactions: [],
        createdAt: Date.now(),
        editedAt: null,
        deletedAt: null,
        delivery: { status: 'sent', at: Date.now(), error: null },
        language: null,
        pinned: false,
        silent: input.silent,
      });
      this.messages.set(message.id, message);
      last = message;
      this.ctx.emit({ type: 'message.sent', message, sentAt: message.createdAt });
    }
    return {
      messageId: last!.id,
      message: last!,
      chunked: plan.chunked,
      chunkCount: count,
    };
  }

  /** Edit a message within the mock platform's edit policy. */
  async editMessage(target: MessageTarget & { messageId: string }, text: string): Promise<NormalizedMessage> {
    this.sm.requireState('connected', 'degraded');
    const existing = this.messages.get(target.messageId);
    if (!existing) throw new ConnectorStateError(`unknown message '${target.messageId}'`, 'mock', 'connected', 'connected');
    const { message, event } = applyEdit(existing, text, Date.now(), EDIT_POLICIES['mock'] ?? { platform: 'mock', windowMs: null, maxEdits: null });
    this.messages.set(message.id, message);
    this.ctx.emit(event);
    return message;
  }

  /** Delete a message (tombstone). */
  async deleteMessage(target: MessageTarget & { messageId: string }): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    const existing = this.messages.get(target.messageId);
    if (!existing) throw new ConnectorStateError(`unknown message '${target.messageId}'`, 'mock', 'connected', 'connected');
    const { message, event } = applyDelete(existing, Date.now());
    this.messages.set(message.id, message);
    this.ctx.emit(event);
  }

  /** Record a typing indicator. */
  async setTyping(channelId: string, threadId?: string | null, durationMs?: number): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    this.typingIndicators.push({ channelId: `${channelId}${threadId ? `/${threadId}` : ''}`, at: Date.now() });
    this.ctx.emit({
      type: 'typing',
      platform: 'mock',
      channelId,
      userId: 'self',
      startedAt: Date.now(),
      durationMs: durationMs ?? null,
    });
  }

  /** Add a reaction. */
  async addReaction(input: ReactionInput): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    const existing = this.messages.get(input.messageId);
    if (!existing) throw new ConnectorStateError(`unknown message '${input.messageId}'`, 'mock', 'connected', 'connected');
    this.reactions.push({ messageId: input.messageId, emoji: input.emoji, added: true, at: Date.now() });
    const updated: Msg = {
      ...existing,
      reactions: [...existing.reactions.filter((r) => r.emoji !== input.emoji), { emoji: input.emoji, count: 1, userIds: ['self'] }],
    };
    this.messages.set(updated.id, updated);
    this.ctx.emit({ type: 'reaction.changed', platform: 'mock', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: 'self', added: true, at: Date.now() });
  }

  /** Remove a reaction. */
  async removeReaction(input: ReactionInput): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    const existing = this.messages.get(input.messageId);
    if (!existing) throw new ConnectorStateError(`unknown message '${input.messageId}'`, 'mock', 'connected', 'connected');
    this.reactions.push({ messageId: input.messageId, emoji: input.emoji, added: false, at: Date.now() });
    const updated: Msg = { ...existing, reactions: existing.reactions.filter((r) => r.emoji !== input.emoji) };
    this.messages.set(updated.id, updated);
    this.ctx.emit({ type: 'reaction.changed', platform: 'mock', channelId: input.channelId, messageId: input.messageId, emoji: input.emoji, userId: 'self', added: false, at: Date.now() });
  }

  /** Enumerate channels. */
  async listChannels(): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    return [...this.channels.values()];
  }

  /** Resolve a mention (deterministic user table). */
  async resolveMention(query: { username?: string; platformUserId?: string }): Promise<{ platformUserId: string; username: string | null; displayName: string | null; broadcast: boolean; channelId: string | null } | null> {
    const users: Record<string, string> = { alice: 'U1', bob: 'U2', carol: 'U3' };
    if (query.username && users[query.username]) {
      return { platformUserId: users[query.username]!, username: query.username, displayName: query.username.toUpperCase(), broadcast: false, channelId: null };
    }
    for (const [name, id] of Object.entries(users)) {
      if (id === query.platformUserId) {
        return { platformUserId: id, username: name, displayName: name.toUpperCase(), broadcast: false, channelId: null };
      }
    }
    return null;
  }

  /** Subscribe to events. */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    const id = `sub-${++this.handlerSeq}`;
    this.handlers.set(id, handler);
    return {
      id,
      unsubscribe: () => {
        this.handlers.delete(id);
      },
    };
  }

  /** Fetch history (all messages in a channel, newest first page). */
  async fetchHistory(channelId: string, opts: { cursor?: string | null; limit?: number; threadId?: string | null } = {}): Promise<MessageHistoryPage> {
    this.sm.requireState('connected', 'degraded');
    const all = [...this.messages.values()]
      .filter((m) => m.channelId === channelId && (opts.threadId === null || opts.threadId === undefined || m.threadId === opts.threadId))
      .sort((a, b) => b.createdAt - a.createdAt);
    const limit = opts.limit ?? 50;
    const start = opts.cursor !== null && opts.cursor !== undefined ? Number(opts.cursor) || 0 : 0;
    const page = all.slice(start, start + limit);
    const hasMore = start + limit < all.length;
    return { messages: page, cursor: hasMore ? String(start + limit) : null, hasMore };
  }

  /** Presence for the fake user table. */
  async presence(userIds: readonly string[]): Promise<UserPresence[]> {
    return userIds.map((id) => this.presenceMap.get(id) ?? { platformUserId: id, status: 'online' as const });
  }

  /** Update delivery status of an outbound message. */
  updateDeliveryStatus(channelId: string, messageId: string, status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed', at?: number): void {
    const existing = this.messages.get(messageId);
    if (!existing) return;
    this.messages.set(messageId, { ...existing, delivery: { status, at: at ?? Date.now(), error: null } });
  }

  /** TEST HELPER: simulate an inbound platform message (fans out to
   * `receive()` subscribers AND the registry event sink). */
  deliverInbound(message: Partial<Msg> & { id: string; channelId: string }): Msg {
    const full = NormalizedMessageSchema.parse({
      platform: 'mock',
      channelType: 'channel',
      author: { platformUserId: 'U1', username: 'alice', displayName: 'Alice', isBot: false, isSelf: false },
      text: '',
      blocks: [],
      attachments: [],
      mentions: [],
      reactions: [],
      createdAt: Date.now(),
      ...message,
    });
    this.messages.set(full.id, full);
    const event: ConnectorEvent = { type: 'message.received', message: full, receivedAt: full.createdAt };
    this.ctx.emit(event);
    for (const handler of [...this.handlers.values()]) {
      const done = handler(event);
      if (done instanceof Promise) void done.catch(() => undefined);
    }
    return full;
  }

  /** TEST HELPER: how many subscribers are attached. */
  subscriberCount(): number {
    return this.handlers.size;
  }
}

/**
 * MockDataConnector — an in-memory tasks/tickets store implementing
 * DataConnector. Watchers fire on create/update/delete.
 */
export class MockDataConnector implements DataConnector {
  readonly id: string;
  readonly mode: 'personal' | 'enterprise';
  readonly capabilities = { ...mockCapabilities(), dataRecords: true };
  readonly metadata = {
    platformId: 'mockdata',
    displayName: 'Mock Data',
    description: 'In-memory data connector for offline tests',
    mode: 'personal' as const,
    version: '1.0.0',
    authKinds: ['service-account'] as const,
    features: ['records'],
  };

  private readonly records = new Map<string, NormalizedRecord>();
  private readonly watchers = new Map<string, (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>>();
  private watcherSeq = 0;
  private readonly ctx: ConnectorContext;
  private readonly sm: ConnectionStateMachine;

  constructor(ctx: ConnectorContext, mode: 'personal' | 'enterprise' = 'personal') {
    this.id = ctx.instanceId;
    this.mode = mode;
    this.ctx = ctx;
    this.sm = new ConnectionStateMachine({ platform: 'mockdata', onTransition: (e) => this.ctx.emit(e) });
  }

  async connect(): Promise<void> {
    if (this.sm.current === 'disconnected') {
      this.sm.beginConnect();
      this.sm.markConnected();
    }
  }

  async disconnect(reason?: string): Promise<void> {
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason ?? 'user-request');
  }

  async health(): Promise<{ status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown'; detail?: string; checkedAt: number }> {
    return { status: this.sm.current === 'connected' ? 'healthy' : 'unhealthy', detail: this.sm.current, checkedAt: Date.now() };
  }

  async listRecords(query: RecordQuery): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    let all = [...this.records.values()];
    if (query.kinds.length > 0) all = all.filter((r) => query.kinds.includes(r.kind));
    if (query.updatedSince !== null) all = all.filter((r) => r.updatedAt >= query.updatedSince!);
    if (query.search !== null) all = all.filter((r) => r.title.includes(query.search!));
    all.sort((a, b) => b.updatedAt - a.updatedAt);
    const start = query.cursor !== null && query.cursor !== undefined ? Number(query.cursor) || 0 : 0;
    const page = all.slice(start, start + query.limit);
    const hasMore = start + query.limit < all.length;
    return { records: page, cursor: hasMore ? String(start + query.limit) : null, hasMore };
  }

  async getRecord(kind: RecordKind, id: string): Promise<NormalizedRecord | null> {
    this.sm.requireState('connected', 'degraded');
    const rec = this.records.get(id);
    return rec && rec.kind === kind ? rec : null;
  }

  async createRecord(input: CreateRecordInput): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    const now = Date.now();
    const record = NormalizedRecordSchema.parse({
      id: `rec-${Math.random().toString(36).slice(2, 10)}`,
      platform: 'mockdata',
      kind: input.kind,
      title: input.title,
      description: input.description,
      status: input.status,
      priority: input.priority,
      assignees: input.assignees,
      reporter: null,
      labels: input.labels,
      parentId: input.parentId,
      url: null,
      attachments: [],
      timing: input.timing,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      version: 1,
      fields: input.fields,
    });
    this.records.set(record.id, record);
    await this.fire(record, 'created', now);
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    const existing = this.records.get(id);
    if (!existing || existing.kind !== kind) {
      throw new ConnectorStateError(`unknown record '${id}' of kind '${kind}'`, 'mockdata', 'connected', 'connected');
    }
    const now = Date.now();
    const updated = NormalizedRecordSchema.parse({
      ...existing,
      title: patch.title !== undefined ? patch.title : existing.title,
      description: patch.description !== undefined ? patch.description : existing.description,
      status: patch.status !== undefined ? patch.status : existing.status,
      priority: patch.priority !== undefined ? patch.priority : existing.priority,
      assignees: patch.assignees !== undefined ? patch.assignees : existing.assignees,
      labels: patch.labels !== undefined ? patch.labels : existing.labels,
      timing: patch.timing !== undefined ? patch.timing : existing.timing,
      fields: patch.fieldPatch !== undefined ? { ...existing.fields, ...patch.fieldPatch } : existing.fields,
      updatedAt: now,
      version: existing.version + 1,
    });
    this.records.set(updated.id, updated);
    await this.fire(updated, 'updated', now);
    return updated;
  }

  async deleteRecord(kind: RecordKind, id: string): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    const existing = this.records.get(id);
    if (!existing || existing.kind !== kind) return;
    const now = Date.now();
    const tombstoned = { ...existing, deletedAt: now };
    this.records.set(id, tombstoned);
    await this.fire(tombstoned, 'deleted', now);
  }

  watchRecords(
    handler: (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>,
    opts?: { kinds?: readonly RecordKind[] },
  ): EventSubscription {
    void opts;
    const id = `watch-${++this.watcherSeq}`;
    this.watchers.set(id, handler);
    return { id, unsubscribe: () => { this.watchers.delete(id); } };
  }

  private async fire(record: NormalizedRecord, change: RecordChange, at: number): Promise<void> {
    for (const handler of [...this.watchers.values()]) {
      await handler({ record, change, at });
    }
    this.ctx.emit({ type: 'record.changed', record, change, at });
  }

  /** Preview of a record (audit-friendly one-liner). */
  recordPreview(id: string): string {
    const rec = this.records.get(id);
    if (!rec) return '(missing)';
    return `[${rec.kind}] ${rec.title || rec.id}${rec.status !== null ? ` — ${rec.status}` : ''} v${rec.version}`;
  }
}
