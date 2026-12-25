/**
 * Microsoft Graph connector (enterprise flagship): the Entra app registration
 * surface implementing ChannelConnector (Teams messaging: send/receive via
 * change-notification webhooks with validation handshake, channel/team/chat
 * enumeration, threads, soft-delete, history) AND DataConnector (calendar
 * events CRUD + watch). Every call threads the tenant context (residency
 * routing + policy gates + audit stamps); Teams/Mail/Calendar/Files
 * sub-surfaces are exposed as typed operations for the agent tool layer.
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
  MessageTarget,
} from '../../core/ports.js';
import type {
  ChannelInfo,
  NormalizedMessage,
  SendResult,
  SendMessageInput,
} from '../../core/schemas/message.js';
import type {
  ConnectorEvent,
} from '../../core/schemas/events.js';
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
import { clientStateFor, verifyClientState, type EndpointRegistry, type TenantContext } from '../tenant.js';
import { parseTenantContext } from '../tenant.js';
import { MsGraphConfigSchema, GraphEventSchema, GraphNotificationBatchSchema, parseGraphPayload, type MsGraphConfig } from './schemas.js';
import type { GraphNotificationItem } from './schemas.js';
import { MsGraphAuthProvider, type GraphTokenClient } from './auth.js';
import { GraphApiClient } from './graph-client.js';
import { TeamsOps } from './teams.js';
import { MailOps } from './mail.js';
import { CalendarOps } from './calendar.js';
import { FilesOps } from './files.js';
import {
  chatKey,
  decodeChannelId,
  graphChannelToInfo,
  normalizedToSendPayload,
} from './mapper.js';

/** Capabilities of the Graph enterprise connector. */
export function msgraphCapabilities(maxMessageLength: number): ConnectorCapabilities {
  return {
    sendMessages: true,
    receiveMessages: true,
    typing: false, // setTyping is a documented no-op (Teams has no app typing API)
    threads: true,
    reactions: false,
    presence: false,
    channelEnumeration: true,
    editMessages: false, // Teams apps cannot update other users' messages
    deleteMessages: true,
    mentionLookup: false,
    dataRecords: true,
    fileUpload: true,
    history: true,
    maxMessageLength,
    maxAttachments: 10,
    maxFileSizeBytes: 250 * 1024 * 1024,
  };
}

/** Metadata descriptor. */
export function msgraphMetadata(): ConnectorMetadata {
  return {
    platformId: 'msgraph',
    displayName: 'Microsoft Graph (enterprise)',
    description: 'Teams + Outlook Mail + Calendar + OneDrive via Microsoft Graph (app-only + OBO delegated)',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['obo', 'service-account'],
    features: ['teams', 'mail', 'calendar', 'drive', 'delta-sync', 'batch', 'webhooks', 'consistency-level'],
    docsUrl: 'https://learn.microsoft.com/graph/api/overview',
  };
}

/** Injection record (tests provide scripted fakes). */
export interface MsGraphInjection {
  http?: EnterpriseHttpClient;
  tokenClient?: GraphTokenClient;
  clock?: { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };
}

const MSGRAPH_ENDPOINTS: EndpointRegistry = {
  default: 'https://graph.microsoft.com/v1.0',
  regions: { eu: 'https://graph.microsoft.eu/v1.0' },
};

/**
 * MsGraphConnector — ChannelConnector + DataConnector over the Graph API.
 * Lifecycle: connect() acquires the app token + subscribes to the configured
 * Teams channels (teams.subscribe in config); disconnect() tears down
 * subscriptions. Outbound sends are policy-gated per tenant; inbound webhook
 * bodies enter via handleWebhook() (message + calendar event routing).
 */
export class MsGraphConnector implements ChannelConnector, DataConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities: ConnectorCapabilities;
  readonly metadata = msgraphMetadata();

  readonly config: MsGraphConfig;
  readonly tenant: TenantContext;
  readonly auth: MsGraphAuthProvider;
  readonly graph: GraphApiClient;
  readonly teams: TeamsOps;
  readonly mail: MailOps;
  readonly calendar: CalendarOps;
  readonly files: FilesOps;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly rateModel: RateLimitModel;
  private readonly clock: NonNullable<MsGraphInjection['clock']>;
  /** team:channel pairs subscribed on connect (from config). */
  private readonly subscribeOnConnect: Array<{ teamId: string; channelId: string }>;
  /** Outbound messages by id (delivery status updates). */
  private readonly outboundById: Map<string, NormalizedMessage>;

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = MsGraphConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid msgraph connector config', 'msgraph', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = msgraphCapabilities(this.config.maxMessageLength);
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `entra:${this.config.entraTenantId}`, workspaceId: this.config.entraTenantId, dataResidency: 'global', policyProfile: 'standard', displayName: 'Entra tenant' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? defaultClock();
    const apiBaseOverride = typeof ctx.config['apiBaseOverride'] === 'string' ? (ctx.config['apiBaseOverride'] as string) : undefined;
    const endpoints: EndpointRegistry =
      apiBaseOverride !== undefined
        ? { default: apiBaseOverride, regions: MSGRAPH_ENDPOINTS.regions }
        : { default: this.config.apiBase, regions: MSGRAPH_ENDPOINTS.regions };
    this.rateModel = new RateLimitModel('msgraph', this.clock.now);
    this.auth =
      ctx.auth instanceof MsGraphAuthProvider
        ? ctx.auth
        : new MsGraphAuthProvider({
            entraTenantId: this.config.entraTenantId,
            clientId: this.config.clientId,
            clientSecret: this.config.clientSecret,
            authBase: this.config.authBase,
            graphScope: this.config.graphScope,
            delegatedScopes: this.config.delegatedScopes,
            client: injection.tokenClient ?? fetchGraphTokenClient(),
            clock: this.clock.now,
          });
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'msgraph',
        endpoints,
        auth: this.auth,
        rateModel: this.rateModel,
      });
    this.bridge = buildEnterpriseSafetyBridge({
      platform: 'msgraph',
      config: ctx.config,
      tenant: this.tenant,
      endpoints,
      now: this.clock.now,
    });
    this.graph = new GraphApiClient({ http, tenant: this.tenant, rateModel: this.rateModel, batchSize: this.config.batchSize, clock: this.clock });
    this.teams = new TeamsOps({
      graph: this.graph,
      bridge: this.bridge,
      tenant: this.tenant,
      webhookSecret: this.config.webhookSecret,
      notificationUrl: this.config.notificationUrl,
      subscriptionTtlMinutes: this.config.subscriptionTtlMinutes,
      selfUserId: null,
    });
    this.mail = new MailOps(this.graph);
    this.calendar = new CalendarOps(this.graph);
    this.files = new FilesOps(this.graph);
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'msgraph', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock.now() });
    this.subscribeOnConnect = parseSubscribeOnConnect(ctx.config['teamsSubscribe']);
    this.calendarUserOverride = typeof ctx.config['calendarUser'] === 'string' && (ctx.config['calendarUser'] as string).length > 0 ? (ctx.config['calendarUser'] as string) : null;
    this.outboundById = new Map();
  }

  /* ---------------- lifecycle ---------------- */

  /** Connect: app token acquire + Teams channel subscriptions. */
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.msgraph.connect', params: { entraTenantId: this.config.entraTenantId } }, { traceId: this.id });
    try {
      await this.auth.acquire(signal);
      for (const target of this.subscribeOnConnect) {
        await this.teams.subscribeChannelMessages(target.teamId, target.channelId, signal);
      }
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'msgraph');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  /** Disconnect: drop subscriptions + state (idempotent). */
  async disconnect(reason = 'user-request'): Promise<void> {
    await this.teams.unsubscribeAll();
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  /** Health snapshot (never throws). */
  async health(signal?: AbortSignal): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      return { status: 'healthy', detail: `${this.teams.activeSubscriptions.length} subscriptions`, checkedAt: this.clock.now(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') {
      return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock.now() };
    }
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock.now() };
  }

  /* ---------------- ChannelConnector: outbound ---------------- */

  /** Send a Teams message (channel or chat target in channelId). */
  async sendMessage(input: SendMessageInput, signal?: AbortSignal): Promise<SendResult> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, {
      name: 'connector.msgraph.sendMessage',
      params: { channelId: input.channelId, text: input.text.slice(0, 500), mentions: input.mentions.length },
      hosts: ['graph.microsoft.com'],
    }, { traceId: this.id });
    const target = decodeChannelId(input.channelId);
    if (target === null) {
      throw new ConnectorValidationError(`unparseable msgraph channelId '${input.channelId}'`, 'msgraph', [{ path: 'channelId', message: 'expected team:/chat: prefix' }]);
    }
    const plan = planChunks(input.text, 'msgraph', { maxChars: this.capabilities.maxMessageLength });
    let last: NormalizedMessage | null = null;
    let count = 0;
    for (const chunk of plan.chunks) {
      count++;
      const payload = normalizedToSendPayload({ ...input, text: chunk.text }, target.kind === 'chat' ? 'chat' : 'channel');
      last =
        target.kind === 'chat'
          ? await this.teams.sendChatMessage(target.chatId, payload, signal)
          : await this.teams.sendChannelMessage(target.teamId, target.channelId, payload, signal);
    }
    const result: SendResult = { messageId: last!.id, message: last!, chunked: plan.chunked, chunkCount: count };
    this.outboundById.set(last!.id, last!);
    this.fanout.emit({ type: 'message.sent', message: last!, sentAt: last!.createdAt });
    return result;
  }

  /** Teams apps cannot edit arbitrary messages — documented unsupported. */
  async editMessage(): Promise<NormalizedMessage> {
    throw new ConnectorStateError('msgraph connector cannot edit messages (capability editMessages=false)', 'msgraph', this.sm.current, 'connected');
  }

  /** Soft-delete a message we can address. */
  async deleteMessage(target: MessageTarget & { messageId: string }, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.msgraph.deleteMessage', params: { messageId: target.messageId } }, { traceId: this.id });
    const decoded = decodeChannelId(target.channelId);
    const base =
      decoded?.kind === 'chat'
        ? `/chats/${encodeURIComponent(decoded.chatId)}/messages/${encodeURIComponent(target.messageId)}`
        : `/teams/${encodeURIComponent(decoded?.kind === 'channel' ? decoded.teamId : '')}/channels/${encodeURIComponent(decoded?.kind === 'channel' ? decoded.channelId : '')}/messages/${encodeURIComponent(target.messageId)}`;
    await this.graph.delete(base, { signal, bucket: 'msgraph:deleteMessage' });
    this.fanout.emit({ type: 'message.deleted', messageId: target.messageId, platform: 'msgraph', channelId: target.channelId, threadId: target.threadId ?? null, deletedAt: this.clock.now() });
  }

  /** Typing — POLICY: no-op (no Teams app typing API; capability false). */
  async setTyping(): Promise<void> {
    return;
  }

  async addReaction(): Promise<void> {
    throw new ConnectorStateError('msgraph connector does not support reactions', 'msgraph', this.sm.current, 'connected');
  }

  async removeReaction(): Promise<void> {
    throw new ConnectorStateError('msgraph connector does not support reactions', 'msgraph', this.sm.current, 'connected');
  }

  /* ---------------- ChannelConnector: enumeration + inbound ---------------- */

  /** List channels of every team + 1:1 chats as ChannelInfo entries. */
  async listChannels(signal?: AbortSignal): Promise<ChannelInfo[]> {
    this.sm.requireState('connected', 'degraded');
    const teams = await this.teams.listTeams(signal);
    const out: ChannelInfo[] = [];
    for (const team of teams) {
      const channels = await this.teams.listChannels(team.id, signal);
      for (const channel of channels) {
        const info = graphChannelToInfo(team.id, channel);
        out.push(info);
      }
    }
    const chats = await this.teams.listChats(signal);
    for (const chat of chats) {
      out.push({
        id: chatKey(chat.id),
        name: chat.topic ?? chat.chatType,
        type: chat.chatType === 'oneOnOne' ? 'dm' : 'group-dm',
        parentId: null,
        topic: null,
        memberCount: null,
        isPrivate: false,
        lastActiveAt: null,
      });
    }
    return out;
  }

  async resolveMention(): Promise<null> {
    return null; // mentionLookup=false (Teams identity via identitySet only)
  }

  /** Subscribe to connector events. */
  receive(handler: (event: ConnectorEvent) => void | Promise<void>): EventSubscription {
    return this.fanout.subscribe(handler);
  }

  /** Channel history (fetchChannelHistory behind the cursor-free surface). */
  async fetchHistory(channelId: string, opts: { cursor?: string | null; limit?: number; threadId?: string | null } = {}, signal?: AbortSignal): Promise<MessageHistoryPage> {
    this.sm.requireState('connected', 'degraded');
    const decoded = decodeChannelId(channelId);
    if (decoded === null || decoded.kind !== 'channel') {
      throw new ConnectorValidationError('history is channel-only in the msgraph connector', 'msgraph', [{ path: 'channelId', message: 'expected team:…:channel:…' }]);
    }
    const messages = await this.teams.fetchChannelHistory(decoded.teamId, decoded.channelId, { top: opts.limit ?? 50 }, signal);
    return { messages, cursor: null, hasMore: false };
  }

  async presence(): Promise<never[]> {
    throw new ConnectorStateError('msgraph connector does not support presence', 'msgraph', this.sm.current, 'connected');
  }

  updateDeliveryStatus(channelId: string, messageId: string, status: NormalizedMessage['delivery']['status'], at?: number): void {
    const existing = this.outboundById.get(messageId);
    if (existing === undefined) return;
    const updated: NormalizedMessage = { ...existing, delivery: { status, at: at ?? this.clock.now(), error: null } };
    this.outboundById.set(messageId, updated);
  }

  /* ---------------- webhook receive (validation handshake + routing) ------------- */

  /** Answer the Graph subscription validation POST (handshake). */
  handleValidationRequest(query: Readonly<Record<string, string>>): { status: number; body: string; ok: boolean } {
    return this.graph.handleValidationRequest(query);
  }

  /**
   * Route an inbound webhook body: verify clientState per notification,
   * fetch-back messages (→ message.received via the bridge) and calendar
   * events (→ record.changed). Fail-closed on clientState mismatch.
   */
  async handleWebhook(body: unknown): Promise<{ messages: NormalizedMessage[]; records: NormalizedRecord[] }> {
    const batch = parseGraphPayload(GraphNotificationBatchSchema, body, 'notification batch');
    const expected = clientStateFor(this.tenant, this.config.webhookSecret);
    for (const notification of batch.value as GraphNotificationItem[]) {
      if (!verifyClientState(expected, notification.clientState)) {
        throw new ConnectorValidationError('msgraph notification clientState mismatch', 'msgraph', [{ path: 'clientState', message: 'mismatch' }]);
      }
    }
    const messages: NormalizedMessage[] = [];
    const records: NormalizedRecord[] = [];
    for (const notification of batch.value as GraphNotificationItem[]) {
      const isEvent = /\/events$/.test(notification.resource);
      if (isEvent) {
        const record = await this.fetchEventFromNotification(notification);
        if (record !== null) {
          const change: RecordChange = notification.changeType === 'created' ? 'created' : notification.changeType === 'deleted' ? 'deleted' : 'updated';
          this.fanout.emit({ type: 'record.changed', record, change, at: this.clock.now() });
          records.push(record);
        }
        continue;
      }
      const routed = await this.teams.processWebhookBody({ value: [notification] });
      for (const message of routed) {
        this.fanout.emit({ type: 'message.received', message, receivedAt: this.clock.now() });
        messages.push(message);
      }
    }
    return { messages, records };
  }

  /** Fetch the event behind an /events notification. */
  private async fetchEventFromNotification(notification: GraphNotificationItem): Promise<NormalizedRecord | null> {
    if (notification.resourceData.id === null) return null;
    // /users/{id}/events or /me/events or .../calendars/{id}/events
    const match = /^\/(?:me|users\/[^/]+?)(?:\/calendars\/[^/]+?)?\/events$/.exec(notification.resource);
    if (match === null) return null;
    const raw = await this.graph.get<unknown>(`${notification.resource}/${encodeURIComponent(notification.resourceData.id ?? '')}`);
    const event = parseGraphPayload(GraphEventSchema, raw, 'calendar event');
    return CalendarOps.toRecord(event, this.clock.now());
  }

  /* ---------------- DataConnector (calendar events) ---------------- */

  /** List calendar events (window = [updatedSince .. now+90d]). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    const events = await this.calendar.list(
      { user: this.calendarUser() },
      { top: query.limit, signal },
    );
    const records = events.map((e) => CalendarOps.toRecord(e, this.clock.now()));
    return { records, cursor: null, hasMore: false };
  }

  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    if (kind !== 'event') return null;
    const event = await this.calendar.get({ user: this.calendarUser() }, id, undefined, signal);
    return CalendarOps.toRecord(event, this.clock.now());
  }

  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    if (input.kind !== 'event') {
      throw new ConnectorValidationError('msgraph DataConnector creates event records only', 'msgraph', [{ path: 'kind', message: `unsupported ${input.kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.msgraph.create', params: { kind: input.kind, title: input.title } }, { traceId: this.id });
    const event = await this.calendar.create(
      { user: this.calendarUser() },
      {
        title: input.title,
        description: input.description,
        timing: input.timing ?? { startAt: this.clock.now(), endAt: this.clock.now() + 3_600_000, timeZone: 'UTC' },
        attendees: input.assignees,
        location: typeof input.fields['location'] === 'string' ? (input.fields['location'] as string) : null,
      },
      signal,
    );
    const record = CalendarOps.toRecord(event, this.clock.now());
    this.fanout.emit({ type: 'record.changed', record, change: 'created', at: this.clock.now() });
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    if (kind !== 'event') {
      throw new ConnectorValidationError('msgraph DataConnector updates event records only', 'msgraph', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.msgraph.update', params: { kind, id } }, { traceId: this.id });
    const event = await this.calendar.update({ user: this.calendarUser() }, id, patch, undefined, signal);
    const record = CalendarOps.toRecord(event, this.clock.now());
    this.fanout.emit({ type: 'record.changed', record, change: 'updated', at: this.clock.now() });
    return record;
  }

  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    if (kind !== 'event') {
      throw new ConnectorValidationError('msgraph DataConnector deletes event records only', 'msgraph', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.msgraph.delete', params: { kind, id } }, { traceId: this.id });
    await this.calendar.remove({ user: this.calendarUser() }, id, undefined, signal);
  }

  /** Watch calendar events via change notifications (sync subscription of
   * local fanout; call subscribeCalendarNotifications() to create the
   * platform-side webhook subscription explicitly). */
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

  /** Create the platform-side calendar change-notification subscription. */
  async subscribeCalendarNotifications(): Promise<void> {
    if (this.config.notificationUrl === null) {
      throw new ConnectorValidationError('msgraph record watch requires notificationUrl in config', 'msgraph', [{ path: 'notificationUrl', message: 'missing' }]);
    }
    await this.graph.createSubscription({
      resource: `/users/${this.calendarUser() === 'me' ? 'me' : encodeURIComponent(this.calendarUser())}/events`,
      notificationUrl: this.config.notificationUrl,
      clientState: clientStateFor(this.tenant, this.config.webhookSecret),
      ttlMinutes: this.config.subscriptionTtlMinutes,
    });
  }

  /** The calendar user for DataConnector ops (config override or 'me'). */
  private readonly calendarUserOverride: string | null;

  private calendarUser(): string {
    return this.calendarUserOverride ?? 'me';
  }

  /** Transport kind for diagnostics. */
  static readonly transportKind = 'webhook' as const;

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function defaultClock(): NonNullable<MsGraphInjection['clock']> {
  return {
    now: () => Date.now(),
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
      }),
  };
}

/** Extract the injection record from config (typed shape checks only). */
export function extractInjection(config: Record<string, unknown>): MsGraphInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: MsGraphInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  const tokenClient = rec['tokenClient'];
  if (tokenClient !== null && tokenClient !== undefined && typeof tokenClient === 'object' && typeof (tokenClient as Record<string, unknown>)['postToken'] === 'function') {
    out.tokenClient = tokenClient as GraphTokenClient;
  }
  const clock = rec['clock'];
  if (clock !== null && clock !== undefined && typeof clock === 'object' && typeof (clock as Record<string, unknown>)['now'] === 'function' && typeof (clock as Record<string, unknown>)['sleep'] === 'function') {
    out.clock = clock as NonNullable<MsGraphInjection['clock']>;
  }
  return out;
}

/** Parse teamsSubscribe config: [{ teamId, channelId }]. */
function parseSubscribeOnConnect(raw: unknown): Array<{ teamId: string; channelId: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ teamId: string; channelId: string }> = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    if (typeof rec['teamId'] === 'string' && typeof rec['channelId'] === 'string') {
      out.push({ teamId: rec['teamId'], channelId: rec['channelId'] });
    }
  }
  return out;
}

/** Fetch-backed Graph token client (production; tests inject the fake). */
export function fetchGraphTokenClient(fetchFn: typeof fetch = fetch): GraphTokenClient {
  return {
    async postToken(url, body, signal) {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body).toString(),
        signal,
      });
      const json = (await res.json().catch(() => null)) as { error?: string; error_description?: string } | null;
      if (!res.ok) {
        throw new (await import('../../core/errors/index.js')).ConnectorAuthFailedError(
          `graph token endpoint returned ${res.status}${json?.error ? `: ${json.error}` : ''}`,
          'msgraph',
          json?.error,
        );
      }
      return json;
    },
  };
}

/** Connector factory registered in enterprise/index.ts. */
export const msgraphConnectorFactory = (ctx: ConnectorContext): MsGraphConnector => new MsGraphConnector(ctx);
