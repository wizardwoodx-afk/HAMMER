/**
 * GitHub personal platform client: REST v3 (repos, issues, PRs, comments,
 * labels, notifications, check runs/statuses) + GraphQL v4 (a typed query
 * port with operation naming) behind the `GithubPlatformClient` port. The
 * fetch implementation rides data-core's RestJsonClient against
 * api.github.com with the platform's rate-limit style folded into the model.
 */
import { RestJsonClient, requireJson, fetchHttpFetch, type HttpFetch } from '../data-core/http.js';
import type { AuthProvider } from '../../core/ports.js';

/** A repository. */
export interface GithubRepo {
  id: number;
  name: string;
  fullName: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  language: string | null;
  stars: number;
  forks: number;
  openIssues: number;
  htmlUrl: string;
  cloneUrl: string;
  owner: { login: string; avatarUrl: string | null };
  updatedAt: string | null;
  pushedAt: string | null;
}

/** An issue or PR user. */
export interface GithubUser {
  login: string;
  avatarUrl: string | null;
  htmlUrl: string | null;
}

/** An issue label. */
export interface GithubLabel {
  name: string;
  color: string;
  description: string | null;
}

/** An issue (also used for PRs' issue-side data). */
export interface GithubIssue {
  id: number;
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  locked: boolean;
  labels: GithubLabel[];
  assignees: GithubUser[];
  user: GithubUser | null;
  htmlUrl: string;
  comments: number;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  /** Present when the issue is a pull request stub. */
  pullRequest?: { url: string; htmlUrl: string; mergedAt: string | null };
}

/** A pull request. */
export interface GithubPullRequest {
  id: number;
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  draft: boolean;
  merged: boolean;
  mergeable: boolean | null;
  user: GithubUser | null;
  head: { ref: string; sha: string; repoFullName: string | null };
  base: { ref: string; sha: string; repoFullName: string | null };
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  requestedReviewers: GithubUser[];
}

/** An issue comment. */
export interface GithubComment {
  id: number;
  body: string;
  user: GithubUser | null;
  htmlUrl: string;
  createdAt: string;
  updatedAt: string;
}

/** A review comment on a PR diff. */
export interface GithubReviewComment extends GithubComment {
  path: string;
  diffHunk: string;
  inReplyToId: number | null;
}

/** A notification (inbox thread). */
export interface GithubNotification {
  id: string;
  reason: string;
  unread: boolean;
  updatedAt: string;
  lastReadAt: string | null;
  subject: { title: string; url: string; latestCommentUrl: string | null; type: string };
  repository: { fullName: string; htmlUrl: string };
}

/** A check run on a commit. */
export interface GithubCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  htmlUrl: string | null;
  app: { name: string } | null;
}

/** A legacy commit status. */
export interface GithubStatus {
  state: 'error' | 'failure' | 'pending' | 'success';
  context: string;
  description: string | null;
  targetUrl: string | null;
  updatedAt: string;
}

/** One page of a paginated list response. */
export interface GithubPage<T> {
  items: T[];
  /** GitHub pagination: page number for the next request (null = done). */
  nextPage: number | null;
}

/** Search results. */
export interface GithubSearchResults<T> {
  items: T[];
  totalCount: number;
  incomplete: boolean;
}

/** GraphQL response envelope. */
export interface GraphqlResponse<T> {
  data: T | null;
  errors?: Array<{ message: string; type?: string }>;
}

/**
 * The GitHub platform port. REST methods take `owner/repo` full names; the
 * GraphQL method takes a query string + variables (GitHub's public schema).
 */
export interface GithubPlatformClient {
  /** GET /user — liveness probe. */
  getAuthenticatedUser(signal?: AbortSignal): Promise<{ login: string; name: string | null; avatarUrl: string | null }>;
  /** GET /user/repos (page-scoped). */
  listRepos(opts: { page?: number; perPage?: number; visibility?: 'all' | 'public' | 'private'; sort?: string }, signal?: AbortSignal): Promise<GithubPage<GithubRepo>>;
  /** GET /repos/{owner}/{repo}. */
  getRepo(fullName: string, signal?: AbortSignal): Promise<GithubRepo | null>;
  /** GET /repos/{owner}/{repo}/issues (issues + PR stubs). */
  listIssues(fullName: string, opts: { state?: 'open' | 'closed' | 'all'; page?: number; perPage?: number; labels?: string; since?: string | null }, signal?: AbortSignal): Promise<GithubPage<GithubIssue>>;
  /** GET /repos/{owner}/{repo}/issues/{n}. */
  getIssue(fullName: string, number: number, signal?: AbortSignal): Promise<GithubIssue | null>;
  /** POST /repos/{owner}/{repo}/issues. */
  createIssue(fullName: string, input: { title: string; body?: string; labels?: string[]; assignees?: string[] }, signal?: AbortSignal): Promise<GithubIssue>;
  /** PATCH /repos/{owner}/{repo}/issues/{n} (state, title, labels). */
  patchIssue(fullName: string, number: number, patch: { state?: 'open' | 'closed'; title?: string; labels?: string[]; body?: string }, signal?: AbortSignal): Promise<GithubIssue>;
  /** POST /repos/{owner}/{repo}/issues/{n}/comments. */
  createIssueComment(fullName: string, number: number, body: string, signal?: AbortSignal): Promise<GithubComment>;
  /** GET /repos/{owner}/{repo}/issues/{n}/comments. */
  listIssueComments(fullName: string, number: number, signal?: AbortSignal): Promise<GithubComment[]>;
  /** GET /repos/{owner}/{repo}/labels. */
  listLabels(fullName: string, signal?: AbortSignal): Promise<GithubLabel[]>;
  /** GET /repos/{owner}/{repo}/pulls (list PRs). */
  listPullRequests(fullName: string, opts: { state?: 'open' | 'closed' | 'all'; page?: number; perPage?: number }, signal?: AbortSignal): Promise<GithubPage<GithubPullRequest>>;
  /** GET /repos/{owner}/{repo}/pulls/{n}. */
  getPullRequest(fullName: string, number: number, signal?: AbortSignal): Promise<GithubPullRequest | null>;
  /** POST /repos/{owner}/{repo}/pulls. */
  createPullRequest(fullName: string, input: { title: string; head: string; base: string; body?: string; draft?: boolean }, signal?: AbortSignal): Promise<GithubPullRequest>;
  /** GET /repos/{owner}/{repo}/pulls/{n}/comments (review comments). */
  listReviewComments(fullName: string, number: number, signal?: AbortSignal): Promise<GithubReviewComment[]>;
  /** PUT /repos/{owner}/{repo}/pulls/{n}/merge. */
  mergePullRequest(fullName: string, number: number, input: { mergeMethod?: 'merge' | 'squash' | 'rebase'; commitTitle?: string }, signal?: AbortSignal): Promise<{ merged: boolean; sha: string | null }>;
  /** GET /notifications. */
  listNotifications(opts: { all?: boolean; participating?: boolean; since?: string | null; page?: number; perPage?: number }, signal?: AbortSignal): Promise<GithubPage<GithubNotification>>;
  /** GET /search/issues. */
  searchIssues(opts: { q: string; page?: number; perPage?: number; sort?: string; order?: 'asc' | 'desc' }, signal?: AbortSignal): Promise<GithubSearchResults<GithubIssue>>;
  /** GET /search/code. */
  searchCode(opts: { q: string; page?: number; perPage?: number }, signal?: AbortSignal): Promise<GithubSearchResults<{ name: string; path: string; htmlUrl: string; repositoryFullName: string }>>;
  /** GET /repos/{owner}/{repo}/commits/{sha}/check-runs. */
  listCheckRuns(fullName: string, sha: string, signal?: AbortSignal): Promise<GithubCheckRun[]>;
  /** GET /repos/{owner}/{repo}/commits/{sha}/status (combined). */
  getCombinedStatus(fullName: string, sha: string, signal?: AbortSignal): Promise<{ state: GithubStatus['state']; statuses: GithubStatus[] }>;
  /** POST /graphql (GitHub GraphQL v4). */
  graphql<T>(query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<GraphqlResponse<T>>;
}

/** Client options. */
export interface GithubClientOptions {
  auth: AuthProvider;
  fetch?: HttpFetch;
  baseUrl?: string;
  now?: () => number;
}

/** Fetch-based GitHub client (REST v3 + GraphQL v4). */
export class GithubHttpClient implements GithubPlatformClient {
  private readonly rest: RestJsonClient;
  private readonly gql: RestJsonClient;

  constructor(opts: GithubClientOptions) {
    const baseUrl = opts.baseUrl ?? 'https://api.github.com';
    this.rest = new RestJsonClient({
      platform: 'github',
      baseUrl,
      auth: opts.auth,
      fetch: opts.fetch ?? fetchHttpFetch,
      now: opts.now,
      defaultHeaders: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    this.gql = new RestJsonClient({
      platform: 'github',
      baseUrl,
      auth: opts.auth,
      fetch: opts.fetch ?? fetchHttpFetch,
      now: opts.now,
      defaultHeaders: { accept: 'application/vnd.github+json' },
    });
  }

  /** Rate-limit model. */
  get limits(): RestJsonClient['limits'] {
    return this.rest.limits;
  }

  async getAuthenticatedUser(signal?: AbortSignal): Promise<{ login: string; name: string | null; avatarUrl: string | null }> {
    const res = await this.rest.req({ path: '/user', signal }, signal);
    const json = requireJson(res, 'github', 'getAuthenticatedUser');
    return {
      login: String(json['login'] ?? ''),
      name: typeof json['name'] === 'string' ? (json['name'] as string) : null,
      avatarUrl: typeof json['avatar_url'] === 'string' ? (json['avatar_url'] as string) : null,
    };
  }

  async listRepos(opts: { page?: number; perPage?: number; visibility?: 'all' | 'public' | 'private'; sort?: string }, signal?: AbortSignal): Promise<GithubPage<GithubRepo>> {
    const page = opts.page ?? 1;
    const perPage = opts.perPage ?? 30;
    const res = await this.rest.req({
      path: '/user/repos',
      query: { page, per_page: perPage, visibility: opts.visibility ?? 'all', sort: opts.sort ?? 'updated' },
      signal,
    }, signal);
    const items = res.json;
    if (!Array.isArray(items)) return { items: [], nextPage: null };
    return {
      items: (items as Array<Record<string, unknown>>).map(parseRepo),
      nextPage: (items as unknown[]).length === perPage ? page + 1 : null,
    };
  }

  async getRepo(fullName: string, signal?: AbortSignal): Promise<GithubRepo | null> {
    const res = await this.rest.req({ path: `/repos/${fullName}`, signal, allowStatuses: [404] }, signal);
    if (res.status === 404) return null;
    return parseRepo(requireJson(res, 'github', 'getRepo'));
  }

  async listIssues(fullName: string, opts: { state?: 'open' | 'closed' | 'all'; page?: number; perPage?: number; labels?: string; since?: string | null }, signal?: AbortSignal): Promise<GithubPage<GithubIssue>> {
    const page = opts.page ?? 1;
    const perPage = opts.perPage ?? 30;
    const res = await this.rest.req({
      path: `/repos/${fullName}/issues`,
      query: { state: opts.state ?? 'all', page, per_page: perPage, labels: opts.labels, since: opts.since ?? undefined },
      signal,
    }, signal);
    const items = res.json;
    if (!Array.isArray(items)) return { items: [], nextPage: null };
    return {
      items: (items as Array<Record<string, unknown>>).map(parseIssue),
      nextPage: (items as unknown[]).length === perPage ? page + 1 : null,
    };
  }

  async getIssue(fullName: string, number: number, signal?: AbortSignal): Promise<GithubIssue | null> {
    const res = await this.rest.req({ path: `/repos/${fullName}/issues/${number}`, signal, allowStatuses: [404] }, signal);
    if (res.status === 404) return null;
    return parseIssue(requireJson(res, 'github', 'getIssue'));
  }

  async createIssue(fullName: string, input: { title: string; body?: string; labels?: string[]; assignees?: string[] }, signal?: AbortSignal): Promise<GithubIssue> {
    const res = await this.rest.req({
      method: 'POST',
      path: `/repos/${fullName}/issues`,
      json: { title: input.title, body: input.body, labels: input.labels ?? [], assignees: input.assignees ?? [] },
      signal,
    }, signal);
    return parseIssue(requireJson(res, 'github', 'createIssue'));
  }

  async patchIssue(fullName: string, number: number, patch: { state?: 'open' | 'closed'; title?: string; labels?: string[]; body?: string }, signal?: AbortSignal): Promise<GithubIssue> {
    const res = await this.rest.req({
      method: 'PATCH',
      path: `/repos/${fullName}/issues/${number}`,
      json: {
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.body !== undefined ? { body: patch.body } : {}),
        ...(patch.labels !== undefined ? { labels: patch.labels } : {}),
      },
      signal,
    }, signal);
    return parseIssue(requireJson(res, 'github', 'patchIssue'));
  }

  async createIssueComment(fullName: string, number: number, body: string, signal?: AbortSignal): Promise<GithubComment> {
    const res = await this.rest.req({
      method: 'POST',
      path: `/repos/${fullName}/issues/${number}/comments`,
      json: { body },
      signal,
    }, signal);
    return parseComment(requireJson(res, 'github', 'createIssueComment'));
  }

  async listIssueComments(fullName: string, number: number, signal?: AbortSignal): Promise<GithubComment[]> {
    const res = await this.rest.req({ path: `/repos/${fullName}/issues/${number}/comments`, signal }, signal);
    const items = res.json;
    if (!Array.isArray(items)) return [];
    return (items as Array<Record<string, unknown>>).map(parseComment);
  }

  async listLabels(fullName: string, signal?: AbortSignal): Promise<GithubLabel[]> {
    const res = await this.rest.req({ path: `/repos/${fullName}/labels`, signal }, signal);
    const items = res.json;
    if (!Array.isArray(items)) return [];
    return (items as Array<Record<string, unknown>>).map((l) => ({
      name: String(l['name'] ?? ''),
      color: String(l['color'] ?? ''),
      description: typeof l['description'] === 'string' ? (l['description'] as string) : null,
    }));
  }

  async listPullRequests(fullName: string, opts: { state?: 'open' | 'closed' | 'all'; page?: number; perPage?: number }, signal?: AbortSignal): Promise<GithubPage<GithubPullRequest>> {
    const page = opts.page ?? 1;
    const perPage = opts.perPage ?? 30;
    const res = await this.rest.req({
      path: `/repos/${fullName}/pulls`,
      query: { state: opts.state ?? 'all', page, per_page: perPage },
      signal,
    }, signal);
    const items = res.json;
    if (!Array.isArray(items)) return { items: [], nextPage: null };
    return {
      items: (items as Array<Record<string, unknown>>).map(parsePullRequest),
      nextPage: (items as unknown[]).length === perPage ? page + 1 : null,
    };
  }

  async getPullRequest(fullName: string, number: number, signal?: AbortSignal): Promise<GithubPullRequest | null> {
    const res = await this.rest.req({ path: `/repos/${fullName}/pulls/${number}`, signal, allowStatuses: [404] }, signal);
    if (res.status === 404) return null;
    return parsePullRequest(requireJson(res, 'github', 'getPullRequest'));
  }

  async createPullRequest(fullName: string, input: { title: string; head: string; base: string; body?: string; draft?: boolean }, signal?: AbortSignal): Promise<GithubPullRequest> {
    const res = await this.rest.req({
      method: 'POST',
      path: `/repos/${fullName}/pulls`,
      json: { title: input.title, head: input.head, base: input.base, body: input.body, draft: input.draft },
      signal,
    }, signal);
    return parsePullRequest(requireJson(res, 'github', 'createPullRequest'));
  }

  async listReviewComments(fullName: string, number: number, signal?: AbortSignal): Promise<GithubReviewComment[]> {
    const res = await this.rest.req({ path: `/repos/${fullName}/pulls/${number}/comments`, signal }, signal);
    const items = res.json;
    if (!Array.isArray(items)) return [];
    return (items as Array<Record<string, unknown>>).map((raw) => ({
      ...parseComment(raw),
      path: String(raw['path'] ?? ''),
      diffHunk: String(raw['diff_hunk'] ?? ''),
      inReplyToId: raw['in_reply_to_id'] !== undefined ? Number(raw['in_reply_to_id']) : null,
    }));
  }

  async mergePullRequest(fullName: string, number: number, input: { mergeMethod?: 'merge' | 'squash' | 'rebase'; commitTitle?: string }, signal?: AbortSignal): Promise<{ merged: boolean; sha: string | null }> {
    const res = await this.rest.req({
      method: 'PUT',
      path: `/repos/${fullName}/pulls/${number}/merge`,
      json: { merge_method: input.mergeMethod ?? 'merge', commit_title: input.commitTitle },
      signal,
    }, signal);
    const json = requireJson(res, 'github', 'mergePullRequest');
    return { merged: json['merged'] === true, sha: typeof json['sha'] === 'string' ? (json['sha'] as string) : null };
  }

  async listNotifications(opts: { all?: boolean; participating?: boolean; since?: string | null; page?: number; perPage?: number }, signal?: AbortSignal): Promise<GithubPage<GithubNotification>> {
    const page = opts.page ?? 1;
    const perPage = opts.perPage ?? 30;
    const res = await this.rest.req({
      path: '/notifications',
      query: { all: opts.all, participating: opts.participating, since: opts.since ?? undefined, page, per_page: perPage },
      signal,
    }, signal);
    const items = res.json;
    if (!Array.isArray(items)) return { items: [], nextPage: null };
    return {
      items: (items as Array<Record<string, unknown>>).map(parseNotification),
      nextPage: (items as unknown[]).length === perPage ? page + 1 : null,
    };
  }

  async searchIssues(opts: { q: string; page?: number; perPage?: number; sort?: string; order?: 'asc' | 'desc' }, signal?: AbortSignal): Promise<GithubSearchResults<GithubIssue>> {
    const res = await this.rest.req({
      path: '/search/issues',
      query: { q: opts.q, page: opts.page ?? 1, per_page: opts.perPage ?? 30, sort: opts.sort, order: opts.order },
      signal,
    }, signal);
    return parseSearch(res.json, parseIssue);
  }

  async searchCode(opts: { q: string; page?: number; perPage?: number }, signal?: AbortSignal): Promise<GithubSearchResults<{ name: string; path: string; htmlUrl: string; repositoryFullName: string }>> {
    const res = await this.rest.req({
      path: '/search/code',
      query: { q: opts.q, page: opts.page ?? 1, per_page: opts.perPage ?? 30 },
      signal,
    }, signal);
    return parseSearch(res.json, (raw) => {
      const repo = (raw['repository'] ?? {}) as Record<string, unknown>;
      return {
        name: String(raw['name'] ?? ''),
        path: String(raw['path'] ?? ''),
        htmlUrl: String(raw['html_url'] ?? ''),
        repositoryFullName: String(repo['full_name'] ?? ''),
      };
    });
  }

  async listCheckRuns(fullName: string, sha: string, signal?: AbortSignal): Promise<GithubCheckRun[]> {
    const res = await this.rest.req({
      path: `/repos/${fullName}/commits/${sha}/check-runs`,
      headers: { accept: 'application/vnd.github.v3+json' },
      signal,
    }, signal);
    const json = requireJson(res, 'github', 'listCheckRuns');
    const runs = (json['check_runs'] ?? []) as Array<Record<string, unknown>>;
    return runs.map((raw) => {
      const app = raw['app'] as Record<string, unknown> | null;
      return {
        id: Number(raw['id'] ?? 0),
        name: String(raw['name'] ?? ''),
        status: String(raw['status'] ?? ''),
        conclusion: typeof raw['conclusion'] === 'string' ? (raw['conclusion'] as string) : null,
        startedAt: typeof raw['started_at'] === 'string' ? (raw['started_at'] as string) : null,
        completedAt: typeof raw['completed_at'] === 'string' ? (raw['completed_at'] as string) : null,
        htmlUrl: typeof raw['html_url'] === 'string' ? (raw['html_url'] as string) : null,
        app: app !== null && typeof app === 'object' ? { name: String(app['name'] ?? '') } : null,
      };
    });
  }

  async getCombinedStatus(fullName: string, sha: string, signal?: AbortSignal): Promise<{ state: GithubStatus['state']; statuses: GithubStatus[] }> {
    const res = await this.rest.req({ path: `/repos/${fullName}/commits/${sha}/status`, signal }, signal);
    const json = requireJson(res, 'github', 'getCombinedStatus');
    const statuses = Array.isArray(json['statuses']) ? (json['statuses'] as Array<Record<string, unknown>>) : [];
    const state = String(json['state'] ?? 'pending');
    return {
      state: state === 'success' || state === 'failure' || state === 'error' ? state : 'pending',
      statuses: statuses.map((s) => ({
        state: normalizeStatusState(String(s['state'] ?? 'pending')),
        context: String(s['context'] ?? ''),
        description: typeof s['description'] === 'string' ? (s['description'] as string) : null,
        targetUrl: typeof s['target_url'] === 'string' ? (s['target_url'] as string) : null,
        updatedAt: String(s['updated_at'] ?? ''),
      })),
    };
  }

  async graphql<T>(query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<GraphqlResponse<T>> {
    const res = await this.gql.req({
      method: 'POST',
      path: '/graphql',
      json: { query, variables },
      signal,
    }, signal);
    const json = requireJson(res, 'github', 'graphql');
    const errors = Array.isArray(json['errors']) ? (json['errors'] as Array<Record<string, unknown>>).map((e) => ({ message: String(e['message'] ?? ''), type: typeof e['type'] === 'string' ? (e['type'] as string) : undefined })) : undefined;
    return { data: (json['data'] as T | null) ?? null, ...(errors !== undefined ? { errors } : {}) };
  }
}

/* ------------------------------------------------------------------ */
/* Parsers                                                             */
/* ------------------------------------------------------------------ */

/** Parse a raw repository record. */
export function parseRepo(raw: Record<string, unknown>): GithubRepo {
  const owner = (raw['owner'] ?? {}) as Record<string, unknown>;
  return {
    id: Number(raw['id'] ?? 0),
    name: String(raw['name'] ?? ''),
    fullName: String(raw['full_name'] ?? ''),
    private: raw['private'] === true,
    description: typeof raw['description'] === 'string' ? (raw['description'] as string) : null,
    defaultBranch: String(raw['default_branch'] ?? 'main'),
    language: typeof raw['language'] === 'string' ? (raw['language'] as string) : null,
    stars: Number(raw['stargazers_count'] ?? 0),
    forks: Number(raw['forks_count'] ?? 0),
    openIssues: Number(raw['open_issues_count'] ?? 0),
    htmlUrl: String(raw['html_url'] ?? ''),
    cloneUrl: String(raw['clone_url'] ?? ''),
    owner: { login: String(owner['login'] ?? ''), avatarUrl: typeof owner['avatar_url'] === 'string' ? (owner['avatar_url'] as string) : null },
    updatedAt: typeof raw['updated_at'] === 'string' ? (raw['updated_at'] as string) : null,
    pushedAt: typeof raw['pushed_at'] === 'string' ? (raw['pushed_at'] as string) : null,
  };
}

/** Parse a raw user record. */
function parseUser(raw: unknown): GithubUser | null {
  if (raw === null || typeof raw !== 'object') return null;
  const u = raw as Record<string, unknown>;
  return {
    login: String(u['login'] ?? ''),
    avatarUrl: typeof u['avatar_url'] === 'string' ? (u['avatar_url'] as string) : null,
    htmlUrl: typeof u['html_url'] === 'string' ? (u['html_url'] as string) : null,
  };
}

/** Parse a raw issue record. */
export function parseIssue(raw: Record<string, unknown>): GithubIssue {
  const pr = raw['pull_request'] as Record<string, unknown> | undefined;
  return {
    id: Number(raw['id'] ?? 0),
    number: Number(raw['number'] ?? 0),
    title: String(raw['title'] ?? ''),
    body: typeof raw['body'] === 'string' ? (raw['body'] as string) : null,
    state: raw['state'] === 'closed' ? 'closed' : 'open',
    locked: raw['locked'] === true,
    labels: Array.isArray(raw['labels'])
      ? (raw['labels'] as Array<Record<string, unknown>>).map((l) => ({
          name: String(l['name'] ?? ''),
          color: String(l['color'] ?? ''),
          description: typeof l['description'] === 'string' ? (l['description'] as string) : null,
        }))
      : [],
    assignees: Array.isArray(raw['assignees']) ? (raw['assignees'] as unknown[]).map(parseUser).filter((u): u is GithubUser => u !== null) : [],
    user: parseUser(raw['user']),
    htmlUrl: String(raw['html_url'] ?? ''),
    comments: Number(raw['comments'] ?? 0),
    createdAt: String(raw['created_at'] ?? ''),
    updatedAt: String(raw['updated_at'] ?? ''),
    closedAt: typeof raw['closed_at'] === 'string' ? (raw['closed_at'] as string) : null,
    ...(pr !== undefined && typeof pr === 'object'
      ? { pullRequest: { url: String(pr['url'] ?? ''), htmlUrl: String(pr['html_url'] ?? ''), mergedAt: typeof pr['merged_at'] === 'string' ? (pr['merged_at'] as string) : null } }
      : {}),
  };
}

/** Parse a raw PR record. */
export function parsePullRequest(raw: Record<string, unknown>): GithubPullRequest {
  const head = (raw['head'] ?? {}) as Record<string, unknown>;
  const base = (raw['base'] ?? {}) as Record<string, unknown>;
  const headRepo = (head['repo'] ?? null) as Record<string, unknown> | null;
  const baseRepo = (base['repo'] ?? null) as Record<string, unknown> | null;
  return {
    id: Number(raw['id'] ?? 0),
    number: Number(raw['number'] ?? 0),
    title: String(raw['title'] ?? ''),
    body: typeof raw['body'] === 'string' ? (raw['body'] as string) : null,
    state: raw['state'] === 'closed' ? 'closed' : 'open',
    draft: raw['draft'] === true,
    merged: raw['merged'] === true,
    mergeable: typeof raw['mergeable'] === 'boolean' ? (raw['mergeable'] as boolean) : null,
    user: parseUser(raw['user']),
    head: { ref: String(head['ref'] ?? ''), sha: String(head['sha'] ?? ''), repoFullName: headRepo !== null ? String(headRepo['full_name'] ?? '') : null },
    base: { ref: String(base['ref'] ?? ''), sha: String(base['sha'] ?? ''), repoFullName: baseRepo !== null ? String(baseRepo['full_name'] ?? '') : null },
    htmlUrl: String(raw['html_url'] ?? ''),
    createdAt: String(raw['created_at'] ?? ''),
    updatedAt: String(raw['updated_at'] ?? ''),
    mergedAt: typeof raw['merged_at'] === 'string' ? (raw['merged_at'] as string) : null,
    requestedReviewers: Array.isArray(raw['requested_reviewers'])
      ? (raw['requested_reviewers'] as unknown[]).map(parseUser).filter((u): u is GithubUser => u !== null)
      : [],
  };
}

/** Parse a raw comment record. */
export function parseComment(raw: Record<string, unknown>): GithubComment {
  return {
    id: Number(raw['id'] ?? 0),
    body: String(raw['body'] ?? ''),
    user: parseUser(raw['user']),
    htmlUrl: String(raw['html_url'] ?? ''),
    createdAt: String(raw['created_at'] ?? ''),
    updatedAt: String(raw['updated_at'] ?? ''),
  };
}

/** Parse a raw notification record. */
export function parseNotification(raw: Record<string, unknown>): GithubNotification {
  const subject = (raw['subject'] ?? {}) as Record<string, unknown>;
  const repo = (raw['repository'] ?? {}) as Record<string, unknown>;
  return {
    id: String(raw['id'] ?? ''),
    reason: String(raw['reason'] ?? ''),
    unread: raw['unread'] === true,
    updatedAt: String(raw['updated_at'] ?? ''),
    lastReadAt: typeof raw['last_read_at'] === 'string' ? (raw['last_read_at'] as string) : null,
    subject: {
      title: String(subject['title'] ?? ''),
      url: String(subject['url'] ?? ''),
      latestCommentUrl: typeof subject['latest_comment_url'] === 'string' ? (subject['latest_comment_url'] as string) : null,
      type: String(subject['type'] ?? 'Issue'),
    },
    repository: { fullName: String(repo['full_name'] ?? ''), htmlUrl: String(repo['html_url'] ?? '') },
  };
}

/** Parse a search envelope. */
function parseSearch<T>(json: unknown, parseItem: (raw: Record<string, unknown>) => T): GithubSearchResults<T> {
  if (json === null || typeof json !== 'object') return { items: [], totalCount: 0, incomplete: false };
  const rec = json as Record<string, unknown>;
  return {
    items: Array.isArray(rec['items']) ? (rec['items'] as Array<Record<string, unknown>>).map(parseItem) : [],
    totalCount: Number(rec['total_count'] ?? 0),
    incomplete: rec['incomplete_results'] === true,
  };
}

/** Normalize a status state. */
function normalizeStatusState(value: string): GithubStatus['state'] {
  return value === 'success' || value === 'failure' || value === 'error' ? value : 'pending';
}
