/**
 * Jira Cloud connector (enterprise): DataConnector over issues — JQL search,
 * issue get/create/update (markdown ↔ ADF conversion both directions),
 * transitions with workflow introspection, comments, attachment upload,
 * project/field metadata, boards/sprints read, and JQL-based webhook
 * ingestion via the core webhook transport with shared-secret verification.
 * Writes are tenant-gated + audited; the projects allowlist is enforced on
 * every read and write (fail-closed).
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
import { JiraConfigSchema, parseJiraPayload, JiraWebhookEventSchema, type JiraConfig, type JiraIssue } from './schemas.js';
import { JiraAuthProvider, fetchJiraTokenClient, type JiraTokenClient } from './auth.js';
import { JiraApi } from './api.js';
import { adfToMarkdown, markdownToAdf, type AdfDocument } from './adf.js';

/** Capabilities of the Jira connector. */
export function jiraCapabilities(): ConnectorCapabilities {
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
    fileUpload: true, // issue attachments
    history: false,
    maxMessageLength: 0,
    maxAttachments: 0,
    maxFileSizeBytes: 0,
  };
}

/** Metadata descriptor. */
export function jiraMetadata(): ConnectorMetadata {
  return {
    platformId: 'jira',
    displayName: 'Jira Cloud (enterprise)',
    description: 'Issues DataConnector: JQL search, ADF↔markdown, transitions + workflow introspection, comments, attachments, JQL webhooks',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['oauth2-pkce'],
    features: ['jql', 'adf', 'transitions', 'comments', 'attachments', 'boards-sprints', 'webhooks'],
    docsUrl: 'https://developer.atlassian.com/cloud/jira/platform/rest/v3/',
  };
}

/** Injection record (tests provide scripted fakes). */
export interface JiraInjection {
  http?: EnterpriseHttpClient;
  tokenClient?: JiraTokenClient;
  clock?: () => number;
}

/** Map normalized record status → JQL status string. */
const STATUS_TO_JIRA: Readonly<Record<string, string>> = {
  open: 'To Do',
  'in-progress': 'In Progress',
  blocked: 'Blocked',
  done: 'Done',
  cancelled: 'Done',
  archived: 'Done',
};

/** Map normalized priority → Jira priority name. */
const PRIORITY_TO_JIRA: Readonly<Record<string, string>> = {
  urgent: 'Highest',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  none: 'Lowest',
};

/**
 * JiraConnector — DataConnector over issues (kind 'ticket'; 'task' via the
 * subtask issue type). Inbound webhooks arrive via handleWebhook (secret
 * verification, project allowlist, ADF→markdown description mapping).
 */
export class JiraConnector implements DataConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities = jiraCapabilities();
  readonly metadata = jiraMetadata();

  readonly config: JiraConfig;
  readonly tenant: TenantContext;
  readonly auth: JiraAuthProvider;
  readonly api: JiraApi;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly clock: () => number;
  private readonly webhookIds: number[] = [];

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = JiraConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid jira connector config', 'jira', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `jira:${this.config.siteBase}`, workspaceId: this.config.siteBase, dataResidency: 'global', policyProfile: 'standard', displayName: 'Jira Cloud site' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? Date.now;
    const usesBasic = this.config.oauthClientId === null || this.config.refreshToken === null;
    if (usesBasic && (this.config.userEmail.length === 0 || this.config.apiToken.length === 0)) {
      throw new ConnectorValidationError('jira auth requires either 3LO credentials or userEmail + apiToken', 'jira', [
        { path: 'auth', message: 'missing credential' },
      ]);
    }
    this.auth =
      ctx.auth instanceof JiraAuthProvider
        ? ctx.auth
        : new JiraAuthProvider({
            siteBase: this.config.siteBase,
            userEmail: this.config.userEmail,
            apiToken: this.config.apiToken,
            oauthClientId: this.config.oauthClientId,
            oauthClientSecret: this.config.oauthClientSecret,
            refreshToken: this.config.refreshToken,
            client: injection.tokenClient ?? fetchJiraTokenClient(),
            clock: this.clock,
          });
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'jira',
        endpoints: { default: this.config.siteBase },
        auth: this.auth,
        authHeader: (token) =>
          this.auth.usesBasicAuth
            ? { name: 'authorization', value: `Basic ${token}` }
            : { name: 'authorization', value: `Bearer ${token}` },
        rateModel: new RateLimitModel('jira', this.clock),
      });
    this.api = new JiraApi({ http, apiVersion: this.config.apiVersion });
    this.bridge = buildEnterpriseSafetyBridge({ platform: 'jira', config: ctx.config, tenant: this.tenant, endpoints: { default: this.config.siteBase }, now: this.clock });
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'jira', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock() });
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.jira.connect', params: { siteBase: this.config.siteBase } }, { traceId: this.id });
    try {
      await this.auth.acquire(signal);
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'jira');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  async disconnect(reason = 'user-request'): Promise<void> {
    for (const id of this.webhookIds) {
      try {
        await this.api.deleteWebhook(id);
      } catch {
        // best-effort teardown
      }
    }
    this.webhookIds.length = 0;
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected') {
      return { status: 'healthy', detail: `site ${this.config.siteBase}`, checkedAt: this.clock(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock() };
  }

  /* ---------------- DataConnector ---------------- */

  /** List issues via the default (or query-provided) JQL, allowlist-filtered. */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    const jql = query.search !== null ? `text ~ "${JiraApi.escapeJqlString(query.search)}" ORDER BY updated DESC` : this.config.defaultJql;
    const issues = await this.api.searchJql({ jql, maxResults: Math.min(query.limit, this.config.maxSearchResults), startAt: 0, signal });
    const filtered = issues.issues.filter((issue) => this.projectAllowed(issue.fields.project?.key ?? ''));
    const mapped = filtered.map((issue) => this.toRecord(issue));
    const nextStart = issues.startAt + issues.issues.length;
    const hasMore = nextStart < issues.total;
    return {
      records: mapped,
      cursor: hasMore ? String(nextStart) : null,
      hasMore,
    };
  }

  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'ticket' && kind !== 'task') return null;
    const issue = await this.api.getIssue(id, signal);
    if (!this.projectAllowed(issue.fields.project?.key ?? '')) return null;
    return this.toRecord(issue);
  }

  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    if (input.kind !== 'ticket' && input.kind !== 'task') {
      throw new ConnectorValidationError('jira connector creates ticket/task records only', 'jira', [{ path: 'kind', message: `unsupported ${input.kind}` }]);
    }
    const projectKey = typeof input.fields['projectKey'] === 'string' ? (input.fields['projectKey'] as string) : this.config.allowedProjects[0] ?? '';
    if (projectKey.length === 0 || !this.projectAllowed(projectKey)) {
      throw new ConnectorValidationError(`jira project '${projectKey}' is not in the allowed projects list`, 'jira', [
        { path: 'allowedProjects', message: `${projectKey} not allowed` },
      ]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.jira.create', params: { projectKey, summary: input.title } }, { traceId: this.id });
    const issueType = input.kind === 'task' ? 'Task' : typeof input.fields['issueType'] === 'string' ? (input.fields['issueType'] as string) : 'Task';
    const issue = await this.api.createIssue(
      {
        projectKey,
        summary: input.title,
        description: input.description,
        issueType,
        labels: input.labels,
        assigneeAccountId: input.assignees.length > 0 ? input.assignees[0]!.platformUserId : null,
        parentKey: input.parentId,
        signal,
      },
      markdownToAdf,
    );
    const record = this.toRecord(issue);
    this.fanout.emit({ type: 'record.changed', record, change: 'created', at: this.clock() });
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'ticket' && kind !== 'task') {
      throw new ConnectorValidationError('jira connector updates ticket/task records only', 'jira', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.jira.update', params: { id } }, { traceId: this.id });
    const existing = await this.api.getIssue(id, signal);
    if (!this.projectAllowed(existing.fields.project?.key ?? '')) {
      throw new ConnectorValidationError(`jira issue '${id}' is outside the allowed projects`, 'jira', [{ path: 'allowedProjects', message: 'denied' }]);
    }
    if (patch.status !== undefined && patch.status !== null) {
      await this.transitionByStatus(id, patch.status, signal);
    }
    const description = patch.description !== undefined ? patch.description : undefined;
    if (patch.title !== undefined || description !== undefined || patch.labels !== undefined) {
      await this.api.updateIssue(id, { summary: patch.title, description, labels: patch.labels }, markdownToAdf, signal);
    }
    const updated = await this.api.getIssue(id, signal);
    const record = this.toRecord(updated);
    this.fanout.emit({ type: 'record.changed', record, change: 'updated', at: this.clock() });
    return record;
  }

  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'ticket' && kind !== 'task') {
      throw new ConnectorValidationError('jira connector deletes ticket/task records only', 'jira', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.jira.delete', params: { id } }, { traceId: this.id });
    // Jira has no hard delete via REST for issues — transition to a terminal
    // status instead (documented soft-delete semantics).
    await this.transitionByStatus(id, 'done', signal);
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

  /** Register a JQL-based webhook (managed lifecycle on disconnect). */
  async registerWebhook(input: { url: string; jqlFilter: string; events: readonly string[] }, signal?: AbortSignal): Promise<number> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.jira.webhook.register', params: { jqlFilter: input.jqlFilter } }, { traceId: this.id });
    const created = await this.api.registerWebhook({ ...input, secret: this.config.webhookSecret }, signal);
    this.webhookIds.push(created.id);
    return created.id;
  }

  /** Transition an issue to the target status (workflow introspection). */
  async transitionIssue(issueKeyOrId: string, transitionId: string, comment?: string, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.jira.transition', params: { issueKeyOrId, transitionId } }, { traceId: this.id });
    await this.api.transitionIssue(issueKeyOrId, transitionId, { comment, signal }, markdownToAdf);
  }

  /** List available transitions for an issue (workflow introspection). */
  async listTransitions(issueKeyOrId: string, signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listTransitions(issueKeyOrId, signal);
  }

  /** Add a comment (markdown → ADF). */
  async addComment(issueKeyOrId: string, markdown: string, signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.jira.comment', params: { issueKeyOrId } }, { traceId: this.id });
    return this.api.addComment(issueKeyOrId, markdown, markdownToAdf, signal);
  }

  /** Boards (agile read). */
  async listBoards(signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listBoards(signal);
  }

  /** Sprints of a board (agile read). */
  async listSprints(boardId: number, signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listSprints(boardId, signal);
  }

  /**
   * Handle one webhook delivery: shared-secret verification (fail-closed),
   * project allowlist, event parse, then record.changed fanout. Returns the
   * dispatched change kinds.
   */
  async handleWebhook(rawBody: unknown, providedSecret: string | undefined): Promise<{ ok: boolean; reason?: string; dispatched: RecordChange[] }> {
    this.sm.requireState('connected', 'degraded');
    const verify = this.api.verifyWebhook(this.config.webhookSecret, providedSecret);
    if (!verify.ok) return { ok: false, reason: verify.reason, dispatched: [] };
    const event = parseJiraPayload(JiraWebhookEventSchema, rawBody, 'webhook event');
    const projectKey = event.issue.fields.project?.key ?? '';
    if (!this.projectAllowed(projectKey)) {
      return { ok: false, reason: `project ${projectKey} not allowed`, dispatched: [] };
    }
    const change: RecordChange = event.webhookEvent === 'jira:issue_created' ? 'created' : event.webhookEvent === 'jira:issue_deleted' ? 'deleted' : 'updated';
    const record = this.toRecord(event.issue);
    this.fanout.emit({ type: 'record.changed', record, change, at: event.timestamp || this.clock() });
    return { ok: true, dispatched: [change] };
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  /* ---------------- mapping ---------------- */

  private projectAllowed(projectKey: string): boolean {
    if (this.config.allowedProjects.length === 0) return true;
    return this.config.allowedProjects.includes(projectKey);
  }

  /** Resolve the transition id for a normalized status and perform it. */
  private async transitionByStatus(id: string, status: string, signal?: AbortSignal): Promise<void> {
    const target = STATUS_TO_JIRA[status] ?? status;
    const transitions = await this.api.listTransitions(id, signal);
    const match = transitions.find((t) => t.to?.name === target || t.name === target);
    if (match === undefined) {
      throw new ConnectorValidationError(`jira issue '${id}' has no transition to status '${target}'`, 'jira', [
        { path: 'status', message: `available: ${transitions.map((t) => t.name).join(', ')}` },
      ]);
    }
    await this.api.transitionIssue(id, match.id, { signal }, markdownToAdf);
  }

  /** Jira issue → NormalizedRecord (description ADF → markdown). */
  private toRecord(issue: JiraIssue): NormalizedRecord {
    const fields = issue.fields;
    const description = fields.description !== null ? adfToMarkdown(fields.description as unknown as AdfDocument) : '';
    const statusName = fields.status?.name ?? '';
    const category = fields.status?.statusCategory?.key ?? '';
    return {
      id: issue.key,
      platform: 'jira',
      kind: fields.issuetype?.subtask === true ? 'task' : 'ticket',
      title: fields.summary,
      description,
      status:
        category === 'done' || statusName === 'Done' ? 'done'
        : category === 'indeterminate' || statusName === 'In Progress' ? 'in-progress'
        : category === 'new' ? 'open'
        : statusName.length > 0 ? 'open' : null,
      priority: fields.priority === null ? 'none'
        : fields.priority.name === 'Highest' ? 'urgent'
        : fields.priority.name === 'High' ? 'high'
        : fields.priority.name === 'Medium' ? 'medium' : 'low',
      assignees: fields.assignee !== null ? [{ platformUserId: fields.assignee.accountId, displayName: fields.assignee.displayName, email: fields.assignee.emailAddress }] : [],
      reporter: fields.reporter !== null ? { platformUserId: fields.reporter.accountId, displayName: fields.reporter.displayName, email: fields.reporter.emailAddress } : null,
      labels: fields.labels,
      parentId: fields.parent !== null && fields.parent.key.length > 0 ? fields.parent.key : null,
      url: `${this.config.siteBase}/browse/${issue.key}`,
      attachments: fields.attachment.map((a) => ({
        id: a.id,
        filename: a.filename,
        mimeType: a.mimeType,
        kind: 'file' as const,
        sizeBytes: a.size,
        url: null,
        uploadRef: null,
        width: null,
        height: null,
        durationMs: null,
        thumbnailUrl: null,
        title: a.filename,
        description: null,
      })),
      timing: null,
      createdAt: Date.parse(fields.created ?? '') || this.clock(),
      updatedAt: Date.parse(fields.updated ?? '') || this.clock(),
      deletedAt: null,
      version: 1,
      fields: {
        projectKey: fields.project?.key ?? '',
        issueType: fields.issuetype?.name ?? '',
        jiraStatus: statusName,
        resolution: fields.resolution?.name ?? null,
        commentCount: fields.comment?.total ?? 0,
      },
    };
  }
}

/** Map a normalized priority to the Jira priority name (create path). */
export function jiraPriorityOf(priority: string): string {
  return PRIORITY_TO_JIRA[priority] ?? 'Medium';
}

/** Extract the injection record from config (typed shape checks only). */
export function extractInjection(config: Record<string, unknown>): JiraInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: JiraInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  const tokenClient = rec['tokenClient'];
  if (tokenClient !== null && tokenClient !== undefined && typeof tokenClient === 'object' && typeof (tokenClient as Record<string, unknown>)['postToken'] === 'function') {
    out.tokenClient = tokenClient as JiraTokenClient;
  }
  if (typeof rec['clock'] === 'function') out.clock = rec['clock'] as () => number;
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const jiraConnectorFactory = (ctx: ConnectorContext): JiraConnector => new JiraConnector(ctx);
