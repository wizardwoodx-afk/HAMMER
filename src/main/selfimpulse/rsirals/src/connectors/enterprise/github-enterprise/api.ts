/**
 * GitHub App / Enterprise REST + GraphQL API surface (enterprise connector):
 * org repos/teams/members, branch-protection read, Projects v2 GraphQL read,
 * installation listing, and per-installation rate-limit budgeting — every
 * response's x-ratelimit-* headers fold into the budget tracker so callers
 * shed load before GitHub starts 403-ing with x-ratelimit-remaining: 0.
 */
import type { EnterpriseHttpClient } from '../client.js';
import { ConnectorValidationError, ConnectorPlatformError } from '../../core/errors/index.js';
import {
  GitHubBranchProtectionSchema,
  GitHubInstallationSchema,
  GitHubIssueSchema,
  GitHubMemberSchema,
  GitHubProjectV2ItemSchema,
  GitHubProjectV2Schema,
  GitHubRepoSchema,
  GitHubTeamSchema,
  GraphQlResponseSchema,
  parseGitHubPayload,
  type GitHubBranchProtection,
  type GitHubInstallation,
  type GitHubIssue,
  type GitHubMember,
  type GitHubProjectV2,
  type GitHubProjectV2Item,
  type GitHubRepo,
  type GitHubTeam,
} from './schemas.js';

/** Rate-limit budget state for one installation. */
export interface RateBudgetState {
  installationId: number;
  limit: number | null;
  remaining: number | null;
  resetAtMs: number | null;
  /** Local budget = limit × ratio − reserve. */
  localBudget: number | null;
  used: number;
}

/** Options for the API client. */
export interface GitHubClientOptions {
  http: EnterpriseHttpClient;
  apiBase: string;
  rateBudgetRatio: number;
  rateReserve: number;
  clock?: () => number;
}

/**
 * GitHubEnterpriseApi — org + GraphQL surface over the enterprise client.
 * Every response passes `foldRateHeaders` so the per-installation budget
 * stays current; `checkBudget` is the admission gate before heavy calls.
 */
export class GitHubEnterpriseApi {
  private readonly http: EnterpriseHttpClient;
  private readonly rateBudgetRatio: number;
  private readonly rateReserve: number;
  private readonly budgets = new Map<number, RateBudgetState>();

  constructor(opts: GitHubClientOptions) {
    this.http = opts.http;
    this.rateBudgetRatio = opts.rateBudgetRatio;
    this.rateReserve = opts.rateReserve;
  }

  /* ---------------- rate budgeting ---------------- */

  /** Fold x-ratelimit-* headers into the per-installation budget. */
  foldRateHeaders(installationId: number, headers: Readonly<Record<string, string>>): void {
    const limit = headers['x-ratelimit-limit'] !== undefined ? parseInt(headers['x-ratelimit-limit'], 10) : null;
    const remaining = headers['x-ratelimit-remaining'] !== undefined ? parseInt(headers['x-ratelimit-remaining'], 10) : null;
    const reset = headers['x-ratelimit-reset'] !== undefined ? parseInt(headers['x-ratelimit-reset'], 10) : null;
    if (limit === null || !Number.isFinite(limit)) return;
    const state = this.budgets.get(installationId) ?? { installationId, limit: null, remaining: null, resetAtMs: null, localBudget: null, used: 0 };
    state.limit = limit;
    state.remaining = remaining !== null && Number.isFinite(remaining) ? remaining : state.remaining;
    state.resetAtMs = reset !== null && Number.isFinite(reset) ? reset * 1000 : state.resetAtMs;
    state.localBudget = Math.max(0, Math.floor(limit * this.rateBudgetRatio) - this.rateReserve);
    this.budgets.set(installationId, state);
  }

  /** Local admission check: true when the installation is inside its budget. */
  checkBudget(installationId: number): { ok: boolean; detail?: string } {
    const state = this.budgets.get(installationId);
    if (state === undefined || state.localBudget === null) return { ok: true };
    if (state.used >= state.localBudget) {
      return { ok: false, detail: `installation ${installationId} exhausted its local budget (${state.used}/${state.localBudget})` };
    }
    if (state.remaining !== null && state.remaining <= this.rateReserve) {
      return { ok: false, detail: `only ${state.remaining} calls remain upstream (reserve ${this.rateReserve})` };
    }
    return { ok: true };
  }

  /** Count one call against the budget (after a successful request). */
  countCall(installationId: number): void {
    const state = this.budgets.get(installationId);
    if (state !== undefined) state.used++;
  }

  /** Budget snapshot (diagnostics). */
  budgetOf(installationId: number): RateBudgetState | null {
    return this.budgets.get(installationId) ?? null;
  }

  /** Shared request wrapper: budget admission + header folding. */
  private async call<T>(installationId: number, req: { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; query?: Record<string, string | number | undefined>; body?: unknown; bucket: string; signal?: AbortSignal }): Promise<T> {
    const admission = this.checkBudget(installationId);
    if (!admission.ok) {
      throw new ConnectorPlatformError(`github-enterprise rate budget exceeded: ${admission.detail}`, 'github-enterprise', {
        platformCode: 'rate_budget_exceeded',
        retryable: true,
      });
    }
    const res = await this.http.request<unknown>({
      method: req.method,
      path: req.path,
      query: req.query,
      body: req.body,
      signal: req.signal,
      bucket: req.bucket,
    });
    this.foldRateHeaders(installationId, res.headers);
    this.countCall(installationId);
    return res.json as T;
  }

  /* ---------------- installations ---------------- */

  /** List installations of the app (App-JWT-authenticated — via call with
   * the installation id 0 bucket folded under the default). */
  async listInstallations(signal?: AbortSignal): Promise<GitHubInstallation[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/app/installations',
      query: { per_page: 100 },
      signal,
      bucket: 'github:installations',
    });
    if (!Array.isArray(res.json)) {
      throw new ConnectorValidationError('github installation list must be an array', 'github-enterprise', [{ path: 'body', message: 'not an array' }]);
    }
    return res.json.map((i) => parseGitHubPayload(GitHubInstallationSchema, i, 'installation'));
  }

  /* ---------------- org surface ---------------- */

  /** List org repos (installation token, /orgs/{org}/repos). */
  async listOrgRepos(org: string, installationId: number, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<GitHubRepo[]> {
    const raw = await this.call<unknown[]>(installationId, {
      method: 'GET',
      path: `/orgs/${encodeURIComponent(org)}/repos`,
      query: { per_page: opts.limit ?? 100 },
      bucket: 'github:repos',
      signal: opts.signal,
    });
    return raw.map((r) => parseGitHubPayload(GitHubRepoSchema, r, 'repo'));
  }

  /** List org teams. */
  async listOrgTeams(org: string, installationId: number, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<GitHubTeam[]> {
    const raw = await this.call<unknown[]>(installationId, {
      method: 'GET',
      path: `/orgs/${encodeURIComponent(org)}/teams`,
      query: { per_page: opts.limit ?? 100 },
      bucket: 'github:teams',
      signal: opts.signal,
    });
    return raw.map((t) => parseGitHubPayload(GitHubTeamSchema, t, 'team'));
  }

  /** List org members (read-only admin surface). */
  async listOrgMembers(org: string, installationId: number, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<GitHubMember[]> {
    const raw = await this.call<unknown[]>(installationId, {
      method: 'GET',
      path: `/orgs/${encodeURIComponent(org)}/members`,
      query: { per_page: opts.limit ?? 100 },
      bucket: 'github:members',
      signal: opts.signal,
    });
    return raw.map((m) => parseGitHubPayload(GitHubMemberSchema, m, 'member'));
  }

  /** Read branch protection (main branch rules). */
  async getBranchProtection(org: string, repo: string, branch: string, installationId: number, signal?: AbortSignal): Promise<GitHubBranchProtection | null> {
    try {
      const raw = await this.call<unknown>(installationId, {
        method: 'GET',
        path: `/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}/protection`,
        bucket: 'github:branch-protection',
        signal,
      });
      return parseGitHubPayload(GitHubBranchProtectionSchema, raw, 'branch protection');
    } catch (e) {
      // 404 = branch unprotected (GitHub returns 404 rather than null)
      if (e instanceof ConnectorPlatformError && e.status === 404) return null;
      throw e;
    }
  }

  /** List repo issues (open by default). */
  async listRepoIssues(org: string, repo: string, installationId: number, opts: { state?: 'open' | 'closed' | 'all'; limit?: number; signal?: AbortSignal } = {}): Promise<GitHubIssue[]> {
    const raw = await this.call<unknown[]>(installationId, {
      method: 'GET',
      path: `/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/issues`,
      query: { state: opts.state ?? 'open', per_page: opts.limit ?? 50 },
      bucket: 'github:issues',
      signal: opts.signal,
    });
    return raw.map((i) => parseGitHubPayload(GitHubIssueSchema, i, 'issue'));
  }

  /** Create an issue in a repo (the connector's one write surface). */
  async callIssueCreate(
    org: string,
    repo: string,
    installationId: number,
    input: { title: string; body: string; labels: readonly string[] },
    signal?: AbortSignal,
  ): Promise<GitHubIssue> {
    const raw = await this.call<unknown>(installationId, {
      method: 'POST',
      path: `/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/issues`,
      body: { title: input.title, body: input.body, labels: [...input.labels] },
      bucket: 'github:issue.create',
      signal,
    });
    return parseGitHubPayload(GitHubIssueSchema, raw, 'issue create');
  }

  /** Patch an issue (state/title/body — the update + soft-delete surface). */
  async callIssueUpdate(
    org: string,
    repo: string,
    installationId: number,
    issueNumber: number,
    patch: { state?: 'open' | 'closed'; title?: string; body?: string },
    signal?: AbortSignal,
  ): Promise<GitHubIssue> {
    const body: Record<string, unknown> = {};
    if (patch.state !== undefined) body['state'] = patch.state;
    if (patch.title !== undefined) body['title'] = patch.title;
    if (patch.body !== undefined) body['body'] = patch.body;
    const raw = await this.call<unknown>(installationId, {
      method: 'PATCH',
      path: `/repos/${encodeURIComponent(org)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(issueNumber)}`,
      body,
      bucket: 'github:issue.update',
      signal,
    });
    return parseGitHubPayload(GitHubIssueSchema, raw, 'issue update');
  }

  /* ---------------- Projects v2 (GraphQL) ---------------- */

  /** The Projects v2 query (read-only projection of org projects). */
  static projectsV2Query(org: string): string {
    return `query($org: String!) { organization(login: $org) { projectsV2(first: 20) { nodes { id number title closed items(first: 100) { totalCount } url } } } }`;
  }

  /** List Projects v2 of the org via GraphQL. */
  async listProjectsV2(org: string, installationId: number, signal?: AbortSignal): Promise<GitHubProjectV2[]> {
    const query = GitHubEnterpriseApi.projectsV2Query(org);
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: '/graphql',
      body: { query, variables: { org } },
      signal,
      bucket: 'github:graphql',
    });
    const parsed = parseGitHubPayload(GraphQlResponseSchema, res.json, 'graphql response');
    if (parsed.errors !== null && (parsed.errors?.length ?? 0) > 0) {
      throw new ConnectorPlatformError(
        `github-enterprise graphql failed: ${parsed.errors!.map((e) => e.message).join('; ')}`,
        'github-enterprise',
        { platformCode: 'graphql_error' },
      );
    }
    const organization = (parsed.data?.['organization'] ?? null) as { projectsV2?: { nodes?: unknown[] } } | null;
    const nodes = organization?.projectsV2?.nodes ?? [];
    return nodes.map((n) => parseGitHubPayload(GitHubProjectV2Schema, n, 'project v2'));
  }

  /** List the items of one Projects v2 project (GraphQL read). */
  async listProjectV2Items(projectId: string, installationId: number, signal?: AbortSignal): Promise<GitHubProjectV2Item[]> {
    const query = `query($projectId: ID!) { node(id: $projectId) { ... on ProjectV2 { items(first: 100) { nodes { id type content { ... on Issue { __typename number title state url } } } } } } }`;
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: '/graphql',
      body: { query, variables: { projectId } },
      signal,
      bucket: 'github:graphql',
    });
    const parsed = parseGitHubPayload(GraphQlResponseSchema, res.json, 'graphql response');
    if (parsed.errors !== null && (parsed.errors?.length ?? 0) > 0) {
      throw new ConnectorPlatformError(
        `github-enterprise graphql failed: ${parsed.errors!.map((e) => e.message).join('; ')}`,
        'github-enterprise',
        { platformCode: 'graphql_error' },
      );
    }
    const node = (parsed.data?.['node'] ?? null) as { items?: { nodes?: unknown[] } } | null;
    const nodes = node?.items?.nodes ?? [];
    return nodes.map((n) => parseGitHubPayload(GitHubProjectV2ItemSchema, n, 'project item'));
  }
}
