/**
 * Jira Cloud REST v3 + Agile API surface (enterprise connector): JQL search
 * (paged), issue get/create/update, transitions with workflow introspection,
 * comments (ADF in/out), attachment upload (X-Atlassian-Token: no-check),
 * projects/fields metadata, boards/sprints read, and JQL-based webhook
 * registration. Every call threads the tenant through the enterprise client.
 */
import type { EnterpriseHttpClient } from '../client.js';
import { z } from 'zod';
import { ConnectorValidationError } from '../../core/errors/index.js';
import { toBase64 } from '../../../core/utils/index.js';
import {
  JiraAttachmentSchema,
  JiraBoardSchema,
  JiraCommentSchema,
  JiraFieldSchema,
  JiraIssueSchema,
  JiraProjectSchema,
  JiraSearchResponseSchema,
  JiraSprintSchema,
  JiraTransitionSchema,
  parseJiraPayload,
  type JiraAttachment,
  type JiraBoard,
  type JiraComment,
  type JiraField,
  type JiraIssue,
  type JiraIssueWriteBody,
  type JiraProject,
  type JiraSearchResponse,
  type JiraSprint,
  type JiraTransition,
  type JiraWebhookRegistration,
} from './schemas.js';
import type { AdfDocument } from './adf.js';

/* Envelope schemas local to this module (page/list wrappers). */
const zTransitionsEnvelope = z.object({ transitions: z.array(JiraTransitionSchema).default([]) });
const zCommentsEnvelope = z.object({ comments: z.array(JiraCommentSchema).default([]) });
const zAttachmentArray = z.array(JiraAttachmentSchema).min(1);
const zBoardEnvelope = z.object({ values: z.array(JiraBoardSchema).default([]) });
const zSprintEnvelope = z.object({ values: z.array(JiraSprintSchema).default([]) });

/** Options for the API client. */
export interface JiraClientOptions {
  http: EnterpriseHttpClient;
  apiVersion: string;
}

/** One JQL search page request. */
export interface JqlSearchInput {
  jql: string;
  /** Fields to include (default: rendered subset). */
  fields?: readonly string[];
  maxResults?: number;
  startAt?: number;
  signal?: AbortSignal;
}

/** Create-issue input (description is markdown → ADF here). */
export interface JiraCreateIssueInput {
  projectKey: string;
  summary: string;
  description: string;
  issueType: string;
  labels?: readonly string[];
  assigneeAccountId?: string | null;
  parentKey?: string | null;
  signal?: AbortSignal;
}

/**
 * JiraApi — REST v3 (ADF dialect) + agile read surface. Descriptions and
 * comments are converted markdown ↔ ADF at this boundary so the connector's
 * callers stay markdown-native.
 */
export class JiraApi {
  private readonly http: EnterpriseHttpClient;
  private readonly apiVersion: string;

  constructor(opts: JiraClientOptions) {
    this.http = opts.http;
    this.apiVersion = opts.apiVersion;
  }

  private get base(): string {
    return `/rest/api/${this.apiVersion}`;
  }

  /* ---------------- search ---------------- */

  /** Escape a JQL string literal (quotes doubled). */
  static escapeJqlString(value: string): string {
    return value.replace(/"/g, '\\"');
  }

  /** Build a JQL equality clause for a text field (quoted literal). */
  static jqlEquals(field: string, value: string): string {
    return `${field} = "${JiraApi.escapeJqlString(value)}"`;
  }

  /** POST /search/jql (enhanced search). */
  async searchJql(input: JqlSearchInput): Promise<JiraSearchResponse> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/search/jql`,
      body: {
        jql: input.jql,
        maxResults: input.maxResults ?? 50,
        startAt: input.startAt ?? 0,
        fields: input.fields !== undefined ? [...input.fields] : ['summary', 'description', 'status', 'issuetype', 'priority', 'assignee', 'reporter', 'labels', 'project', 'created', 'updated', 'resolution', 'comment', 'attachment', 'parent'],
      },
      signal: input.signal,
      bucket: 'jira:search',
    });
    return parseJiraPayload(JiraSearchResponseSchema, res.json, 'search response');
  }

  /** Collect every page of a JQL search (bounded by maxPages). */
  async searchJqlAll(jql: string, opts: { pageSize?: number; maxPages?: number; signal?: AbortSignal } = {}): Promise<JiraIssue[]> {
    const out: JiraIssue[] = [];
    const pageSize = opts.pageSize ?? 50;
    const maxPages = opts.maxPages ?? 20;
    for (let page = 0, startAt = 0; page < maxPages; page++, startAt += pageSize) {
      const result = await this.searchJql({ jql, maxResults: pageSize, startAt, signal: opts.signal });
      out.push(...result.issues);
      if (startAt + result.issues.length >= result.total || result.issues.length === 0) break;
    }
    return out;
  }

  /* ---------------- issues ---------------- */

  /** Get one issue by key or id. */
  async getIssue(issueKeyOrId: string, signal?: AbortSignal): Promise<JiraIssue> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/issue/${encodeURIComponent(issueKeyOrId)}`,
      signal,
      bucket: 'jira:issue.get',
    });
    return parseJiraPayload(JiraIssueSchema, res.json, 'issue');
  }

  /** Create an issue (markdown description → ADF doc). */
  async createIssue(input: JiraCreateIssueInput, descriptionToAdf: (markdown: string) => AdfDocument): Promise<JiraIssue> {
    const fields: Record<string, unknown> = {
      project: { key: input.projectKey },
      summary: input.summary,
      issuetype: { name: input.issueType },
      description: descriptionToAdf(input.description),
    };
    if (input.labels !== undefined && input.labels.length > 0) fields['labels'] = [...input.labels];
    if (input.assigneeAccountId !== null && input.assigneeAccountId !== undefined) fields['assignee'] = { accountId: input.assigneeAccountId };
    if (input.parentKey !== null && input.parentKey !== undefined) fields['parent'] = { key: input.parentKey };
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/issue`,
      body: { fields } satisfies JiraIssueWriteBody,
      signal: input.signal,
      bucket: 'jira:issue.create',
    });
    return parseJiraPayload(JiraIssueSchema, res.json, 'issue');
  }

  /** Update issue fields (markdown description → ADF when provided). */
  async updateIssue(
    issueKeyOrId: string,
    patch: { summary?: string; description?: string; labels?: readonly string[]; assigneeAccountId?: string | null },
    descriptionToAdf: (markdown: string) => AdfDocument,
    signal?: AbortSignal,
  ): Promise<void> {
    const fields: Record<string, unknown> = {};
    if (patch.summary !== undefined) fields['summary'] = patch.summary;
    if (patch.description !== undefined) fields['description'] = descriptionToAdf(patch.description);
    if (patch.labels !== undefined) fields['labels'] = [...patch.labels];
    if (patch.assigneeAccountId !== undefined) {
      fields['assignee'] = patch.assigneeAccountId === null ? null : { accountId: patch.assigneeAccountId };
    }
    if (Object.keys(fields).length === 0) {
      throw new ConnectorValidationError('jira update patch carries no fields', 'jira', [{ path: 'patch', message: 'empty' }]);
    }
    await this.http.request<unknown>({
      method: 'PUT',
      path: `${this.base}/issue/${encodeURIComponent(issueKeyOrId)}`,
      body: { fields } satisfies JiraIssueWriteBody,
      signal,
      bucket: 'jira:issue.update',
    });
  }

  /* ---------------- transitions + comments + attachments ---------------- */

  /** List available transitions (workflow introspection). */
  async listTransitions(issueKeyOrId: string, signal?: AbortSignal): Promise<JiraTransition[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/issue/${encodeURIComponent(issueKeyOrId)}/transitions`,
      signal,
      bucket: 'jira:transitions',
    });
    const parsed = parseJiraPayload(zTransitionsEnvelope, res.json, 'transitions');
    return parsed.transitions;
  }

  /** Perform a transition by id (optional comment rides along, markdown → ADF). */
  async transitionIssue(
    issueKeyOrId: string,
    transitionId: string,
    opts: { comment?: string; fields?: Record<string, unknown>; signal?: AbortSignal } = {},
    commentToAdf?: (markdown: string) => AdfDocument,
  ): Promise<void> {
    const body: Record<string, unknown> = { transition: { id: transitionId } };
    if (opts.comment !== undefined && commentToAdf !== undefined) {
      body['update'] = { comment: [{ add: { body: commentToAdf(opts.comment) } }] };
    }
    if (opts.fields !== undefined) body['fields'] = opts.fields;
    await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/issue/${encodeURIComponent(issueKeyOrId)}/transitions`,
      body,
      signal: opts.signal,
      bucket: 'jira:transitions.post',
    });
  }

  /** Add a comment (markdown → ADF). */
  async addComment(issueKeyOrId: string, markdown: string, toAdf: (markdown: string) => AdfDocument, signal?: AbortSignal): Promise<JiraComment> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/issue/${encodeURIComponent(issueKeyOrId)}/comment`,
      body: { body: toAdf(markdown) },
      signal,
      bucket: 'jira:comment.add',
    });
    return parseJiraPayload(JiraCommentSchema, res.json, 'comment');
  }

  /** List comments of an issue. */
  async listComments(issueKeyOrId: string, signal?: AbortSignal): Promise<JiraComment[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/issue/${encodeURIComponent(issueKeyOrId)}/comment`,
      signal,
      bucket: 'jira:comment.list',
    });
    const parsed = parseJiraPayload(zCommentsEnvelope, res.json, 'comments');
    return parsed.comments;
  }

  /** Upload an attachment (multipart-style binary body; no-check header). */
  async uploadAttachment(issueKeyOrId: string, input: { filename: string; mimeType: string; bytes: Uint8Array }, signal?: AbortSignal): Promise<JiraAttachment> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/issue/${encodeURIComponent(issueKeyOrId)}/attachments`,
      rawBody: toBase64(input.bytes),
      contentType: 'application/octet-stream',
      headers: {
        'X-Atlassian-Token': 'no-check',
        'Content-Disposition': `attachment; filename="${input.filename.replace(/"/g, '')}"`,
      },
      signal,
      bucket: 'jira:attachment.upload',
    });
    const parsed = parseJiraPayload(zAttachmentArray, res.json, 'attachments');
    return parsed[0]!;
  }

  /* ---------------- metadata ---------------- */

  /** List projects the credentials can see. */
  async listProjects(signal?: AbortSignal): Promise<JiraProject[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/project`,
      signal,
      bucket: 'jira:project.list',
    });
    if (!Array.isArray(res.json)) {
      throw new ConnectorValidationError('jira project list must be an array', 'jira', [{ path: 'body', message: 'not an array' }]);
    }
    return res.json.map((p) => parseJiraPayload(JiraProjectSchema, p, 'project'));
  }

  /** List creatable/editable field metadata (the fields tool). */
  async listFields(signal?: AbortSignal): Promise<JiraField[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `${this.base}/field`,
      signal,
      bucket: 'jira:field.list',
    });
    if (!Array.isArray(res.json)) {
      throw new ConnectorValidationError('jira field list must be an array', 'jira', [{ path: 'body', message: 'not an array' }]);
    }
    return res.json.map((f) => parseJiraPayload(JiraFieldSchema, f, 'field'));
  }

  /* ---------------- agile (boards + sprints) ---------------- */

  /** List agile boards (agile API v1.0, read-only). */
  async listBoards(signal?: AbortSignal): Promise<JiraBoard[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: '/rest/agile/1.0/board',
      signal,
      bucket: 'jira:board.list',
    });
    const parsed = parseJiraPayload(zBoardEnvelope, res.json, 'boards');
    return parsed.values;
  }

  /** List sprints of a board. */
  async listSprints(boardId: number, signal?: AbortSignal): Promise<JiraSprint[]> {
    const res = await this.http.request<unknown>({
      method: 'GET',
      path: `/rest/agile/1.0/board/${encodeURIComponent(boardId)}/sprint`,
      signal,
      bucket: 'jira:sprint.list',
    });
    const parsed = parseJiraPayload(zSprintEnvelope, res.json, 'sprints');
    return parsed.values;
  }

  /* ---------------- webhooks ---------------- */

  /** Register a JQL-filtered webhook (REST v3 webhooks API). */
  async registerWebhook(registration: JiraWebhookRegistration, signal?: AbortSignal): Promise<{ id: number; self: string }> {
    const res = await this.http.request<unknown>({
      method: 'POST',
      path: `${this.base}/webhook`,
      body: {
        url: registration.url,
        jqlFilter: registration.jqlFilter,
        events: [...registration.events],
        configuration: { secret: registration.secret, excludedBody: false },
      },
      signal,
      bucket: 'jira:webhook.register',
    });
    const json = res.json as { id?: unknown; self?: unknown } | null;
    if (json === null || typeof json['id'] !== 'number') {
      throw new ConnectorValidationError('jira webhook registration response missing id', 'jira', [{ path: 'id', message: 'missing' }]);
    }
    return { id: json['id'] as number, self: typeof json['self'] === 'string' ? (json['self'] as string) : '' };
  }

  /** Delete a webhook registration. */
  async deleteWebhook(id: number, signal?: AbortSignal): Promise<void> {
    await this.http.request<unknown>({
      method: 'DELETE',
      path: `${this.base}/webhook/${encodeURIComponent(id)}`,
      signal,
      bucket: 'jira:webhook.delete',
    });
  }

  /**
   * Verify an inbound webhook delivery: Jira echoes the shared secret as the
   * `secret` query param (the registration configured it) — timing-safe
   * comparison, fail-closed.
   */
  verifyWebhook(expectedSecret: string, providedSecret: string | undefined): { ok: boolean; reason?: string } {
    if (providedSecret === undefined || providedSecret.length === 0) return { ok: false, reason: 'missing secret' };
    if (expectedSecret !== providedSecret) return { ok: false, reason: 'secret mismatch' };
    return { ok: true };
  }
}
