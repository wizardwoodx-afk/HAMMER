/**
 * GitHub personal connector: implements the core DataConnector port over the
 * REST v3 + GraphQL v4 platform clients — repos/issues/PRs listing with
 * page cursors, issue create/comment/close, PR create/merge, notifications
 * sync (cursor-resumed), issue+code search, check runs/statuses, and inbound
 * webhooks through the core HMAC-verified webhook transport. Destructive
 * actions (issue create/comment/close, PR create/merge, close-as-delete) all
 * pass the safety policy gate (fail-closed).
 */
import { BaseDataConnector, dataOptionsFromConfig, type DataConnectorBaseOptions } from '../data-core/base.js';
import type {
  ConnectorCapabilities,
  ConnectorContext,
  ConnectorMetadata,
  DataConnector,
} from '../../core/ports.js';
import type {
  CreateRecordInput,
  NormalizedRecord,
  RecordKind,
  RecordPage,
  RecordPatch,
  RecordQuery,
} from '../../core/schemas/record.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { OAuth2PkceFlow, type OAuth2ProviderConfig, type OAuthHttpClient } from '../../core/auth/oauth2.js';
import { GithubHttpClient, type GithubPlatformClient, type GraphqlResponse } from './client.js';
import { fetchHttpFetch } from '../data-core/http.js';
import {
  mapGithubIssue,
  mapGithubPullRequest,
  mapGithubRepo,
  mapGithubNotification,
  parseGithubRecordId,
  GITHUB_KINDS,
} from './mappers.js';
import { GithubWebhookReceiver, type GithubWebhookEvent } from './webhooks.js';

/** GitHub connector config. */
export interface GithubConnectorConfig {
  /** Webhook secret (enables the webhook receiver when set). */
  webhookSecret?: string;
  /** Default repo scope for ticket operations ('owner/repo'). */
  defaultRepo?: string;
}

/** Connector options. */
export interface GithubConnectorOptions extends DataConnectorBaseOptions {
  client?: GithubPlatformClient;
}

/** Parse the github config record. */
export function parseGithubConfig(config: Record<string, unknown>): GithubConnectorConfig {
  const webhookSecret = config['webhookSecret'];
  const defaultRepo = config['defaultRepo'];
  return {
    webhookSecret: typeof webhookSecret === 'string' && webhookSecret.length > 0 ? webhookSecret : undefined,
    defaultRepo: typeof defaultRepo === 'string' && defaultRepo.length > 0 ? defaultRepo : undefined,
  };
}

/** Capabilities. */
export function githubCapabilities(): ConnectorCapabilities {
  return {
    sendMessages: false,
    receiveMessages: false,
    typing: false,
    threads: true,
    reactions: false,
    presence: false,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: false,
    mentionLookup: true,
    dataRecords: true,
    fileUpload: false,
    history: true,
    maxMessageLength: 65_536,
    maxAttachments: 0,
    maxFileSizeBytes: 0,
  };
}

/**
 * GithubConnector — the personal GitHub DataConnector.
 */
export class GithubConnector extends BaseDataConnector implements DataConnector {
  readonly capabilities = githubCapabilities();
  readonly metadata: ConnectorMetadata = {
    platformId: 'github',
    displayName: 'GitHub (personal)',
    description: 'Personal GitHub: issues, PRs, notifications, search, checks, webhooks (HMAC verified)',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['oauth2-pkce', 'bot-token'],
    features: ['issues', 'pull-requests', 'notifications', 'search', 'webhooks', 'check-runs', 'graphql'],
    docsUrl: 'https://docs.github.com/en/rest',
  };

  readonly config: GithubConnectorConfig;
  private readonly client: GithubPlatformClient;
  private webhookReceiver: GithubWebhookReceiver | null = null;

  constructor(ctx: ConnectorContext, opts: GithubConnectorOptions = {}) {
    super(ctx, 'github', { ...dataOptionsFromConfig(ctx.config), ...opts });
    this.config = parseGithubConfig(ctx.config);
    this.client = opts.client ?? new GithubHttpClient({ auth: ctx.auth, fetch: fetchHttpFetch, now: () => this.clock.now() });
  }

  /* ---------------- DataConnector: reads ---------------- */

  /**
   * List records by kind: ticket = issues+PRs (repo from config.defaultRepo or
   * query.search 'repo:owner/name'), doc = repos, note = notifications.
   */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    const kinds = query.kinds.length > 0 ? query.kinds : (['ticket'] as RecordKind[]);
    const cursorPage = query.cursor !== null ? Number(query.cursor) || 1 : 1;
    const repoName = this.repoOf(query);
    const out: NormalizedRecord[] = [];
    let nextPage: number | null = null;
    for (const kind of kinds) {
      if (kind === 'ticket') {
        const repo = repoName ?? this.config.defaultRepo;
        if (repo === undefined) {
          throw new ConnectorValidationError('github ticket listing requires a repo (set config.defaultRepo or query.search "repo:owner/name")', 'github', [
            { path: 'search', message: 'expected "repo:owner/name" in the free-text filter' },
          ]);
        }
        const page = await this.client.listIssues(
          repo,
          { state: 'all', page: cursorPage, perPage: query.limit, since: query.updatedSince !== null ? new Date(query.updatedSince).toISOString() : null },
          signal,
        );
        out.push(...page.items.map((i) => mapGithubIssue(i, repo)));
        nextPage = page.nextPage;
      } else if (kind === 'doc') {
        const page = await this.client.listRepos({ page: cursorPage, perPage: query.limit }, signal);
        out.push(...page.items.map((r) => mapGithubRepo(r)));
        nextPage = page.nextPage;
      } else if (kind === 'note') {
        const page = await this.client.listNotifications(
          { all: false, participating: true, page: cursorPage, perPage: query.limit, since: query.updatedSince !== null ? new Date(query.updatedSince).toISOString() : null },
          signal,
        );
        out.push(...page.items.map((n) => mapGithubNotification(n)));
        nextPage = page.nextPage;
      } else {
        throw new ConnectorValidationError(`github does not serve '${kind}' records`, 'github', [
          { path: 'kinds', message: `expected one of ${GITHUB_KINDS.join(', ')}` },
        ]);
      }
    }
    return {
      records: out,
      cursor: nextPage !== null ? String(nextPage) : null,
      hasMore: nextPage !== null,
    };
  }

  /** Fetch one record by its canonical id (issue/pr/repo/notification). */
  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.requireActive();
    const parsed = parseGithubRecordId(id);
    if (parsed === null) return null;
    if (parsed.surface === 'issue' || parsed.surface === 'pr') {
      const issue = await this.client.getIssue(parsed.fullName, parsed.number ?? 0, signal);
      if (issue === null) return null;
      if (parsed.surface === 'pr' && issue.pullRequest === undefined) {
        const pr = await this.client.getPullRequest(parsed.fullName, parsed.number ?? 0, signal);
        return pr === null ? null : mapGithubPullRequest(pr, parsed.fullName);
      }
      return mapGithubIssue(issue, parsed.fullName);
    }
    if (parsed.surface === 'repo') {
      const repo = await this.client.getRepo(parsed.fullName, signal);
      return repo === null ? null : mapGithubRepo(repo);
    }
    // notifications: refresh + filter (no single-fetch endpoint)
    const page = await this.client.listNotifications({ all: true, perPage: 50 }, signal);
    const match = page.items.find((n) => n.id === parsed.fullName);
    return match === undefined ? null : mapGithubNotification(match);
  }

  /* ---------------- DataConnector: writes ---------------- */

  /** createRecord(kind 'ticket') = create an issue or a PR (policy gated). */
  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    if (input.kind !== 'ticket') {
      throw new ConnectorValidationError(
        `github createRecord serves 'ticket' records (requested '${input.kind}')`,
        'github',
        [{ path: 'kind', message: `expected one of ${GITHUB_KINDS.join(', ')}` }],
      );
    }
    const repo = input.parentId ?? this.config.defaultRepo;
    if (repo === undefined) {
      throw new ConnectorValidationError('github createRecord requires a repo in parentId (owner/repo)', 'github', [
        { path: 'parentId', message: 'owner/repo required' },
      ]);
    }
    const fields = (input.fields ?? {}) as Record<string, unknown>;
    const wantsPullRequest = fields['isPullRequest'] === true;
    if (wantsPullRequest) {
      const head = String(fields['head'] ?? '');
      const base = String(fields['base'] ?? 'main');
      if (head.length === 0) {
        throw new ConnectorValidationError('github PR creation requires fields.head (branch name)', 'github', [
          { path: 'fields.head', message: 'source branch required' },
        ]);
      }
      await this.authorize('connector.github.createPullRequest', { repo, title: input.title.slice(0, 200), head, base });
      const pr = await this.client.createPullRequest(repo, { title: input.title, head, base, body: input.description, draft: fields['draft'] === true }, signal);
      const record = mapGithubPullRequest(pr, repo);
      await this.fireRecordChange(record, 'created');
      return record;
    }
    await this.authorize('connector.github.createIssue', {
      repo,
      title: input.title.slice(0, 200),
      labels: input.labels,
      assignees: input.assignees.map((a) => a.platformUserId),
    });
    const issue = await this.client.createIssue(
      repo,
      { title: input.title, body: input.description, labels: [...input.labels], assignees: input.assignees.map((a) => a.platformUserId) },
      signal,
    );
    const record = mapGithubIssue(issue, repo);
    await this.fireRecordChange(record, 'created');
    return record;
  }

  /**
   * updateRecord — fieldPatch: { state?: 'open'|'closed', comment?: string,
   * labels?: string[], title?, mergeMethod?: 'merge'|'squash'|'rebase' }.
   * PR merges route through the policy gate explicitly.
   */
  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    if (kind !== 'ticket') {
      throw new ConnectorValidationError(`github updateRecord serves 'ticket' records`, 'github', [
        { path: 'kind', message: 'ticket expected' },
      ]);
    }
    const parsed = parseGithubRecordId(id);
    if (parsed === null || parsed.number === null) {
      throw new ConnectorValidationError(`unrecognized github record id '${id}'`, 'github', [
        { path: 'id', message: 'expected issue/<owner/repo>/<n> or pr/<owner/repo>/<n>' },
      ]);
    }
    const fp = patch.fieldPatch ?? {};
    if (typeof fp['comment'] === 'string') {
      await this.authorize('connector.github.createIssueComment', { id, repo: parsed.fullName, number: parsed.number, bytes: (fp['comment'] as string).length });
      await this.client.createIssueComment(parsed.fullName, parsed.number, fp['comment'], signal);
    }
    if (fp['merge'] === true) {
      await this.authorize('connector.github.mergePullRequest', { id, repo: parsed.fullName, number: parsed.number, method: String(fp['mergeMethod'] ?? 'merge') });
      await this.client.mergePullRequest(parsed.fullName, parsed.number, { mergeMethod: fp['mergeMethod'] === 'squash' || fp['mergeMethod'] === 'rebase' ? fp['mergeMethod'] : 'merge' }, signal);
    }
    const statePatch: { state?: 'open' | 'closed' } = {};
    if (fp['state'] === 'open' || fp['state'] === 'closed') statePatch.state = fp['state'];
    if (patch.title !== undefined || statePatch.state !== undefined || Array.isArray(fp['labels'])) {
      await this.authorize('connector.github.patchIssue', {
        id,
        repo: parsed.fullName,
        number: parsed.number,
        fields: [...(patch.title !== undefined ? ['title'] : []), ...(statePatch.state !== undefined ? ['state'] : []), ...(Array.isArray(fp['labels']) ? ['labels'] : [])],
      });
    }
    const updated = await this.client.patchIssue(
      parsed.fullName,
      parsed.number,
      {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(statePatch.state !== undefined ? statePatch : {}),
        ...(Array.isArray(fp['labels']) ? { labels: (fp['labels'] as unknown[]).map(String) } : {}),
      },
      signal,
    );
    const record = mapGithubIssue(updated, parsed.fullName);
    await this.fireRecordChange(record, 'updated');
    return record;
  }

  /**
   * deleteRecord — GitHub issues cannot be deleted via the API; the connector
   * policy-gates and then CLOSES the issue (documented soft-delete mapping).
   */
  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.requireActive();
    await this.authorize('connector.github.deleteRecord', { id, mapping: 'close (issues are undeletable via the API)' });
    const parsed = parseGithubRecordId(id);
    if (parsed === null || parsed.number === null) {
      throw new ConnectorValidationError(`unrecognized github record id '${id}'`, 'github', [
        { path: 'id', message: 'expected issue/<owner/repo>/<n> or pr/<owner/repo>/<n>' },
      ]);
    }
    const closed = await this.client.patchIssue(parsed.fullName, parsed.number, { state: 'closed' }, signal);
    const record = mapGithubIssue(closed, parsed.fullName);
    await this.fireRecordChange({ ...record, deletedAt: this.clock.now() }, 'deleted');
  }

  /* ---------------- GitHub-specific surface ---------------- */

  /** List review comments on a PR. */
  async listReviewComments(fullName: string, number: number, signal?: AbortSignal): Promise<ReturnType<GithubPlatformClient['listReviewComments']>> {
    this.requireActive();
    return this.client.listReviewComments(fullName, number, signal);
  }

  /** Read check runs for a commit. */
  async listCheckRuns(fullName: string, sha: string, signal?: AbortSignal): Promise<ReturnType<GithubPlatformClient['listCheckRuns']>> {
    this.requireActive();
    return this.client.listCheckRuns(fullName, sha, signal);
  }

  /** Read the combined status for a commit. */
  async getCombinedStatus(fullName: string, sha: string, signal?: AbortSignal): Promise<ReturnType<GithubPlatformClient['getCombinedStatus']>> {
    this.requireActive();
    return this.client.getCombinedStatus(fullName, sha, signal);
  }

  /** Search issues with GitHub's query syntax. */
  async searchIssues(q: string, signal?: AbortSignal): Promise<ReturnType<GithubPlatformClient['searchIssues']>> {
    this.requireActive();
    return this.client.searchIssues({ q }, signal);
  }

  /** Search code. */
  async searchCode(q: string, signal?: AbortSignal): Promise<ReturnType<GithubPlatformClient['searchCode']>> {
    this.requireActive();
    return this.client.searchCode({ q }, signal);
  }

  /** Run a GraphQL v4 query (behind the platform port). */
  async graphql<T>(query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<GraphqlResponse<T>> {
    this.requireActive();
    return this.client.graphql<T>(query, variables, signal);
  }

  /** Process one inbound webhook delivery (HMAC verified; fails closed). */
  receiveWebhook(delivery: { headers: Readonly<Record<string, string>>; body: string }): boolean {
    this.requireActive();
    const receiver = this.ensureWebhookReceiver();
    return receiver.receive(delivery).ok;
  }

  /** The webhook receiver (tests). */
  webhookStats(): { accepted: number; rejected: number; lastRejection: string | null } | null {
    return this.webhookReceiver?.stats() ?? null;
  }

  /* ---------------- lifecycle + sync ---------------- */

  /** Probe: authenticated user fetch. */
  protected async probe(signal?: AbortSignal): Promise<void> {
    await this.client.getAuthenticatedUser(signal);
  }

  /** Incremental sync via notifications (cursor = last seen timestamp). */
  protected async runSync(signal?: AbortSignal): Promise<string | null> {
    const cursor = await this.tracker.current();
    const since = cursor !== null ? new Date(Number(cursor)).toISOString() : null;
    const page = await this.client.listNotifications({ all: true, since, perPage: 50 }, signal);
    for (const notification of page.items) {
      const record = mapGithubNotification(notification);
      await this.fireRecordChange(record, 'updated');
    }
    return page.items.length > 0 ? String(this.clock.now()) : null;
  }

  /** Lazily build the webhook receiver; validated events map to record changes. */
  private ensureWebhookReceiver(): GithubWebhookReceiver {
    if (this.webhookReceiver !== null) return this.webhookReceiver;
    const secret = this.config.webhookSecret ?? '';
    this.webhookReceiver = new GithubWebhookReceiver({
      secret,
      onEvent: (event, delivery) => {
        void this.handleWebhookEvent(event, delivery.at).catch(() => undefined);
      },
    });
    return this.webhookReceiver;
  }

  /** Map a validated webhook event onto record changes. */
  private async handleWebhookEvent(event: GithubWebhookEvent, at: number): Promise<void> {
    switch (event.kind) {
      case 'issues': {
        const record = mapGithubIssue(event.issue, event.repoFullName);
        await this.fireRecordChange(record, event.action === 'closed' ? 'updated' : event.action === 'opened' ? 'created' : 'updated', at);
        return;
      }
      case 'pull_request': {
        const record = mapGithubPullRequest(event.pullRequest, event.repoFullName);
        await this.fireRecordChange(record, event.action === 'opened' ? 'created' : 'updated', at);
        return;
      }
      default:
        // push/ping/issue_comment carry no ticket-level envelope here
        return;
    }
  }

  /** Resolve the repo scope for ticket listings. */
  private repoOf(query: RecordQuery): string | null {
    if (query.search !== null) {
      const m = /repo:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/.exec(query.search);
      if (m !== null) return m[1]!;
    }
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* OAuth2 wiring                                                       */
/* ------------------------------------------------------------------ */

/** Standard GitHub personal scopes. */
export const GITHUB_SCOPES: readonly string[] = ['repo', 'read:user', 'notifications', 'read:org'];

/** Build the OAuth2+PKCE flow for GitHub. */
export function githubOAuthFlow(config: {
  clientId: string;
  redirectUri: string;
  scopes?: readonly string[];
  prompt: (url: string) => void;
  http: OAuthHttpClient;
  now?: () => number;
}): OAuth2PkceFlow {
  const provider: OAuth2ProviderConfig = {
    platformId: 'github',
    clientId: config.clientId,
    authorizationEndpoint: 'https://github.com/login/oauth/authorize',
    tokenEndpoint: 'https://github.com/login/oauth/access_token',
    redirectUri: config.redirectUri,
    scopes: config.scopes ?? GITHUB_SCOPES,
  };
  return new OAuth2PkceFlow(provider, ({ url }) => config.prompt(url), config.now ?? Date.now);
}

/** Convenience: repo record id export for consumers. */
export { issueRecordId, prRecordId } from './mappers.js';
export type { GithubRepo } from './client.js';
