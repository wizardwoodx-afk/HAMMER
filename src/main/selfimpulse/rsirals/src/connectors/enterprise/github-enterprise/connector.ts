/**
 * GitHub App / Enterprise connector (enterprise): DataConnector over org
 * issues (kind 'ticket') + project-v2 items (kind 'task') + repos (kind
 * 'file'), App JWT → installation-token auth with expiry refresh, rate-limit
 * budgeting per installation, installation-event webhooks (signature-
 * verified) with credential eviction on uninstall/suspend, and the org read
 * surface (repos/teams/members, branch protection, Projects v2).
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
import { GitHubEnterpriseConfigSchema, type GitHubEnterpriseConfig } from './schemas.js';
import { GitHubAppAuthProvider, fetchGitHubTokenClient, type GitHubTokenClient } from './auth.js';
import { GitHubEnterpriseApi } from './api.js';
import { GitHubWebhookReceiver, type GitHubInboundEvent } from './webhooks.js';
import type { JwtSigner } from '../../core/auth/enterprise.js';

/** Capabilities of the GitHub enterprise connector. */
export function githubEnterpriseCapabilities(): ConnectorCapabilities {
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
export function githubEnterpriseMetadata(): ConnectorMetadata {
  return {
    platformId: 'github-enterprise',
    displayName: 'GitHub App / Enterprise (enterprise)',
    description: 'App JWT → installation tokens, org repos/teams/members, branch protection, Projects v2 GraphQL, rate budgeting, installation webhooks',
    mode: 'enterprise',
    version: '1.0.0',
    authKinds: ['service-account'],
    features: ['app-jwt', 'installation-tokens', 'org-apis', 'projects-v2', 'branch-protection', 'rate-budgeting', 'installation-webhooks'],
    docsUrl: 'https://docs.github.com/en/apps',
  };
}

/** Injection record (tests provide scripted fakes). */
export interface GitHubEnterpriseInjection {
  http?: EnterpriseHttpClient;
  tokenClient?: GitHubTokenClient;
  clock?: () => number;
}

/**
 * GitHubEnterpriseConnector — DataConnector over the org's issues and
 * project items. Auth: App JWT (RS256) minted per call, exchanged for the
 * installation token (auto-refresh 5 min before expiry). Webhooks: the
 * GitHubWebhookReceiver validates + routes; installation deleted/suspend
 * evicts the cached token (fail-closed credential lifecycle).
 */
export class GitHubEnterpriseConnector implements DataConnector {
  readonly id: string;
  readonly mode = 'enterprise' as const;
  readonly capabilities = githubEnterpriseCapabilities();
  readonly metadata = githubEnterpriseMetadata();

  readonly config: GitHubEnterpriseConfig;
  readonly tenant: TenantContext;
  readonly auth: GitHubAppAuthProvider;
  readonly api: GitHubEnterpriseApi;
  readonly webhooks: GitHubWebhookReceiver;

  private readonly fanout: EnterpriseEventFanout;
  private readonly bridge: ConnectorSafetyBridge;
  private readonly sm: ConnectionStateMachine;
  private readonly rateModel: RateLimitModel;
  private readonly clock: () => number;
  private installationId: number | null;

  constructor(ctx: ConnectorContext) {
    this.id = ctx.instanceId;
    const parsed = GitHubEnterpriseConfigSchema.safeParse(ctx.config);
    if (!parsed.success) {
      throw new ConnectorValidationError('invalid github-enterprise connector config', 'github-enterprise', parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })));
    }
    this.config = parsed.data;
    this.tenant =
      parseTenantContext(ctx.config['tenant']) ??
      ({ tenantId: `github:${this.config.org}`, workspaceId: this.config.org, dataResidency: 'global', policyProfile: 'standard', displayName: 'GitHub org' } satisfies TenantContext);
    const injection = extractInjection(ctx.config);
    this.clock = injection.clock ?? Date.now;
    this.installationId = this.config.installationId;
    this.rateModel = new RateLimitModel('github-enterprise', this.clock);
    const signer = extractSigner(ctx.config);
    if (signer === undefined) {
      throw new ConnectorValidationError('github-enterprise requires an RS256 JwtSigner in config (transports.signer)', 'github-enterprise', [
        { path: 'signer', message: 'missing — App JWTs are signed with the app private key' },
      ]);
    }
    this.auth =
      ctx.auth instanceof GitHubAppAuthProvider
        ? ctx.auth
        : new GitHubAppAuthProvider({
            appId: this.config.appId,
            signer,
            apiBase: this.config.apiBase,
            client: injection.tokenClient ?? fetchGitHubTokenClient(),
            clock: this.clock,
            defaultInstallationId: this.installationId,
          });
    const http =
      injection.http ??
      new FetchEnterpriseClient({
        platform: 'github-enterprise',
        endpoints: { default: this.config.apiBase },
        auth: this.auth,
        rateModel: this.rateModel,
      });
    this.api = new GitHubEnterpriseApi({
      http,
      apiBase: this.config.apiBase,
      rateBudgetRatio: this.config.rateBudgetRatio,
      rateReserve: this.config.rateReserve,
      clock: this.clock,
    });
    this.webhooks = new GitHubWebhookReceiver({ webhookSecret: this.config.webhookSecret, now: this.clock });
    this.bridge = buildEnterpriseSafetyBridge({ platform: 'github-enterprise', config: ctx.config, tenant: this.tenant, endpoints: { default: this.config.apiBase }, now: this.clock });
    this.fanout = new EnterpriseEventFanout(ctx);
    this.sm = new ConnectionStateMachine({ platform: 'github-enterprise', onTransition: (event) => this.fanout.emit(event), clock: () => this.clock() });
  }

  /* ---------------- lifecycle ---------------- */

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.sm.current === 'connected') return;
    this.sm.beginConnect();
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.github-enterprise.connect', params: { org: this.config.org, installationId: this.installationId } }, { traceId: this.id });
    try {
      if (this.installationId === null) {
        const installations = await this.api.listInstallations(signal);
        const orgInstallation = installations.find((i) => i.account?.login === this.config.org) ?? installations[0];
        if (orgInstallation === undefined) {
          throw new ConnectorValidationError(`github app has no installation for org '${this.config.org}'`, 'github-enterprise', [
            { path: 'installationId', message: 'none found' },
          ]);
        }
        this.installationId = orgInstallation.id;
        this.auth.setDefaultInstallation(orgInstallation.id);
      }
      await this.auth.acquire(signal);
      this.sm.markConnected();
    } catch (e) {
      const err = toConnectorError(e, 'github-enterprise');
      if (this.sm.current !== 'disconnected') this.sm.disconnect(err.message);
      throw err;
    }
  }

  async disconnect(reason = 'user-request'): Promise<void> {
    if (this.sm.current !== 'disconnected') this.sm.disconnect(reason);
  }

  async health(): Promise<ConnectorHealth> {
    const snap = this.sm.snapshot();
    if (snap.state === 'connected' && this.installationId !== null) {
      const budget = this.api.budgetOf(this.installationId);
      const detail = budget !== null && budget.remaining !== null
        ? `org ${this.config.org}; ${budget.remaining}/${budget.limit ?? '?'} calls remaining (budget ${budget.used}/${budget.localBudget ?? '?'})`
        : `org ${this.config.org}`;
      return { status: 'healthy', detail, checkedAt: this.clock(), connectedForMs: snap.connectedForMs ?? undefined };
    }
    if (snap.state === 'backoff' || snap.state === 'degraded') return { status: 'degraded', detail: snap.lastError ?? snap.state, checkedAt: this.clock() };
    return { status: 'unhealthy', detail: snap.state, checkedAt: this.clock() };
  }

  /* ---------------- DataConnector ---------------- */

  /** List issues across the org's repos (issue kind 'ticket'). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.sm.requireState('connected', 'degraded');
    const installationId = this.requireInstallation();
    const repos = await this.api.listOrgRepos(this.config.org, installationId, { limit: 20, signal });
    const out: NormalizedRecord[] = [];
    const kinds = query.kinds.length > 0 ? query.kinds : (['ticket'] as RecordKind[]);
    outer: for (const repo of repos) {
      if (repo.archived) continue;
      if (kinds.includes('ticket')) {
        const issues = await this.api.listRepoIssues(this.config.org, repo.name, installationId, { state: 'open', limit: Math.min(query.limit, 50), signal });
        for (const issue of issues) {
          out.push(this.issueToRecord(repo.name, issue));
          if (out.length >= query.limit) break outer;
        }
      }
    }
    return { records: out.slice(0, query.limit), cursor: null, hasMore: out.length >= query.limit };
  }

  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'ticket') return null;
    const installationId = this.requireInstallation();
    const [repo, number] = id.split('#');
    if (repo === undefined || number === undefined) return null;
    const issues = await this.api.listRepoIssues(this.config.org, repo, installationId, { state: 'all', limit: 100, signal });
    const issue = issues.find((i) => String(i.number) === number);
    return issue === undefined ? null : this.issueToRecord(repo, issue);
  }

  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    if (input.kind !== 'ticket') {
      throw new ConnectorValidationError('github-enterprise creates ticket (issue) records only', 'github-enterprise', [{ path: 'kind', message: `unsupported ${input.kind}` }]);
    }
    const repo = typeof input.fields['repo'] === 'string' ? (input.fields['repo'] as string) : null;
    if (repo === null) {
      throw new ConnectorValidationError('github-enterprise create requires fields.repo', 'github-enterprise', [{ path: 'fields.repo', message: 'missing' }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.github-enterprise.create', params: { org: this.config.org, repo, title: input.title } }, { traceId: this.id });
    const installationId = this.requireInstallation();
    // POST via the raw client (issue create is the one write surface).
    await this.api.callIssueCreate(this.config.org, repo, installationId, { title: input.title, body: input.description, labels: [...input.labels] }, signal);
    const issues = await this.api.listRepoIssues(this.config.org, repo, installationId, { state: 'all', limit: 100, signal });
    const issue = issues.find((i) => i.title === input.title) ?? issues[0];
    if (issue === undefined) {
      throw new ConnectorValidationError(`github issue creation result not found in ${this.config.org}/${repo}`, 'github-enterprise', [{ path: 'id', message: 'not found' }]);
    }
    const record = this.issueToRecord(repo, issue);
    this.fanout.emit({ type: 'record.changed', record, change: 'created', at: this.clock() });
    return record;
  }

  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'ticket') {
      throw new ConnectorValidationError('github-enterprise updates ticket (issue) records only', 'github-enterprise', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.github-enterprise.update', params: { id } }, { traceId: this.id });
    const existing = await this.getRecord(kind, id, signal);
    if (existing === null) {
      throw new ConnectorValidationError(`github issue '${id}' not found`, 'github-enterprise', [{ path: 'id', message: 'not found' }]);
    }
    const [repo, number] = id.split('#');
    const installationId = this.requireInstallation();
    if (patch.status !== undefined) {
      const state = patch.status === 'done' || patch.status === 'cancelled' || patch.status === 'archived' ? 'closed' : 'open';
      await this.api.callIssueUpdate(this.config.org, repo!, installationId, Number(number), { state }, signal);
    }
    if (patch.title !== undefined || patch.description !== undefined) {
      await this.api.callIssueUpdate(this.config.org, repo!, installationId, Number(number), { title: patch.title, body: patch.description }, signal);
    }
    const updated = await this.getRecord(kind, id, signal);
    if (updated === null) {
      throw new ConnectorValidationError(`github issue '${id}' vanished after update`, 'github-enterprise', [{ path: 'id', message: 'not found' }]);
    }
    this.fanout.emit({ type: 'record.changed', record: updated, change: 'updated', at: this.clock() });
    return updated;
  }

  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.sm.requireState('connected', 'degraded');
    if (kind !== 'ticket') {
      throw new ConnectorValidationError('github-enterprise deletes ticket (issue) records only', 'github-enterprise', [{ path: 'kind', message: `unsupported ${kind}` }]);
    }
    await authorizeTenantAction(this.bridge, this.tenant, { name: 'connector.github-enterprise.delete', params: { id } }, { traceId: this.id });
    // GitHub has no issue delete for apps — close as the documented soft-delete.
    await this.updateRecord(kind, id, { status: 'done' }, signal);
  }

  /** Watch record changes (installation/issues webhooks — see handleWebhook). */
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

  /** Org teams (read). */
  async listTeams(signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listOrgTeams(this.config.org, this.requireInstallation(), { signal });
  }

  /** Org members (read). */
  async listMembers(signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listOrgMembers(this.config.org, this.requireInstallation(), { signal });
  }

  /** Branch protection read (null = unprotected). */
  async branchProtection(repo: string, branch: string, signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.getBranchProtection(this.config.org, repo, branch, this.requireInstallation(), signal);
  }

  /** Projects v2 of the org (GraphQL read). */
  async listProjectsV2(signal?: AbortSignal) {
    this.sm.requireState('connected', 'degraded');
    return this.api.listProjectsV2(this.config.org, this.requireInstallation(), signal);
  }

  /**
   * Handle one webhook delivery: signature verification (fail-closed),
   * routing, credential eviction on installation deleted/suspend, and
   * issue-event → record.changed fanout.
   */
  async handleWebhook(delivery: { event: string; signature: string; rawBody: string; deliveryId: string }): Promise<{ ok: boolean; reason?: string; dispatched: RecordChange[] }> {
    const result = this.webhooks.receive(delivery);
    if (!result.ok || result.event === undefined) {
      return { ok: false, reason: result.reason, dispatched: [] };
    }
    const inbound: GitHubInboundEvent = result.event;
    if (inbound.kind === 'installation') {
      if (inbound.action === 'deleted' || inbound.action === 'suspend') {
        // fail-closed credential lifecycle: drop the installation token cache
        this.auth.dropInstallation(inbound.event.installation.id);
        if (inbound.event.installation.id === this.installationId) {
          this.sm.markDegraded(`installation ${inbound.event.installation.id} ${inbound.action}`);
        }
      }
      return { ok: true, dispatched: [] };
    }
    const change: RecordChange = inbound.action === 'opened' ? 'created' : inbound.action === 'deleted' ? 'deleted' : 'updated';
    const record = this.issueToRecord(
      inbound.event.repository.name,
      { ...inbound.event.issue },
    );
    this.fanout.emit({ type: 'record.changed', record, change, at: this.clock() });
    return { ok: true, dispatched: [change] };
  }

  /** Connection state (tests/diagnostics). */
  get connectionState(): string {
    return this.sm.current;
  }

  /** The active installation id (resolved on connect). */
  get activeInstallationId(): number | null {
    return this.installationId;
  }

  /* ---------------- mapping ---------------- */

  private requireInstallation(): number {
    if (this.installationId === null) {
      throw new ConnectorValidationError('github-enterprise has no installation (call connect() first)', 'github-enterprise', [
        { path: 'installationId', message: 'unset' },
      ]);
    }
    return this.installationId;
  }

  /** GitHub issue → NormalizedRecord (id = `repo#number`). */
  private issueToRecord(repo: string, issue: { id: number; number: number; title: string; body: string | null; state: 'open' | 'closed'; user: { login: string; id: number } | null; labels: Array<{ name: string }>; html_url: string | null; created_at: string | null; updated_at: string | null; closed_at: string | null }): NormalizedRecord {
    return {
      id: `${repo}#${issue.number}`,
      platform: 'github-enterprise',
      kind: 'ticket',
      title: issue.title,
      description: issue.body ?? '',
      status: issue.state === 'closed' ? 'done' : 'open',
      priority: 'none',
      assignees: [],
      reporter: issue.user !== null ? { platformUserId: String(issue.user.id), displayName: issue.user.login, email: null } : null,
      labels: issue.labels.map((l) => l.name),
      parentId: null,
      url: issue.html_url,
      attachments: [],
      timing: null,
      createdAt: Date.parse(issue.created_at ?? '') || this.clock(),
      updatedAt: Date.parse(issue.updated_at ?? '') || this.clock(),
      deletedAt: null,
      version: 1,
      fields: {
        repo,
        number: issue.number,
        githubIssueId: issue.id,
        closedAt: issue.closed_at,
      },
    };
  }
}

/** Extract the RS256 signer from config (shape-checked, never `any`). */
function extractSigner(config: Record<string, unknown>): JwtSigner | undefined {
  const raw = config['signer'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  if (typeof rec['sign'] === 'function' && (rec['algorithm'] === 'RS256' || rec['algorithm'] === 'HS256')) {
    return raw as JwtSigner;
  }
  return undefined;
}

/** Extract the injection record from config (typed shape checks only). */
export function extractInjection(config: Record<string, unknown>): GitHubEnterpriseInjection {
  const raw = config['transports'];
  if (raw === null || raw === undefined || typeof raw !== 'object') return {};
  const rec = raw as Record<string, unknown>;
  const out: GitHubEnterpriseInjection = {};
  const http = rec['http'];
  if (http !== null && http !== undefined && typeof http === 'object' && typeof (http as Record<string, unknown>)['request'] === 'function') {
    out.http = http as EnterpriseHttpClient;
  }
  const tokenClient = rec['tokenClient'];
  if (tokenClient !== null && tokenClient !== undefined && typeof tokenClient === 'object' && typeof (tokenClient as Record<string, unknown>)['post'] === 'function') {
    out.tokenClient = tokenClient as GitHubTokenClient;
  }
  if (typeof rec['clock'] === 'function') out.clock = rec['clock'] as () => number;
  return out;
}

/** Connector factory registered in enterprise/index.ts. */
export const githubEnterpriseConnectorFactory = (ctx: ConnectorContext): GitHubEnterpriseConnector => new GitHubEnterpriseConnector(ctx);
