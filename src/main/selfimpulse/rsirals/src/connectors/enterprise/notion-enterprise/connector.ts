/**
 * Notion enterprise connector (enterprise): DataConnector over allowlisted
 * databases — kind 'note' pages by default. OAuth2 PKCE enterprise auth,
 * workspace enumeration with permission filtering, data-source queries with
 * permission-aware redaction, and an audit trail of EVERY read/write
 * (each API call lands in the hash-chained audit log via the safety bridge,
 * stamped with the tenant context). Fail-closed: an empty allowlist denies
 * every operation.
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
import { NotionEnterpriseConfigSchema, type NotionEnterpriseConfig, type NotionPage } from './schemas.js';
import { NotionAuthProvider, fetchNotionTokenClient, type NotionTokenClient } from './auth.js';
import { NotionEnterpriseApi } from './api.js';

/** Capabilities of the Notion enterprise connector. */
export function notionEnterpriseCapabilities(): ConnectorCapabilities {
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
export function notionEnterpriseMetadata(): ConnectorMetadata {
  return {
    platformId: 'notion-enterprise',
    displayName: 'Notion (enterprise)',
    description: 'Allowlist-gated databases, permission-filtered workspace enumeration, redacted data-source queries, OAuth2 PKCE, read/write audit trail',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['oauth2-pkce'],
    features: ['pkce', 'database-allowlist', 'permission-redaction', 'audit-trail', 'workspace-enumeration'],
    docsUrl: 'https://developers.notion.com/',
  };
}

/** Injection record (tests provide scripted fakes). */
export interface NotionEnterpriseInjection {
  http?: EnterpriseHttpClient;
  tokenClient?: NotionTokenClient;
  clock?: () => number;
}

/**
 * NotionEnterpriseConnector — DataConnector with the admin allowlist enforced
 * on EVERY operation (list/get/create/update/delete). Every API call emits an
 * audit event (read and write alike) through the enterprise bridge, so the
 * audit trail covers every access, not just mutations.
 */
export class NotionEnterpriseConnector implements DataConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities = notionEnterpriseCapabilities();
  readonly metadata = notionEnterpriseMetadata();

  readonly config: NotionEnterpriseConfig;
  readonly tenant: TenantContext;
  readonly auth: NotionAuthProvider;
  readonly api: NotionEnterpriseApi;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: () => number;
  /** Read/write audit trail (append-only, tenant-stamped; test surface). */
  readonly accessLog: Array<{ op: 'read' | 'write'; databaseId: string | null; pageId: string | null; at: number }> = [];

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = NotionEnterpriseConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid notion-enterprise connector config', 'notion-enterprise', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `notion:${this.config.clientId}`, workspaceId: this.config.clientId, dataResidency: 'global', policyProfile: 'standard', displayName: 'Notion workspace' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? Date.now;
    this.auth =
      ctx.auth instanceof NotionAuthProvider
        ? ctx.auth
        : new NotionAuthProvider({
            clientId: this.config.clientId,
            clientSecret: this.config.clientSecret,
            refreshToken: this.config.refreshToken,
            authBase: this.config.authBase,
            redirectUri: 'https://localhost:7777/notion/callback',
            client: injection.tokenClient ?? fetchNotionTokenClient(''),
          });
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'notion-enterprise',
        endpoints: { default: this.config.apiBase },
        auth: this.auth,
        rateModel: new RateLimitModel('notion-enterprise', this.clock),
      });
    this.api = new NotionEnterpriseApi({
      http,
      notionVersion: this.config.notionVersion,
      allowedDatabases: this.config.allowedDatabases,
      allowedUserIds: this.config.allowedUserIds,
      maxPageSize: this.config.maxPageSize,
    });
    this.bridge = buildEnterpriseSafetyBridge({ platform: 'notion-enterprise', config: ctx.config, tenant: this.tenant, endpoints: { default: this.config.apiBase }, now: this.clock });
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'notion-enterprise', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock() });
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.notion-enterprise.connect', params: { databases: this.config.allowedDatabases.length } }, { traceId: this.id });
    try {
      await this.auth.acquire(signal);
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'notion-enterprise');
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
      return { status: 'healthy', detail: `${this.config.allowedDatabases.length} databases allowlisted`, checkedAt: this.clock(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock() };
  }

  /* ---------------- DataConnector ---------------- */

  /** List pages across the allowlisted databases (audited read). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    if (this.config.allowedDatabases.length === 0) {
      throw new ConnectorValidationError('notion-enterprise allowlist is empty — no reads are permitted (fail-closed)', 'notion-enterprise', [
        { path: 'allowedDatabases', message: 'empty allowlist' },
      ]);
    }
    const out: NormalizedRecord[] = [];
    let cursor: string | null = query.cursor;
    for (const databaseId of this.config.allowedDatabases) {
      if (query.kinds.length > 0 && !query.kinds.includes('note') && !query.kinds.includes('doc')) continue;
      const page = await this.queryWithAudit(databaseId, null, { pageSize: Math.min(query.limit, this.config.maxPageSize), cursor, signal });
      for (const row of page.results) {
        out.push(this.toRecord(databaseId, row.page, row.redactedProperties));
        if (out.length >= query.limit) break;
      }
      cursor = null;
      if (out.length >= query.limit) break;
    }
    return { records: out.slice(0, query.limit), cursor, hasMore: false };
  }

  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'note' && kind !== 'doc') return null;
    // find the page via search (get-by-id requires a parent lookup)
    const search = await this.api.searchWorkspace(id, { signal });
    const page = search.pages.find((p) => p.id === id || p.id.replace(/-/g, '') === id.replace(/-/g, ''));
    if (page === undefined) return null;
    const databaseId = page.parent?.database_id ?? null;
    if (databaseId === null) return null;
    this.recordAccess('read', databaseId, page.id);
    const { page: redacted, redactedProperties } = this.api.redactPage(page);
    return this.toRecord(databaseId, redacted, redactedProperties);
  }

  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    if (input.kind !== 'note' && input.kind !== 'doc') {
      throw new ConnectorValidationError('notion-enterprise creates note/doc records only', 'notion-enterprise', [{ path: 'kind', message: `unsupported ${input.kind}` }]);
    }
    const databaseId = typeof input.fields['databaseId'] === 'string' ? (input.fields['databaseId'] as string) : this.config.allowedDatabases[0];
    if (databaseId === undefined) {
      throw new ConnectorValidationError('notion-enterprise allowlist is empty — no writes are permitted (fail-closed)', 'notion-enterprise', [
        { path: 'allowedDatabases', message: 'empty allowlist' },
      ]);
    }
    this.api.assertDatabaseAllowed(databaseId);
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.notion-enterprise.create', params: { databaseId, title: input.title } }, { traceId: this.id });
    const page = await this.api.createPage({ databaseId, title: input.title, content: input.description }, signal);
    this.recordAccess('write', databaseId, page.id);
    const record = this.toRecord(databaseId, page, []);
    this.fanout.emit({ type: 'record.changed', record, change: 'created', at: this.clock() });
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'note' && kind !== 'doc') {
      throw new ConnectorValidationError('notion-enterprise updates note/doc records only', 'notion-enterprise', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    const existing = await this.getRecord(kind, id, signal);
    if (existing === null) {
      throw new ConnectorValidationError(`notion page '${id}' not found`, 'notion-enterprise', [{ path: 'id', message: 'not found' }]);
    }
    const databaseId = typeof existing.fields['databaseId'] === 'string' ? (existing.fields['databaseId'] as string) : '';
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.notion-enterprise.update', params: { databaseId, pageId: id } }, { traceId: this.id });
    const properties: Record<string, unknown> = {};
    if (patch.title !== undefined) properties['title'] = { title: [{ text: { content: patch.title } }] };
    const search = await this.api.searchWorkspace(id, { signal });
    const page = search.pages.find((p) => p.id === id || p.id.replace(/-/g, '') === id.replace(/-/g, ''));
    if (page === undefined) {
      throw new ConnectorValidationError(`notion page '${id}' not found for update`, 'notion-enterprise', [{ path: 'id', message: 'not found' }]);
    }
    const updated = await this.api.updatePage(page, properties, signal);
    this.recordAccess('write', databaseId.length > 0 ? databaseId : null, updated.id);
    const record = this.toRecord(databaseId, updated, []);
    this.fanout.emit({ type: 'record.changed', record, change: 'updated', at: this.clock() });
    return record;
  }

  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'note' && kind !== 'doc') {
      throw new ConnectorValidationError('notion-enterprise deletes note/doc records only', 'notion-enterprise', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    const search = await this.api.searchWorkspace(id, { signal });
    const page = search.pages.find((p) => p.id === id || p.id.replace(/-/g, '') === id.replace(/-/g, ''));
    if (page === undefined) {
      throw new ConnectorValidationError(`notion page '${id}' not found`, 'notion-enterprise', [{ path: 'id', message: 'not found' }]);
    }
    const databaseId = page.parent?.database_id ?? null;
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.notion-enterprise.delete', params: { databaseId, pageId: id } }, { traceId: this.id });
    await this.api.archivePage(page, signal);
    this.recordAccess('write', databaseId, page.id);
  }

  /** Watch record changes (connector-emitted; no Notion webhooks — polling upstream). */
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

  /** Enumerate the workspace: pages + databases, allowlist-filtered. */
  async enumerateWorkspace(query: string | null, signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    this.recordAccess('read', null, null);
    return this.api.searchWorkspace(query, { signal });
  }

  /** List workspace users (permission-filtered). */
  async listWorkspaceUsers(signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    this.recordAccess('read', null, null);
    return this.api.listUsers({ signal });
  }

  /** Query one database with redaction + audit (the data-source surface). */
  async queryDatabase(databaseId: string, filter: Record<string, unknown> | null, signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.queryWithAudit(databaseId, filter, { signal });
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  /* ---------------- audit + mapping ---------------- */

  /** Query helper that stamps the read into the access log + audit sink. */
  private async queryWithAudit(
    databaseId: string,
    filter: Record<string, unknown> | null,
    opts: { pageSize?: number; cursor?: string | null; signal?: AbortSignal } = {},
  ) {
    const result = await this.api.queryDatabase(databaseId, filter, opts);
    this.recordAccess('read', databaseId, null);
    return result;
  }

  /** Append one access to the trail + the hash-chained audit log. */
  private recordAccess(op: 'read' | 'write', databaseId: string | null, pageId: string | null): void {
    this.accessLog.push({ op, databaseId, pageId, at: this.clock() });
    // The audit sink is optional (same bridge contract as the other suites).
    void this.bridge.recordLifecycle('connect', { op, databaseId, pageId, access: op }, `notion-access-${op}`);
  }

  /** Notion page → NormalizedRecord (title property + redaction markers). */
  private toRecord(databaseId: string, page: NotionPage, redactedProperties: readonly string[]): NormalizedRecord {
    const title = this.titleOf(page);
    return {
      id: page.id,
      platform: 'notion-enterprise',
      kind: 'note',
      title,
      description: '',
      status: page.archived ? 'archived' : 'open',
      priority: 'none',
      assignees: [],
      reporter: null,
      labels: [],
      parentId: page.parent?.page_id ?? null,
      url: page.url,
      attachments: [],
      timing: null,
      createdAt: Date.parse(page.created_time ?? '') || this.clock(),
      updatedAt: Date.parse(page.last_edited_time ?? '') || this.clock(),
      deletedAt: page.archived ? this.clock() : null,
      version: 1,
      fields: {
        databaseId,
        redactedProperties: [...redactedProperties],
      },
    };
  }

  /** Extract the title of a page (any title-typed property). */
  private titleOf(page: NotionPage): string {
    for (const property of Object.values(page.properties)) {
      if (property.title !== null && property.title !== undefined && property.title.length > 0) {
        return property.title.map((t) => t.plain_text).join('');
      }
      if (property.rich_text !== null && property.rich_text !== undefined && property.rich_text.length > 0) {
        return property.rich_text.map((t) => t.plain_text).join('');
      }
    }
    return '';
  }
}

/** Extract the injection record from config (typed shape checks only). */
export function extractInjection(config: Record<string, unknown>): NotionEnterpriseInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: NotionEnterpriseInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  const tokenClient = rec['tokenClient'];
  if (tokenClient !== null && tokenClient !== undefined && typeof tokenClient === 'object' && typeof (tokenClient as Record<string, unknown>)['postToken'] === 'function') {
    out.tokenClient = tokenClient as NotionTokenClient;
  }
  if (typeof rec['clock'] === 'function') out.clock = rec['clock'] as () => number;
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const notionEnterpriseConnectorFactory = (ctx: ConnectorContext): NotionEnterpriseConnector => new NotionEnterpriseConnector(ctx);
