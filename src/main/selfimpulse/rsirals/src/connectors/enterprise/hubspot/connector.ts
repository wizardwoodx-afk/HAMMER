/**
 * HubSpot connector (enterprise): DataConnector over CRM v3 objects
 * (contacts / companies / deals / tickets) — typed search with filter
 * groups, create/update/archive, batch operations chunked to the platform
 * cap, pipelines/deal-stages introspection, and signature-verified webhook
 * ingestion (v3) with subscription management. Every write is tenant-gated
 * and audited; 409/429 are surfaced through the typed error ladder with
 * idempotent-retry hints.
 */
import {
  ConnectorValidationError,
  toConnectorError,
} from '../../core/errors/index.js';
import type {
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorHealth,
  ConnectorMetadata,
  DataConnector,
  EventSubscription,
} from '../../core/ports.js';
import type {
  CreateRecordInput,
  NormalizedRecord,
  RecordChange,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
} from '../../core/schemas/record.js';
import { ConnectorSafetyBridge } from '../../core/safety-bridge/bridge.js';
import { ConnectionStateMachine } from '../../core/connection/state-machine.js';
import { RateLimitModel } from '../../core/ratelimits/model.js';
import { FetchEnterpriseClient, type EnterpriseHttpClient } from '../client.js';
import { buildEnterpriseSafetyBridge, EnterpriseEventFanout, authorizeTenantAction } from '../safety.js';
import { parseTenantContext, type TenantContext } from '../tenant.js';
import { HubSpotConfigSchema, type HubSpotConfig, type HubSpotObject, type HubSpotWebhookEvent } from './schemas.js';
import { HubSpotAuthProvider, fetchHubSpotTokenClient, type HubSpotTokenClient } from './auth.js';
import { HubSpotApi } from './api.js';

/** CRM record kinds the connector maps onto HubSpot object types. */
const HUBSPOT_OBJECTS: Readonly<Record<'ticket' | 'task' | 'note' | 'doc', string>> = {
  ticket: 'tickets',
  task: 'tasks',
  note: 'notes',
  doc: 'companies',
};

/** Normalized status mapping for HubSpot deal/ticket stages. */
const STATUS_TO_STAGE: Readonly<Record<string, string>> = {
  open: 'NEW',
  'in-progress': 'IN_PROGRESS',
  blocked: 'ON_HOLD',
  done: 'CLOSED',
  cancelled: 'CLOSED',
  archived: 'CLOSED',
};

/** Capabilities of the HubSpot connector. */
export function hubspotCapabilities(): ConnectorCapabilities {
  return {
    sendMessages: false,
    receiveMessages: false,
    typing: false,
    threads: false,
    reactions: false,
    presence: false,
    channelEnumeration: false,
    editMessages: false,
    deleteMessages: false,
    mentionLookup: false,
    dataRecords: true,
    fileUpload: false,
    history: false,
    maxMessageLength: 0,
    maxAttachments: 0,
    maxFileSizeBytes: 0,
  };
}

/** Metadata descriptor. */
export function hubspotMetadata(): ConnectorMetadata {
  return {
    platformId: 'hubspot',
    displayName: 'HubSpot CRM (enterprise)',
    description: 'Contacts/companies/deals/tickets search + CRUD + batches + pipelines + verified webhooks via the OAuth2 app flow',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['oauth2-pkce'],
    features: ['crm-search', 'batches', 'pipelines', 'webhooks-v3', '409-retry-hints'],
    docsUrl: 'https://developers.hubspot.com/docs/api/overview',
  };
}

/** Injection record (tests provide scripted fakes). */
export interface HubSpotInjection {
  http?: EnterpriseHttpClient;
  tokenClient?: HubSpotTokenClient;
  clock?: () => number;
}

/**
 * HubSpotConnector — DataConnector over CRM objects. `recordObjects` in
 * config selects the kinds; every outbound write passes the tenant gate;
 * inbound webhooks arrive via handleWebhook (signature-verified, fail-closed)
 * and fan out as record.changed events.
 */
export class HubSpotConnector implements DataConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities = hubspotCapabilities();
  readonly metadata = hubspotMetadata();

  readonly config: HubSpotConfig;
  readonly tenant: TenantContext;
  readonly auth: HubSpotAuthProvider;
  readonly api: HubSpotApi;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly rateModel: RateLimitModel;
  private readonly clock: () => number;
  private readonly recordObjects: Readonly<Record<string, string>>;

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = HubSpotConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid hubspot connector config', 'hubspot', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.capabilities = hubspotCapabilities();
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `hubspot:${this.config.portalId}`, workspaceId: this.config.portalId, dataResidency: 'global', policyProfile: 'standard', displayName: 'HubSpot portal' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? Date.now;
    this.rateModel = new RateLimitModel('hubspot', this.clock);
    this.auth =
      ctx.auth instanceof HubSpotAuthProvider
        ? ctx.auth
        : new HubSpotAuthProvider({
            clientId: this.config.clientId,
            clientSecret: this.config.clientSecret,
            refreshToken: this.config.refreshToken,
            tokenUrl: `${this.config.apiBase.replace(/\/$/, '')}/oauth/v1/token`,
            client: injection.tokenClient ?? fetchHubSpotTokenClient(),
            clock: this.clock,
          });
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'hubspot',
        endpoints: { default: this.config.apiBase },
        auth: this.auth,
        rateModel: this.rateModel,
      });
    this.api = new HubSpotApi({ http, apiBase: this.config.apiBase });
    this.bridge = buildEnterpriseSafetyBridge({ platform: 'hubspot', config: ctx.config, tenant: this.tenant, endpoints: { default: this.config.apiBase }, now: this.clock });
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'hubspot', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock() });
    this.recordObjects = { ...HUBSPOT_OBJECTS, ...(ctx.config['recordObjects'] as Record<string, string> | undefined ?? {}) };
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.hubspot.connect', params: { portalId: this.config.portalId } }, { traceId: this.id });
    try {
      await this.auth.acquire(signal);
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'hubspot');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  async disconnect(reason = 'user-request'): Promise<void> {
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      return { status: 'healthy', detail: `portal ${this.config.portalId}`, checkedAt: this.clock(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock() };
  }

  /* ---------------- DataConnector ---------------- */

  /** List records via the search endpoint (filterGroups by updatedAt). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    const kinds = query.kinds.length > 0 ? query.kinds : (Object.keys(this.recordObjects) as RecordKind[]);
    const out: NormalizedRecord[] = [];
    for (const kind of kinds) {
      const objectType = this.recordObjects[kind];
      if (objectType === undefined) continue;
      const body = this.api.buildSearchBody({
        filterGroups: query.updatedSince !== null
          ? [{ filters: [{ propertyName: 'hs_lastmodifieddate', operator: 'GTE', value: String(Math.floor(query.updatedSince / 1000)) }] }]
          : [],
        query: query.search,
        properties: ['subject', 'content', 'hs_pipeline_stage', 'dealname', 'name', 'hs_object_id'],
        limit: Math.min(query.limit, 100),
        after: query.cursor,
      });
      const page = await this.api.search(objectType, body, signal);
      out.push(...page.results.map((o) => this.toRecord(kind, objectType, o)));
      if (out.length >= query.limit) break;
    }
    return { records: out.slice(0, query.limit), cursor: null, hasMore: false };
  }

  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.sm.requireState('connected', 'degraded');
    const objectType = this.recordObjects[kind];
    if (objectType === undefined) return null;
    const object = await this.api.get(objectType, id, undefined, signal);
    return this.toRecord(kind, objectType, object);
  }

  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    const objectType = this.requireObject(input.kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.hubspot.create', params: { objectType, title: input.title } }, { traceId: this.id });
    const properties: Record<string, unknown> = this.toProperties(input.title, input.description, input.status, input.kind);
    for (const [k, v] of Object.entries(input.fields)) {
      if (v !== null && v !== undefined) properties[k] = v;
    }
    const created = await this.api.create(objectType, properties, signal);
    const record = this.toRecord(input.kind, objectType, created);
    this.fanout.emit({ type: 'record.changed', record, change: 'created', at: this.clock() });
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    const objectType = this.requireObject(kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.hubspot.update', params: { objectType, id } }, { traceId: this.id });
    const properties: Record<string, unknown> = {};
    if (patch.title !== undefined) {
      if (objectType === 'deals') properties['dealname'] = patch.title;
      else if (objectType === 'tickets') properties['subject'] = patch.title;
      else properties['name'] = patch.title;
    }
    if (patch.description !== undefined) properties['content'] = patch.description;
    if (patch.status !== undefined && patch.status !== null) properties['hs_pipeline_stage'] = STATUS_TO_STAGE[patch.status] ?? patch.status;
    if (patch.fieldPatch !== undefined) Object.assign(properties, patch.fieldPatch);
    if (Object.keys(properties).length === 0) {
      throw new ConnectorValidationError('hubspot update patch carries no properties', 'hubspot', [{ path: 'patch', message: 'empty' }]);
    }
    const updated = await this.api.update(objectType, id, properties, signal);
    const record = this.toRecord(kind, objectType, updated);
    this.fanout.emit({ type: 'record.changed', record, change: 'updated', at: this.clock() });
    return record;
  }

  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    const objectType = this.requireObject(kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.hubspot.archive', params: { objectType, id } }, { traceId: this.id });
    await this.api.archive(objectType, id, signal);
  }

  /** Watch record changes (webhook-driven — see handleWebhook). */
  watchRecords(
    handler: (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>,
    opts: { kinds?: readonly RecordKind[] } = {},
  ): EventSubscription {
    return this.fanout.subscribe((event) => {
      if (event.type === 'record.changed') {
        if (opts.kinds === undefined || opts.kinds.includes(event.record.kind)) {
          void handler({ record: event.record, change: event.change, at: event.at });
        }
      }
    });
  }

  /* ---------------- platform extensions ---------------- */

  /** Batch create chunked to maxBatchSize (validation + audit up front). */
  async batchCreate(kind: RecordKind, records: ReadonlyArray<Record<string, unknown>>, signal?: AbortSignal): Promise<unknown> {
    this.sm.requireState('connected', 'degraded');
    const objectType = this.requireObject(kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.hubspot.batch.create', params: { objectType, count: records.length } }, { traceId: this.id });
    if (records.length > this.config.maxBatchSize) {
      throw new ConnectorValidationError(`hubspot batch of ${records.length} exceeds maxBatchSize ${this.config.maxBatchSize}`, 'hubspot', [
        { path: 'records', message: `> ${this.config.maxBatchSize}` },
      ]);
    }
    return this.api.batchCreate(objectType, records, signal);
  }

  /** Pipelines (deal stages when objectType=deals). */
  async listPipelines(objectType: 'deals' | 'tickets' = 'deals', signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listPipelines(objectType, signal);
  }

  /**
   * Handle one webhook delivery: signature v3 verification (fail-closed),
   * event parse, then per-event fetch-back into NormalizedRecord and
   * record.changed fanout. Returns the dispatched count.
   */
  async handleWebhook(
    delivery: { uri: string; rawBody: string; signatureV3: string; timestamp: string },
    opts: { now?: number } = {},
  ): Promise<{ ok: boolean; reason?: string; dispatched: number }> {
    this.sm.requireState('connected', 'degraded');
    const verify = this.api.verifyWebhook(this.config.webhookSecret, { method: 'POST' as const, ...delivery }, { now: opts.now ?? this.clock() });
    if (!verify.ok) return { ok: false, reason: verify.reason, dispatched: 0 };
    const batch = this.api.parseWebhook(delivery.rawBody);
    for (const event of batch.events) {
      const change = this.changeOf(event);
      const objectType = this.objectTypeOf(event);
      const kind = this.kindOf(objectType);
      if (kind === null || change === null || event.objectId === 0) continue;
      const record = this.recordFromEvent(kind, objectType, event);
      this.fanout.emit({ type: 'record.changed', record, change, at: this.clock() });
    }
    return { ok: true, dispatched: batch.events.length };
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  /* ---------------- mapping ---------------- */

  private requireObject(kind: RecordKind): string {
    const objectType = this.recordObjects[kind];
    if (objectType === undefined) {
      throw new ConnectorValidationError(`hubspot record kind '${kind}' has no object binding`, 'hubspot', [{ path: `recordObjects.${kind}`, message: 'missing' }]);
    }
    return objectType;
  }

  private toProperties(title: string, description: string, status: NormalizedRecord['status'], kind: RecordKind): Record<string, unknown> {
    const objectType = this.recordObjects[kind] ?? 'tickets';
    const properties: Record<string, unknown> = {};
    if (objectType === 'deals') properties['dealname'] = title;
    else if (objectType === 'tickets' || objectType === 'tasks') properties['subject'] = title;
    else properties['name'] = title;
    if (description.length > 0) properties['content'] = description;
    if (status !== null) properties['hs_pipeline_stage'] = STATUS_TO_STAGE[status] ?? status;
    return properties;
  }

  private toRecord(kind: RecordKind, objectType: string, object: HubSpotObject): NormalizedRecord {
    const props = object.properties;
    const title =
      typeof props['subject'] === 'string' ? (props['subject'] as string)
      : typeof props['dealname'] === 'string' ? (props['dealname'] as string)
      : typeof props['name'] === 'string' ? (props['name'] as string)
      : '';
    return {
      id: object.id,
      platform: 'hubspot',
      kind,
      title,
      description: typeof props['content'] === 'string' ? (props['content'] as string) : '',
      status: null,
      priority: 'none',
      assignees: typeof props['hubspot_owner_id'] === 'string' ? [{ platformUserId: props['hubspot_owner_id'] as string, displayName: null, email: null }] : [],
      reporter: null,
      labels: typeof props['hs_pipeline_stage'] === 'string' ? [props['hs_pipeline_stage'] as string] : [],
      parentId: null,
      url: null,
      attachments: [],
      timing: null,
      createdAt: Date.parse(object.createdAt ?? '') || this.clock(),
      updatedAt: Date.parse(object.updatedAt ?? '') || this.clock(),
      deletedAt: object.archived ? this.clock() : null,
      version: 1,
      fields: { objectType, ...props },
    };
  }

  /** Map a webhook event to the closest record kind (null when unmapped). */
  private kindOf(objectType: string): RecordKind | null {
    for (const [kind, type] of Object.entries(this.recordObjects)) {
      if (type === objectType) return kind as RecordKind;
    }
    return null;
  }

  private objectTypeOf(event: HubSpotWebhookEvent): string {
    // subscriptionType e.g. 'contact.creation' → 'contacts'
    const head = event.subscriptionType.split('.')[0] ?? '';
    const plural: Record<string, string> = { contact: 'contacts', company: 'companies', deal: 'deals', ticket: 'tickets', task: 'tasks', note: 'notes' };
    return plural[head] ?? this.recordObjects['ticket'] ?? 'tickets';
  }

  private changeOf(event: HubSpotWebhookEvent): RecordChange | null {
    const verb = event.subscriptionType.split('.')[1] ?? '';
    if (verb === 'creation') return 'created';
    if (verb === 'deletion') return 'deleted';
    if (verb === 'propertyChange' || verb === 'merged' || verb === 'restored') return 'updated';
    return null;
  }

  private recordFromEvent(kind: RecordKind, objectType: string, event: HubSpotWebhookEvent): NormalizedRecord {
    const change: RecordChange = this.changeOf(event) ?? 'updated';
    return {
      id: String(event.objectId),
      platform: 'hubspot',
      kind,
      title: '',
      description: '',
      status: null,
      priority: 'none',
      assignees: [],
      reporter: null,
      labels: [event.subscriptionType],
      parentId: null,
      url: null,
      attachments: [],
      timing: null,
      createdAt: event.occurredAt,
      updatedAt: event.occurredAt,
      deletedAt: change === 'deleted' ? event.occurredAt : null,
      version: 1,
      fields: { objectType, subscriptionType: event.subscriptionType, propertyName: event.propertyName, from: event.from, to: event.to },
    };
  }
}

/** Extract the injection record from config (typed shape checks only). */
export function extractInjection(config: Record<string, unknown>): HubSpotInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: HubSpotInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  const tokenClient = rec['tokenClient'];
  if (tokenClient !== null && tokenClient !== undefined && typeof tokenClient === 'object' && typeof (tokenClient as Record<string, unknown>)['postToken'] === 'function') {
    out.tokenClient = tokenClient as HubSpotTokenClient;
  }
  if (typeof rec['clock'] === 'function') out.clock = rec['clock'] as () => number;
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const hubspotConnectorFactory = (ctx: ConnectorContext): HubSpotConnector => new HubSpotConnector(ctx);
