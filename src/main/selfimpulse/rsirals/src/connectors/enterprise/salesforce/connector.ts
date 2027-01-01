/**
 * Salesforce connector (enterprise): DataConnector over org sobjects — SOQL
 * query builder + executor for listing, sobject CRUD for records, describe as
 * the list tool, Bulk 2.0 ingest/query orchestration with polling, platform
 * event / CDC long-poll subscriptions with ReplayId cursor resume, API
 * version threading and DailyApiRequests limits monitoring. Tenant-stamped,
 * policy-gated, audited.
 */
import {
  ConnectorStateError,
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
import { SalesforceConfigSchema, type SalesforceConfig } from './schemas.js';
import { SalesforceAuthProvider, fetchSalesforceTokenClient } from './auth.js';
import { SalesforceApi, recordsToCsv } from './api.js';
import { PlatformEventSubscriber, cdcChannelFor, cdcChangeOf } from './events.js';
import type { EventMessage } from './schemas.js';

/** Capabilities of the Salesforce connector. */
export function salesforceCapabilities(): ConnectorCapabilities {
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
export function salesforceMetadata(): ConnectorMetadata {
  return {
    platformId: 'salesforce',
    displayName: 'Salesforce (enterprise)',
    description: 'SOQL + sobjects CRUD + Bulk 2.0 + Platform Events/CDC + limits monitoring via JWT-bearer auth',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['service-account', 'oauth2-pkce'],
    features: ['soql', 'bulk-2.0', 'cdc', 'platform-events', 'limits', 'upsert'],
    docsUrl: 'https://developer.salesforce.com/docs/api',
  };
}

/** Injection record. */
export interface SalesforceInjection {
  http?: EnterpriseHttpClient;
  clock?: { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };
  tokenClient?: { postToken(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<unknown> };
}

/** A running CDC subscription handle. */
export interface CdcHandle {
  channel: string;
  stop(): void;
  resumeCursor(): string | null;
}

/** Normalized status mapping for the standard Case.Status picklist. */
const CASE_STATUS_MAP: Record<string, NormalizedRecord['status']> = {
  New: 'open',
  Working: 'in-progress',
  Escalated: 'blocked',
  'On Hold': 'blocked',
  Closed: 'done',
};

/**
 * SalesforceConnector — DataConnector over org sobjects. Object bindings are
 * config-driven (recordObjects: kind → sobject type); records map onto
 * NormalizedRecord with best-effort field extraction (Subject/Name, Status,
  Priority, Description, OwnerId).
 */
export class SalesforceConnector implements DataConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities = salesforceCapabilities();
  readonly metadata = salesforceMetadata();

  readonly config: SalesforceConfig;
  readonly tenant: TenantContext;
  readonly auth: SalesforceAuthProvider;
  readonly api: SalesforceApi;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: NonNullable<SalesforceInjection['clock']>;
  private readonly rateModel: RateLimitModel;
  private readonly cdcSubscriptions = new Map<string, CdcHandle>();
  private lastLimitsRatio = 0;

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = SalesforceConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid salesforce connector config', 'salesforce', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `sf:${this.config.instanceBase}`, workspaceId: this.config.consumerKey, dataResidency: 'global', policyProfile: 'standard', displayName: 'Salesforce org' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? defaultClock();
    this.rateModel = new RateLimitModel('salesforce', this.clock.now);
    const signer = extractSigner(ctx.config);
    this.auth =
      ctx.auth instanceof SalesforceAuthProvider
        ? ctx.auth
        : new SalesforceAuthProvider({
            instanceBase: this.config.instanceBase,
            consumerKey: this.config.consumerKey,
            apiUser: this.config.apiUser,
            signer,
            refreshToken: this.config.refreshToken,
            clientSecret: this.config.clientSecret,
            client: injection.tokenClient ?? fetchSalesforceTokenClient(),
            clock: this.clock.now,
          });
    const instanceBase = this.auth.instanceUrl ?? this.config.instanceBase;
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'salesforce',
        endpoints: { default: instanceBase },
        auth: this.auth,
        rateModel: this.rateModel,
      });
    this.api = new SalesforceApi({ http, apiVersion: this.config.apiVersion });
    this.bridge = buildEnterpriseSafetyBridge({ platform: 'salesforce', config: ctx.config, tenant: this.tenant, endpoints: { default: instanceBase }, now: this.clock.now });
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'salesforce', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock.now() });
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.salesforce.connect', params: { apiVersion: this.config.apiVersion, apiUser: this.config.apiUser } }, { traceId: this.id });
    try {
      await this.auth.acquire(signal);
      // refresh the limits snapshot so degraded health reflects API budget
      const usage = await this.api.dailyApiRequestUsage(signal);
      this.lastLimitsRatio = usage.ratio;
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'salesforce');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  async disconnect(reason = 'user-request'): Promise<void> {
    for (const handle of this.cdcSubscriptions.values()) handle.stop();
    this.cdcSubscriptions.clear();
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  async health(signal?: AbortSignal): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      const status = this.lastLimitsRatio >= 0.9 ? 'degraded' : 'healthy';
      return { status, detail: `api usage ${(this.lastLimitsRatio * 100).toFixed(1)}%`, checkedAt: this.clock.now(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock.now() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock.now() };
  }

  /* ---------------- DataConnector ---------------- */

  /** List records of every configured kind via one SOQL per kind. */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    const kinds = query.kinds.length > 0 ? query.kinds : (Object.keys(this.config.recordObjects) as RecordKind[]);
    const out: NormalizedRecord[] = [];
    for (const kind of kinds) {
      const object = this.config.recordObjects[kind];
      if (object === undefined) continue;
      const soql = SalesforceApi.builder(object)
        .select('Id', 'Subject', 'Name', 'Status', 'Priority', 'Description', 'OwnerId', 'CreatedDate', 'LastModifiedDate', 'IsDeleted')
        .orderBy('LastModifiedDate', 'DESC')
        .limit(query.limit)
        .build();
      const result = await this.api.query(soql, signal);
      out.push(...result.records.map((r) => this.toRecord(kind, object, r)));
    }
    return { records: out, cursor: null, hasMore: false };
  }

  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.sm.requireState('connected', 'degraded');
    const object = this.config.recordObjects[kind];
    if (object === undefined) return null;
    const raw = await this.api.get(object, id, undefined, signal);
    return this.toRecord(kind, object, raw);
  }

  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    const object = this.requireObject(input.kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.salesforce.create', params: { object, title: input.title } }, { traceId: this.id });
    const fields = this.toSobjectFields(input.title, input.description, input.status, input.priority);
    if (input.labels.length > 0) fields['Description'] = `${input.description}\nLabels: ${input.labels.join(', ')}`.trim();
    const result = await this.api.create(object, fields, signal);
    const record = this.toRecord(input.kind, object, { Id: result.id, ...fields, CreatedDate: new Date(this.clock.now()).toISOString(), LastModifiedDate: new Date(this.clock.now()).toISOString() });
    this.fanout.emit({ type: 'record.changed', record, change: 'created', at: this.clock.now() });
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    const object = this.requireObject(kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.salesforce.update', params: { object, id } }, { traceId: this.id });
    const fields: Record<string, unknown> = {};
    if (patch.title !== undefined) fields['Subject'] = patch.title;
    if (patch.description !== undefined) fields['Description'] = patch.description;
    if (patch.status !== undefined && patch.status !== null) fields['Status'] = patch.status === 'done' ? 'Closed' : patch.status === 'in-progress' ? 'Working' : patch.status === 'blocked' ? 'Escalated' : 'New';
    if (patch.priority !== undefined) fields['Priority'] = patch.priority === 'urgent' ? 'P1' : patch.priority === 'high' ? 'P2' : patch.priority === 'medium' ? 'P3' : 'P4';
    await this.api.update(object, id, fields, signal);
    const record = await this.getRecord(kind, id, signal);
    if (record === null) {
      throw new ConnectorValidationError(`salesforce record '${id}' vanished after update`, 'salesforce', [{ path: 'id', message: 'not found' }]);
    }
    this.fanout.emit({ type: 'record.changed', record, change: 'updated', at: this.clock.now() });
    return record;
  }

  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    const object = this.requireObject(kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.salesforce.delete', params: { object, id } }, { traceId: this.id });
    await this.api.remove(object, id, signal);
  }

  /** Watch record changes via a CDC subscription on the mapped sobject. */
  watchRecords(
    handler: (change: { record: NormalizedRecord; change: RecordChange; at: number }) => void | Promise<void>,
    opts: { kinds?: readonly RecordKind[] } = {},
  ): EventSubscription {
    const subscription = this.fanout.subscribe((event) => {
      if (event.type === 'record.changed') {
        if (opts.kinds === undefined || opts.kinds.includes(event.record.kind)) {
          void handler({ record: event.record, change: event.change, at: event.at });
        }
      }
    });
    // CDC subscriptions start for every configured kind that has an object
    for (const [kind, object] of Object.entries(this.config.recordObjects)) {
      if (opts.kinds !== undefined && !opts.kinds.includes(kind as RecordKind)) continue;
      const channel = cdcChannelFor(object);
      if (this.cdcSubscriptions.has(channel)) continue;
      void this.startCdcSubscriber(kind as RecordKind, object, channel);
    }
    return subscription;
  }

  /** Start (async) a CDC long-poll subscriber for one object. */
  private async startCdcSubscriber(kind: RecordKind, object: string, channel: string): Promise<void> {
    const subscriber = new PlatformEventSubscriber({
      api: this.api,
      channel,
      clock: this.clock,
      onMessage: (message: EventMessage) => this.handleCdcMessage(kind, object, message),
    });
    this.cdcSubscriptions.set(channel, {
      channel,
      stop: () => subscriber.stop(),
      resumeCursor: () => subscriber.resumeCursor,
    });
    // the loop is designed to be started by the host process; here we kick it
    // off detached so watchRecords stays synchronous per the port contract
    void subscriber.start().catch((e: unknown) => {
      this.sm.markDegraded(`cdc ${channel}: ${e instanceof Error ? e.message : String(e)}`);
    });
  }

  /** Map one CDC message into a record.changed fanout. */
  private handleCdcMessage(kind: RecordKind, object: string, message: EventMessage): void {
    const change = cdcChangeOf(message);
    if (change.recordId === null) return;
    const record: NormalizedRecord = {
      id: change.recordId,
      platform: 'salesforce',
      kind,
      title: typeof change.payload['Subject'] === 'string' ? (change.payload['Subject'] as string) : typeof change.payload['Name'] === 'string' ? (change.payload['Name'] as string) : '',
      description: '',
      status: null,
      priority: 'none',
      assignees: [],
      reporter: null,
      labels: [],
      parentId: null,
      url: null,
      attachments: [],
      timing: null,
      createdAt: this.clock.now(),
      updatedAt: this.clock.now(),
      deletedAt: change.changeType === 'deleted' ? this.clock.now() : null,
      version: 1,
      fields: change.payload,
    };
    this.fanout.emit({ type: 'record.changed', record, change: change.changeType, at: this.clock.now() });
  }

  /* ---------------- platform extensions ---------------- */

  /** Bulk ingest records of one kind (CSV built here; job + upload + poll). */
  async bulkIngest(
    kind: RecordKind,
    records: ReadonlyArray<Record<string, string | number | boolean | null>>,
    opts: { operation?: 'insert' | 'update' | 'upsert'; externalIdField?: string; signal?: AbortSignal; pollIntervalMs?: number; maxPolls?: number } = {},
  ): Promise<{ jobId: string; state: string; processed: number; failed: number; failedResultsCsv: string | null }> {
    this.sm.requireState('connected', 'degraded');
    const object = this.requireObject(kind);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.salesforce.bulkIngest', params: { object, records: records.length, operation: opts.operation ?? 'insert' } }, { traceId: this.id });
    const job = await this.api.createIngestJob({ object, operation: opts.operation ?? 'insert', externalIdField: opts.externalIdField }, opts.signal);
    await this.api.uploadJobData(job.id, recordsToCsv(records), opts.signal);
    await this.api.closeJob(job.id, opts.signal);
    const maxPolls = opts.maxPolls ?? 100;
    const interval = opts.pollIntervalMs ?? 1_000;
    let current = await this.api.pollJob(job.id, opts.signal);
    for (let i = 0; i < maxPolls && !current.done; i++) {
      await this.clock.sleep(interval, opts.signal);
      current = await this.api.pollJob(job.id, opts.signal);
    }
    const failedResults = current.job.numberRecordsFailed > 0 ? await this.api.failedResults(job.id, opts.signal) : null;
    return {
      jobId: job.id,
      state: current.job.state,
      processed: current.job.numberRecordsProcessed,
      failed: current.job.numberRecordsFailed,
      failedResultsCsv: failedResults,
    };
  }

  /** Bulk query: create job, poll, download CSV results. */
  async bulkQuery(soql: string, opts: { pollIntervalMs?: number; maxPolls?: number; signal?: AbortSignal } = {}): Promise<string> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.salesforce.bulkQuery', params: { soql: soql.slice(0, 200) } }, { traceId: this.id });
    const job = await this.api.createQueryJob(soql, opts.signal);
    const maxPolls = opts.maxPolls ?? 100;
    const interval = opts.pollIntervalMs ?? 1_000;
    let poll = await this.api.pollQueryJob(job.id, opts.signal);
    for (let i = 0; i < maxPolls && !poll.done; i++) {
      await this.clock.sleep(interval, opts.signal);
      poll = await this.api.pollQueryJob(job.id, opts.signal);
    }
    if (poll.job.state !== 'JobComplete') {
      throw new ConnectorStateError(`salesforce bulk query job ${job.id} ended in state ${poll.job.state}`, 'salesforce', 'JobComplete', poll.job.state);
    }
    return this.api.queryJobResults(job.id, opts.signal);
  }

  /** Describe an sobject (the list tool). */
  async describe(object: string, signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.salesforce.describe', params: { object } }, { traceId: this.id });
    return this.api.describe(object, signal);
  }

  /** Limits snapshot (DailyApiRequests). */
  async limits(signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    const usage = await this.api.dailyApiRequestUsage(signal);
    this.lastLimitsRatio = usage.ratio;
    return usage;
  }

  /** Active CDC channels (diagnostics). */
  get cdcChannels(): string[] {
    return [...this.cdcSubscriptions.keys()];
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  /* ---------------- mapping ---------------- */

  private requireObject(kind: RecordKind): string {
    const object = this.config.recordObjects[kind];
    if (object === undefined) {
      throw new ConnectorValidationError(`salesforce record kind '${kind}' has no sobject binding (config recordObjects)`, 'salesforce', [
        { path: `recordObjects.${kind}`, message: 'missing' },
      ]);
    }
    return object;
  }

  private toRecord(kind: RecordKind, object: string, raw: Record<string, unknown>): NormalizedRecord {
    const statusRaw = typeof raw['Status'] === 'string' ? (raw['Status'] as string) : null;
    return {
      id: String(raw['Id'] ?? ''),
      platform: 'salesforce',
      kind,
      title: (typeof raw['Subject'] === 'string' ? (raw['Subject'] as string) : typeof raw['Name'] === 'string' ? (raw['Name'] as string) : ''),
      description: typeof raw['Description'] === 'string' ? (raw['Description'] as string) : '',
      status: statusRaw === null ? null : CASE_STATUS_MAP[statusRaw] ?? (statusRaw === 'Completed' ? 'done' : statusRaw === 'In Progress' ? 'in-progress' : 'open'),
      priority: raw['Priority'] === 'P1' || raw['Priority'] === 'High' ? 'urgent' : raw['Priority'] === 'P2' ? 'high' : raw['Priority'] === 'P3' || raw['Priority'] === 'Medium' ? 'medium' : 'low',
      assignees: typeof raw['OwnerId'] === 'string' ? [{ platformUserId: raw['OwnerId'] as string, displayName: null, email: null }] : [],
      reporter: null,
      labels: [],
      parentId: typeof raw['ParentId'] === 'string' ? (raw['ParentId'] as string) : null,
      url: null,
      attachments: [],
      timing: null,
      createdAt: parseSfDate(raw['CreatedDate']) ?? this.clock.now(),
      updatedAt: parseSfDate(raw['LastModifiedDate']) ?? this.clock.now(),
      deletedAt: raw['IsDeleted'] === true ? this.clock.now() : null,
      version: 1,
      fields: { object, ...raw },
    };
  }

  private toSobjectFields(title: string, description: string, status: NormalizedRecord['status'], priority: NormalizedRecord['priority']): Record<string, unknown> {
    const fields: Record<string, unknown> = { Subject: title };
    if (description.length > 0) fields['Description'] = description;
    if (status !== null) fields['Status'] = status === 'done' ? 'Closed' : status === 'in-progress' ? 'Working' : status === 'blocked' ? 'Escalated' : 'New';
    if (priority !== 'none') fields['Priority'] = priority === 'urgent' ? 'P1' : priority === 'high' ? 'P2' : priority === 'medium' ? 'P3' : 'P4';
    return fields;
  }
}

/** Salesforce ISO datetime → epoch ms (null-safe). */
function parseSfDate(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Real clock fallback (tests inject deterministic ones). */
function defaultClock(): NonNullable<SalesforceInjection['clock']> {
  return {
    now: () => Date.now(),
    sleep: (ms, signal) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
      }),
  };
}

/** Extract a JwtSigner from config (shape-checked, never `any`). */
function extractSigner(config: Record<string, unknown>): JwtSignerLike | undefined {
  const raw = config['signer'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  if (typeof rec['sign'] === 'function' && (rec['algorithm'] === 'RS256' || rec['algorithm'] === 'HS256')) {
    return raw as JwtSignerLike;
  }
  return undefined;
}
type JwtSignerLike = { algorithm: 'RS256' | 'HS256'; sign(data: string): string };

/** Extract the injection record from config. */
export function extractInjection(config: Record<string, unknown>): SalesforceInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: SalesforceInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  const clock = rec['clock'];
  if (clock !== null && clock !== undefined && typeof clock === 'object' && typeof (clock as Record<string, unknown>)['now'] === 'function' && typeof (clock as Record<string, unknown>)['sleep'] === 'function') {
    out.clock = clock as NonNullable<SalesforceInjection['clock']>;
  }
  const tokenClient = rec['tokenClient'];
  if (tokenClient !== null && tokenClient !== undefined && typeof tokenClient === 'object' && typeof (tokenClient as Record<string, unknown>)['postToken'] === 'function') {
    out.tokenClient = tokenClient as NonNullable<SalesforceInjection['tokenClient']>;
  }
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const salesforceConnectorFactory = (ctx: ConnectorContext): SalesforceConnector => new SalesforceConnector(ctx);
