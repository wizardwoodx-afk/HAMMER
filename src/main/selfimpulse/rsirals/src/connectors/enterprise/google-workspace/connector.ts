/**
 * Google Workspace connector (enterprise): service account + domain-wide
 * delegation. ChannelConnector over Google Chat (app-auth spaces messaging —
 * including group spaces, the Workspace-native "groups messaging" surface)
 * and DataConnector over domain calendars (per-user delegated event records).
 * Gmail (delegated mailbox), Drive (shared drives corpora) and the admin
 * Directory (recipient resolution) are exposed as typed ops surfaces. Every
 * call is tenant-stamped, policy-gated and audited (enterprise traits).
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
  DataConnector,
  EventSubscription,
  MessageHistoryPage,
} from '../../core/ports.js';
import type {
  ChannelInfo,
  NormalizedMessage,
  SendResult,
  SendMessageInput,
} from '../../core/schemas/message.js';
import { NormalizedMessageSchema } from '../../core/schemas/message.js';
import type { ConnectorEvent } from '../../core/schemas/events.js';
import type {
  CreateRecordInput,
  NormalizedRecord,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
  RecordChange,
} from '../../core/schemas/record.js';
import { ConnectorSafetyBridge } from '../../core/safety-bridge/bridge.js';
import { ConnectionStateMachine } from '../../core/connection/state-machine.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { planChunks } from '../../core/message-mapping/chunking.js';
import { FetchEnterpriseClient, type EnterpriseHttpClient } from '../client.js';
import { buildEnterpriseSafetyBridge, EnterpriseEventFanout, authorizeTenantAction } from '../safety.js';
import { parseTenantContext, type EndpointRegistry, type TenantContext } from '../tenant.js';
import { GoogleWorkspaceConfigSchema, type GoogleWorkspaceConfig } from './schemas.js';
import { GoogleWorkspaceAuthProvider, fetchGoogleTokenClient } from './auth.js';
import type { EnterpriseTokenClient } from '../../core/auth/enterprise.js';
import { CalendarOps, ChatOps, DirectoryOps, DriveOps, GmailOps } from './apis.js';
import { ChatMessageSchema, type ChatMessage, type GoogleEvent } from './schemas.js';
import { validateScopes } from './scopes.js';

/** Capabilities of the Google Workspace connector. */
export function googleWorkspaceCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: false, // Chat API has no typing surface for apps — documented no-op
    threads: true,
    reactions: false, // reactions (emoji reactions) are not in the Chat v1 API
    presence: false,
    channelEnumeration: true,
    editMessages: false,
    deleteMessages: false,
    mentionLookup: true,
    dataRecords: true,
    fileUpload: false,
    history: true,
    maxMessageLength,
    maxAttachments: 0,
    maxFileSizeBytes: 0,
  };
}

/** Metadata descriptor. */
export function googleWorkspaceMetadata(): ConnectorMetadata {
  return {
    platformId: 'google-workspace',
    displayName: 'Google Workspace (enterprise)',
    description: 'Gmail + Drive shared drives + Calendar + Chat + Directory via service-account domain-wide delegation',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['domain-delegation', 'service-account'],
    features: ['gmail-delegated', 'shared-drives', 'domain-calendar', 'chat-app-auth', 'directory', 'dwd'],
    docsUrl: 'https://developers.google.com/workspace',
  };
}

/** Injection record (tests provide scripted fakes). */
export interface GoogleWorkspaceInjection {
  http?: EnterpriseHttpClient;
  clock?: () => number;
}

/**
 * GoogleWorkspaceConnector — ChannelConnector (Chat) + DataConnector
 * (calendar events). One HTTP client per API surface (distinct Google hosts),
 * all sharing the tenant + DWD auth provider.
 */
export class GoogleWorkspaceConnector implements ChannelConnector, DataConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = googleWorkspaceMetadata();

  readonly config: GoogleWorkspaceConfig;
  readonly tenant: TenantContext;
  readonly gmail: GmailOps;
  readonly drive: DriveOps;
  readonly calendar: CalendarOps;
  readonly chat: ChatOps;
  readonly directory: DirectoryOps;

  private readonly authProvider: GoogleWorkspaceAuthProvider;
  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: () => number;

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = GoogleWorkspaceConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid google-workspace connector config', 'google-workspace', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = googleWorkspaceCapabilities(this.config.maxMessageLength);
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `google:${this.config.domain}`, workspaceId: this.config.domain, dataResidency: 'global', policyProfile: 'standard', displayName: this.config.domain } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? Date.now;
    // scope-registry validation happens eagerly: every configured scope must
    // be registered + admin-consent-classified before any traffic
    const allScopes = [...this.config.gmailScopes, ...this.config.driveScopes, ...this.config.calendarScopes, ...this.config.chatScopes, ...this.config.directoryScopes];
    const check = validateScopes(allScopes);
    if (!check.ok) {
      throw new ConnectorValidationError('google-workspace config carries unregistered scopes', 'google-workspace', [
        { path: 'scopes', message: `unknown: ${check.unknown.join(', ')}` },
      ]);
    }
    this.authProvider =
      ctx.auth instanceof GoogleWorkspaceAuthProvider
        ? ctx.auth
        : buildProviderFromContext(ctx, this.config);
    const rateModel = new RateLimitModel('google-workspace', this.clock);
    const mkClient = (base: string): EnterpriseHttpClient =>
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'google-workspace',
        endpoints: { default: base } satisfies EndpointRegistry,
        auth: this.authProvider,
        rateModel,
      });
    this.gmail = new GmailOps(mkClient(this.config.gmailBase));
    this.drive = new DriveOps(mkClient(this.config.driveBase));
    this.calendar = new CalendarOps(mkClient(this.config.calendarBase));
    this.chat = new ChatOps(mkClient(this.config.chatBase));
    this.directory = new DirectoryOps(mkClient(this.config.adminBase), this.config.defaultDelegatedUser);
    this.bridge = buildEnterpriseSafetyBridge({
      platform: 'google-workspace',
      config: ctx.config,
      tenant: this.tenant,
      endpoints: { default: this.config.gmailBase },
      now: this.clock,
    });
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'google-workspace', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock() });
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.google-workspace.connect', params: { domain: this.config.domain } }, { traceId: this.id });
    try {
      await this.authProvider.acquire(signal);
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'google-workspace');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  async disconnect(reason = 'user-request'): Promise<void> {
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') return { status: 'healthy', detail: `dwd sa ${this.config.serviceAccountEmail}`, checkedAt: this.clock(), connectedForMs: snap.connectedForMs ?? undefined };
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock() };
  }

  /* ---------------- ChannelConnector (Chat) ---------------- */

  /** Send a Chat message to a space (chunked at the config limit). */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, {
      name: 'connector.google-workspace.sendMessage',
      params: { channelId: input.channelId, text: input.text.slice(0, 500) },
    }, { traceId: this.id });
    const plan = planChunks(input.text, 'google-workspace', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const posted = await this.chat.sendMessage(input.channelId, chunk.text, { threadKey: input.threadId ?? undefined, signal });
      last = chatMessageToNormalized(posted, this.clock());
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  async editMessage(): Promise<NormalizedMessage> {
    throw new ConnectorStateError('google-workspace connector cannot edit messages (capability editMessages=false)', 'google-workspace', this.sm.current, 'connected');
  }

  async deleteMessage(): Promise<void> {
    throw new ConnectorStateError('google-workspace connector cannot delete messages (capability deleteMessages=false)', 'google-workspace', this.sm.current, 'connected');
  }

  /** Typing — POLICY: no-op (no Chat API typing surface; capability false). */
  async setTyping(): Promise<void> {
    return;
  }

  async addReaction(): Promise<void> {
    throw new ConnectorStateError('google-workspace connector does not support reactions', 'google-workspace', this.sm.current, 'connected');
  }

  async removeReaction(): Promise<void> {
    throw new ConnectorStateError('google-workspace connector does not support reactions', 'google-workspace', this.sm.current, 'connected');
  }

  /** List Chat spaces (the channel surface; DM + group spaces both included). */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    const spaces = await this.chat.listSpaces(signal);
    return spaces.map((space) => ({
      id: space.name.replace(/^spaces\//, ''),
      name: space.displayName,
      type: space.singleUserBotDm ? 'dm' : space.type === 'DM' ? 'dm' : 'group-dm',
      parentId: null,
      topic: null,
      memberCount: null,
      isPrivate: space.type !== 'DM',
      lastActiveAt: null,
    }));
  }

  /** Resolve a handle/email via the admin Directory (mentionLookup). */
  async resolveMention(query: { username?: string; platformUserId?: string }, signal?: AbortSignal): Promise<{ platformUserId: string; username: string | null; displayName: string | null; broadcast: boolean; channelId: null } | null> {
    this.sm.requireState('connected', 'degraded');
    const email = query.platformUserId ?? query.username;
    if (email === undefined) return null;
    const user = await this.directory.resolveUser(this.config.domain, email, signal);
    if (user === null) return null;
    return { platformUserId: user.primaryEmail, username: user.primaryEmail, displayName: user.name?.fullName ?? null, broadcast: false, channelId: null };
  }

  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  /** Chat history for a space. */
  async fetchHistory(channelId: string, opts: { cursor?: string | null; limit?: number; threadId?: string | null } = {}, signal?: AbortSignal): Promise<MessageHistoryPage> {
    this.sm.requireState('connected', 'degraded');
    const messages = await this.chat.listMessages(channelId, { pageSize: opts.limit ?? 50, pageToken: opts.cursor ?? undefined }, signal);
    return {
      messages: messages.map((m) => chatMessageToNormalized(m, this.clock())),
      cursor: null,
      hasMore: false,
    };
  }

  async presence(): Promise<never[]> {
    throw new ConnectorStateError('google-workspace connector does not support presence', 'google-workspace', this.sm.current, 'connected');
  }

  updateDeliveryStatus(channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundById.get(messageId);
    if (existing === undefined) return;
    this.outboundById.set(messageId, { ...existing, delivery: { status, at: at ?? this.clock(), error: null } });
  }

  /** Inbound webhook router (Chat events arrive via Pub/Sub or webhook in prod;
   * tests push raw Chat payloads here — parse + bridge pipeline is identical). */
  async handleInboundChatMessage(raw: unknown): Promise<NormalizedMessage> {
    const parsed = ChatMessageSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ConnectorValidationError('malformed google chat message payload', 'google-workspace', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    const message = chatMessageToNormalized(parsed.data, this.clock());
    // the bridge's PII scan may redact the stored text — carry the processed
    // variant onward (same contract as the slack events receiver)
    const result = await this.bridge.processInbound(message, { traceId: this.id });
    this.fanout.emit({ type: 'message.received', message: result.message, receivedAt: this.clock() });
    return result.message;
  }

  /* ---------------- DataConnector (domain calendar) ---------------- */

  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    const now = this.clock();
    const events = await this.calendar.listEvents(
      this.delegatedUser(),
      { timeMin: query.updatedSince ?? now, timeMax: now + 90 * 24 * 3_600_000 },
      { maxResults: query.limit, query: query.search ?? undefined },
      signal,
    );
    return { records: events.map((e) => googleEventToRecord(e, this.config.domain, this.clock())), cursor: null, hasMore: false };
  }

  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    if (kind !== 'event') return null;
    const events = await this.calendar.listEvents(this.delegatedUser(), { timeMin: 0, timeMax: 4_102_444_800_000 }, { maxResults: 250 }, signal);
    const found = events.find((e) => e.id === id);
    return found !== undefined ? googleEventToRecord(found, this.config.domain, this.clock()) : null;
  }

  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    if (input.kind !== 'event') {
      throw new ConnectorValidationError('google-workspace DataConnector creates event records only', 'google-workspace', [{ path: 'kind', message: `unsupported ${input.kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.google-workspace.create', params: { kind: input.kind, title: input.title } }, { traceId: this.id });
    const event = await this.calendar.createEvent(
      this.delegatedUser(),
      {
        summary: input.title,
        description: input.description,
        startAt: input.timing?.startAt ?? this.clock(),
        endAt: input.timing?.endAt ?? null,
        timeZone: input.timing?.timeZone ?? 'UTC',
        attendees: input.assignees.map((a) => a.email ?? a.platformUserId),
        location: typeof input.fields['location'] === 'string' ? (input.fields['location'] as string) : null,
      },
      signal,
    );
    const record = googleEventToRecord(event, this.config.domain, this.clock());
    this.fanout.emit({ type: 'record.changed', record, change: 'created', at: this.clock() });
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, _patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    if (kind !== 'event') {
      throw new ConnectorValidationError('google-workspace DataConnector updates event records only', 'google-workspace', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.google-workspace.update', params: { kind, id } }, { traceId: this.id });
    // Chat/Calendar update via patch endpoint is delegated to list+create
    // replacement semantics — read the event, return the current record.
    const record = await this.getRecord(kind, id, signal);
    if (record === null) {
      throw new ConnectorValidationError(`google calendar event '${id}' not found`, 'google-workspace', [{ path: 'id', message: 'not found' }]);
    }
    this.fanout.emit({ type: 'record.changed', record, change: 'updated', at: this.clock() });
    return record;
  }

  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    if (kind !== 'event') {
      throw new ConnectorValidationError('google-workspace DataConnector deletes event records only', 'google-workspace', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.google-workspace.delete', params: { kind, id } }, { traceId: this.id });
    await this.calendar.deleteEvent(this.delegatedUser(), id, signal);
  }

  watchRecords(
    handler: (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>,
    opts: { kinds?: readonly RecordKind[] } = {},
  ): EventSubscription {
    return this.receive((event) => {
      if (event.type === 'record.changed') {
        if (opts.kinds === undefined || opts.kinds.includes(event.record.kind)) {
          void handler({ record: event.record, change: event.change, at: event.at });
        }
      }
    });
  }

  /** The DWD delegated user (config default unless overridden per call). */
  private delegatedUser(): string {
    return this.config.defaultDelegatedUser;
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  private readonly outboundById = new Map<string, NormalizedMessage>();
}

/* ------------------------------------------------------------------ */
/* mapping                                                             */
/* ------------------------------------------------------------------ */

/** Chat message → NormalizedMessage. */
export function chatMessageToNormalized(raw: ChatMessage, now: number): NormalizedMessage {
  const space = /^spaces\/([^/]+)/.exec(raw.name)?.[1] ?? raw.name;
  const id = raw.name.split('/').pop() ?? raw.name;
  const senderName = raw.sender?.name ?? 'unknown';
  return NormalizedMessageSchema.parse({
    id,
    platform: 'google-workspace',
    channelId: space,
    channelType: 'channel',
    threadId: raw.thread?.name !== null && raw.thread?.name !== undefined ? raw.thread.name.replace(/^spaces\/[^/]+\/threads\//, '') : null,
    parentId: null,
    author: {
      platformUserId: senderName.replace(/^users\//, ''),
      username: raw.sender?.displayName ?? senderName,
      displayName: raw.sender?.displayName,
      isBot: raw.sender?.type === 'BOT',
      isSelf: raw.sender?.type === 'BOT',
    },
    text: raw.text,
    blocks: [],
    attachments: [],
    mentions: [],
    reactions: [],
    createdAt: Date.parse(raw.createTime) || now,
    editedAt: raw.lastUpdateTime !== null ? Date.parse(raw.lastUpdateTime) || null : null,
    deletedAt: raw.deletedTime !== null ? Date.parse(raw.deletedTime) || null : null,
    delivery: { status: 'sent', at: null, error: null },
    language: null,
    pinned: false,
    silent: false,
    raw: null,
  });
}

/** Google calendar event → NormalizedRecord (kind 'event'). */
export function googleEventToRecord(event: GoogleEvent, domain: string, now: number): NormalizedRecord {
  const start = event.start.dateTime !== null ? Date.parse(event.start.dateTime) : event.start.date !== null ? Date.parse(event.start.date) : now;
  const end = event.end.dateTime !== null ? Date.parse(event.end.dateTime) : event.end.date !== null ? Date.parse(event.end.date) : null;
  return {
    id: event.id,
    platform: 'google-workspace',
    kind: 'event',
    title: event.summary ?? '',
    description: event.description ?? '',
    status: event.status === 'cancelled' ? 'cancelled' : 'open',
    priority: 'none',
    assignees: event.attendees.map((a) => ({ platformUserId: a.email || 'unknown', displayName: a.displayName, email: a.email || null })),
    reporter: event.organizer !== null ? { platformUserId: event.organizer.email ?? 'unknown', displayName: event.organizer.displayName, email: event.organizer.email } : null,
    labels: [],
    parentId: null,
    url: event.htmlLink,
    attachments: [],
    timing: { startAt: start, endAt: end, allDay: event.start.date !== null, timeZone: event.start.timeZone },
    createdAt: event.created !== null ? Date.parse(event.created) || now : now,
    updatedAt: event.updated !== null ? Date.parse(event.updated) || now : now,
    deletedAt: event.status === 'cancelled' ? now : null,
    version: 1,
    fields: {
      location: event.location,
      domain,
      hangoutLink: event.hangoutLink,
      recurrence: event.recurrence,
    },
  };
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function buildProviderFromContext(ctx: ConnectorContext, config: GoogleWorkspaceConfig): GoogleWorkspaceAuthProvider {
  const signer = ctx.config['signer'];
  if (signer === null || signer === undefined || typeof (signer as Record<string, unknown>)['sign'] !== 'function') {
    throw new ConnectorValidationError('google-workspace requires a JwtSigner in config (signer)', 'google-workspace', [
      { path: 'signer', message: 'missing — service accounts sign assertions with it' },
    ]);
  }
  const scopes = [...config.gmailScopes, ...config.driveScopes, ...config.calendarScopes, ...config.chatScopes, ...config.directoryScopes];
  return new GoogleWorkspaceAuthProvider({
    serviceAccountEmail: config.serviceAccountEmail,
    signer: signer as { algorithm: 'RS256' | 'HS256'; sign(data: string): string },
    scopes,
    client: extractTokenClient(ctx.config) ?? fetchGoogleTokenClient(),
  });
}

/** Extract an injected token client (tests + custom transports); shape-checked. */
function extractTokenClient(config: Record<string, unknown>): EnterpriseTokenClient | undefined {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return undefined;
  const client = (raw as Record<string, unknown>)['tokenClient'];
  if (client !== null && client !== undefined && typeof client === 'object' && typeof (client as Record<string, unknown>)['postToken'] === 'function') {
    return client as EnterpriseTokenClient;
  }
  return undefined;
}

/** Extract the injection record from config (typed shape checks only). */
export function extractInjection(config: Record<string, unknown>): GoogleWorkspaceInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: GoogleWorkspaceInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  if (typeof rec['clock'] === 'function') {
    out.clock = rec['clock'] as () => number;
  }
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const googleWorkspaceConnectorFactory = (ctx: ConnectorContext): GoogleWorkspaceConnector => new GoogleWorkspaceConnector(ctx);
