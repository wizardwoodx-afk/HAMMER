/**
 * Notion API surface (enterprise connector): workspace enumeration with
 * permission filtering (search + users), data-source queries with
 * permission-aware redaction (people/emails outside the allowed user set
 * are redacted before anything is returned), page create/update, and the
 * database allowlist gate — every read/write is checked against the
 * admin-configured allowedDatabases before the call goes out.
 */
import type { EnterpriseHttpClient } from '../client.js';
import { ConnectorValidationError } from '../../core/errors/index.js';
import {
  NotionDatabaseSchema,
  NotionPageSchema,
  NotionQueryResponseSchema,
  NotionSearchResponseSchema,
  NotionUsersResponseSchema,
  parseNotionPayload,
  type NotionCreatePageInput,
  type NotionDatabase,
  type NotionPage,
  type NotionUser,
} from './schemas.js';

/** Options for the API client. */
export interface NotionClientOptions {
  http: EnterpriseHttpClient;
  notionVersion: string;
  /** Admin-configured database allowlist (fail-closed: empty = nothing). */
  allowedDatabases: readonly string[];
  /** Workspace users visible to this integration (permission filter). */
  allowedUserIds: readonly string[];
  maxPageSize: number;
}

/** Redaction decision for one query result row. */
export interface RedactionResult {
  page: NotionPage;
  /** Property names that had redacted values. */
  redactedProperties: string[];
}

/**
 * NotionEnterpriseApi — the permission-aware Notion surface. Every query
 * first checks the database allowlist (ConnectorValidationError when the
 * database is not allowlisted), then redacts person/email properties that
 * reference users outside the allowed set.
 */
export class NotionEnterpriseApi {
  private readonly http: EnterpriseHttpClient;
  private readonly notionVersion: string;
  private readonly allowedDatabases: ReadonlySet<string>;
  private readonly allowedUserIds: ReadonlySet<string>;
  private readonly maxPageSize: number;

  constructor(opts: NotionClientOptions) {
    this.http = opts.http;
    this.notionVersion = opts.notionVersion;
    this.allowedDatabases = new Set(opts.allowedDatabases);
    this.allowedUserIds = new Set(opts.allowedUserIds);
    this.maxPageSize = opts.maxPageSize;
  }

  /** Allowlist gate (throws when the database is not admin-allowlisted). */
  assertDatabaseAllowed(databaseId: string): void {
    if (!this.allowedDatabases.has(databaseId)) {
      throw new ConnectorValidationError(`notion database '${databaseId}' is not in the admin allowlist`, 'notion-enterprise', [
        { path: 'allowedDatabases', message: `${databaseId} not allowed` },
      ]);
    }
  }

  /** True when a user id is inside the allowed workspace set. */
  userAllowed(userId: string): boolean {
    return this.allowedUserIds.size === 0 || this.allowedUserIds.has(userId);
  }

  private async call<T>(req: { method: 'GET' | 'POST' | 'PATCH'; path: string; query?: Record<string, string | number | undefined>; body?: unknown; bucket: string; signal?: AbortSignal }): Promise<T> {
    const res = await this.http.request<unknown>({
      method: req.method,
      path: req.path,
      query: req.query,
      body: req.body,
      headers: { 'Notion-Version': this.notionVersion },
      signal: req.signal,
      bucket: req.bucket,
    });
    return res.json as T;
  }

  /* ---------------- workspace enumeration ---------------- */

  /**
   * Enumerate the workspace (search): pages + databases, filtered to the
   * admin allowlist (databases not allowlisted are dropped from results).
   */
  async searchWorkspace(query: string | null, opts: { pageSize?: number; cursor?: string | null; signal?: AbortSignal } = {}): Promise<{ pages: NotionPage[]; databases: NotionDatabase[]; cursor: string | null; hasMore: boolean }> {
    const raw = await this.call<unknown>({
      method: 'POST',
      path: '/v1/search',
      body: {
        query: query ?? '',
        page_size: Math.min(opts.pageSize ?? this.maxPageSize, this.maxPageSize),
        ...(opts.cursor !== null && opts.cursor !== undefined ? { start_cursor: opts.cursor } : {}),
      },
      bucket: 'notion:search',
      signal: opts.signal,
    });
    const parsed = parseNotionPayload(NotionSearchResponseSchema, raw, 'search response');
    const pages: NotionPage[] = [];
    const databases: NotionDatabase[] = [];
    for (const result of parsed.results) {
      if (result.object === 'page') {
        const page = parseNotionPayload(NotionPageSchema, result, 'page');
        // permission filtering: database-parented pages must be in the allowlist
        if (page.parent?.database_id !== null && page.parent?.database_id !== undefined) {
          if (!this.allowedDatabases.has(page.parent.database_id)) continue;
        }
        pages.push(page);
      } else {
        const database = parseNotionPayload(NotionDatabaseSchema, result, 'database');
        if (!this.allowedDatabases.has(database.id)) continue;
        databases.push(database);
      }
    }
    return { pages, databases, cursor: parsed.next_cursor, hasMore: parsed.has_more };
  }

  /** List workspace users (permission-filtered against allowedUserIds). */
  async listUsers(opts: { signal?: AbortSignal } = {}): Promise<NotionUser[]> {
    const raw = await this.call<unknown>({ method: 'GET', path: '/v1/users', bucket: 'notion:users', signal: opts.signal });
    const parsed = parseNotionPayload(NotionUsersResponseSchema, raw, 'users response');
    return parsed.results.filter((user) => user.type === 'bot' || this.userAllowed(user.id));
  }

  /* ---------------- data-source queries ---------------- */

  /**
   * Query a database's data source with permission-aware redaction: person
   * and people properties referencing non-allowed users are replaced with
   * redaction markers before the page leaves this method.
   */
  async queryDatabase(
    databaseId: string,
    filter: Record<string, unknown> | null,
    opts: { pageSize?: number; cursor?: string | null; signal?: AbortSignal } = {},
  ): Promise<{ results: RedactionResult[]; cursor: string | null; hasMore: boolean; redactedCount: number }> {
    this.assertDatabaseAllowed(databaseId);
    const raw = await this.call<unknown>({
      method: 'POST',
      path: `/v1/databases/${encodeURIComponent(databaseId)}/query`,
      body: {
        page_size: Math.min(opts.pageSize ?? this.maxPageSize, this.maxPageSize),
        ...(filter !== null ? { filter } : {}),
        ...(opts.cursor !== null && opts.cursor !== undefined ? { start_cursor: opts.cursor } : {}),
      },
      bucket: 'notion:query',
      signal: opts.signal,
    });
    const parsed = parseNotionPayload(NotionQueryResponseSchema, raw, 'query response');
    let redactedCount = 0;
    const results = parsed.results.map((page) => {
      const { page: redacted, redactedProperties } = this.redactPage(page);
      redactedCount += redactedProperties.length;
      return { page: redacted, redactedProperties };
    });
    return { results, cursor: parsed.next_cursor, hasMore: parsed.has_more, redactedCount };
  }

  /** Redact person/email values outside the allowed user set (copy-on-write). */
  redactPage(page: NotionPage): { page: NotionPage; redactedProperties: string[] } {
    if (this.allowedUserIds.size === 0) return { page, redactedProperties: [] };
    const redactedProperties: string[] = [];
    const properties: Record<string, NotionPage['properties'][string]> = {};
    for (const [name, property] of Object.entries(page.properties)) {
      if (property.people !== null && property.people !== undefined) {
        const kept = property.people.filter((person) => this.userAllowed(person.id));
        if (kept.length !== property.people.length) {
          redactedProperties.push(name);
          properties[name] = {
            ...property,
            people: kept,
          };
          continue;
        }
      }
      if (property.email !== null && property.email !== undefined) {
        // emails are user-scoped PII: redact unless an allowed user's id maps
        redactedProperties.push(name);
        properties[name] = { ...property, email: '[REDACTED]' };
        continue;
      }
      if (property.created_by !== null && property.created_by !== undefined && !this.userAllowed(property.created_by.id)) {
        redactedProperties.push(name);
        properties[name] = { ...property, created_by: { id: '[REDACTED]' } };
        continue;
      }
      properties[name] = property;
    }
    if (redactedProperties.length === 0) return { page, redactedProperties: [] };
    return { page: { ...page, properties }, redactedProperties };
  }

  /* ---------------- pages ---------------- */

  /** Create a page in an allowlisted database (title + markdown content). */
  async createPage(input: NotionCreatePageInput, signal?: AbortSignal): Promise<NotionPage> {
    this.assertDatabaseAllowed(input.databaseId);
    const properties: Record<string, unknown> = {
      ...(input.properties ?? {}),
      title: { title: [{ text: { content: input.title } }] },
    };
    const body: Record<string, unknown> = {
      parent: { database_id: input.databaseId },
      properties,
    };
    if (input.content !== undefined && input.content.length > 0) {
      body['children'] = [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ text: { content: input.content } }] } }];
    }
    const raw = await this.call<unknown>({ method: 'POST', path: '/v1/pages', body, bucket: 'notion:page.create', signal });
    return parseNotionPayload(NotionPageSchema, raw, 'page');
  }

  /** Update a page's properties (allowlist-checked via parent database). */
  async updatePage(page: NotionPage, properties: Record<string, unknown>, signal?: AbortSignal): Promise<NotionPage> {
    const databaseId = page.parent?.database_id ?? null;
    if (databaseId !== null) this.assertDatabaseAllowed(databaseId);
    const raw = await this.call<unknown>({
      method: 'PATCH',
      path: `/v1/pages/${encodeURIComponent(page.id)}`,
      body: { properties },
      bucket: 'notion:page.update',
      signal,
    });
    return parseNotionPayload(NotionPageSchema, raw, 'page');
  }

  /** Archive (soft-delete) a page. */
  async archivePage(page: NotionPage, signal?: AbortSignal): Promise<NotionPage> {
    const databaseId = page.parent?.database_id ?? null;
    if (databaseId !== null) this.assertDatabaseAllowed(databaseId);
    const raw = await this.call<unknown>({
      method: 'PATCH',
      path: `/v1/pages/${encodeURIComponent(page.id)}`,
      body: { archived: true },
      bucket: 'notion:page.archive',
      signal,
    });
    return parseNotionPayload(NotionPageSchema, raw, 'page');
  }
}
