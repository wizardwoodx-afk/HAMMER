/**
 * Notion personal platform client: databases.query (filter/sorts + cursor
 * pagination), databases.get (schema introspection), pages get/create/update/
 * archive, blocks children read (paginated) + append, and the search endpoint
 * — behind the `NotionPlatformClient` port (OAuth2 PKCE app token, Notion-Version
 * header, 401-retry + rate-limit folding via data-core).
 */
import { RestJsonClient, requireJson, fetchHttpFetch, type HttpFetch } from '../data-core/http.js';
import type { AuthProvider } from '../../core/ports.js';
import type { NotionRichText } from './rich-text.js';

/** A Notion user (person or bot). */
export interface NotionUser {
  id: string;
  name: string | null;
  type: string;
  email: string | null;
}

/** A Notion page property value (API v1 discriminated union, subset). */
export interface NotionPropertyValue {
  id: string;
  type: string;
  /** Notion rich text array (title property values). */
  title?: NotionRichText[];
  richText?: NotionRichText[];
  number?: number | null;
  select?: { name: string; color: string | null } | null;
  status?: { name: string; color: string | null } | null;
  multiSelect?: Array<{ name: string; color: string | null }>;
  date?: { start: string; end: string | null; timeZone: string | null } | null;
  people?: NotionUser[];
  checkbox?: boolean;
  url?: string | null;
  email?: string | null;
  phoneNumber?: string | null;
  formula?: { type: string; [key: string]: unknown };
  createdTime?: string;
  lastEditedTime?: string;
  relation?: Array<{ id: string }>;
  rollup?: { type: string; [key: string]: unknown };
  files?: Array<{ name: string; url?: string }>;
}

/** A Notion page. */
export interface NotionPage {
  id: string;
  createdTime: string;
  lastEditedTime: string;
  archived: boolean;
  url: string | null;
  parentId: string | null;
  properties: Record<string, NotionPropertyValue>;
}

/** A Notion database property schema entry. */
export interface NotionPropertySchema {
  name: string;
  type: string;
  description: string | null;
  /** Select/status options with colors. */
  options?: Array<{ name: string; color: string | null }>;
  /** Relation target database id. */
  relationDatabaseId?: string;
  numberFormat?: string;
}

/** A Notion database. */
export interface NotionDatabase {
  id: string;
  title: string;
  description: string | null;
  url: string | null;
  parentId: string | null;
  properties: NotionPropertySchema[];
}

/** One block (subset: paragraph, headings, code, quote, list items, todo, divider, children). */
export interface NotionBlock {
  id: string;
  type: string;
  hasChildren: boolean;
  archived: boolean;
  /** Type-specific payload normalized into rich text + attrs. */
  richText?: NotionRichText[];
  language?: string;
  checked?: boolean;
  children?: NotionBlock[];
}

/** One page of a paginated collection. */
export interface NotionPageResult<T> {
  results: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** Database query input (Notion's filter/sort shapes, pass-through). */
export interface NotionQueryInput {
  filter?: Record<string, unknown>;
  sorts?: Array<{ property: string; direction: 'ascending' | 'descending' }>;
  pageSize?: number;
  startCursor?: string | null;
}

/** Search input. */
export interface NotionSearchInput {
  query: string;
  filter?: { property: 'object'; value: 'page' | 'database' };
  pageSize?: number;
  startCursor?: string | null;
}

/**
 * The Notion platform port.
 */
export interface NotionPlatformClient {
  /** GET /users/me — liveness probe. */
  getMe(signal?: AbortSignal): Promise<{ bot: { user: NotionUser } }>;
  /** POST /databases/{id}/query. */
  queryDatabase(databaseId: string, input: NotionQueryInput, signal?: AbortSignal): Promise<NotionPageResult<NotionPage>>;
  /** GET /databases/{id} (schema introspection). */
  getDatabase(databaseId: string, signal?: AbortSignal): Promise<NotionDatabase | null>;
  /** GET /pages/{id}. */
  getPage(pageId: string, signal?: AbortSignal): Promise<NotionPage | null>;
  /** POST /pages. */
  createPage(input: { parentDatabaseId: string; properties: Record<string, unknown>; children?: Array<Record<string, unknown>> }, signal?: AbortSignal): Promise<NotionPage>;
  /** PATCH /pages/{id} (properties + archived). */
  updatePage(pageId: string, patch: { properties?: Record<string, unknown>; archived?: boolean }, signal?: AbortSignal): Promise<NotionPage>;
  /** GET /blocks/{id}/children (paginated). */
  listBlockChildren(blockId: string, opts?: { pageSize?: number; startCursor?: string | null }, signal?: AbortSignal): Promise<NotionPageResult<NotionBlock>>;
  /** PATCH /blocks/{id}/children (append). */
  appendBlockChildren(blockId: string, children: Array<Record<string, unknown>>, signal?: AbortSignal): Promise<NotionBlock[]>;
  /** POST /search. */
  search(input: NotionSearchInput, signal?: AbortSignal): Promise<NotionPageResult<NotionPage | NotionDatabase>>;
}

/** Client options. */
export interface NotionClientOptions {
  auth: AuthProvider;
  fetch?: HttpFetch;
  baseUrl?: string;
  now?: () => number;
}

/** Fetch-based Notion client. */
export class NotionHttpClient implements NotionPlatformClient {
  private readonly rest: RestJsonClient;

  constructor(opts: NotionClientOptions) {
    this.rest = new RestJsonClient({
      platform: 'notion',
      baseUrl: opts.baseUrl ?? 'https://api.notion.com',
      auth: opts.auth,
      fetch: opts.fetch ?? fetchHttpFetch,
      now: opts.now,
      defaultHeaders: {
        'notion-version': '2022-06-28',
      },
    });
  }

  /** Rate-limit model. */
  get limits(): RestJsonClient['limits'] {
    return this.rest.limits;
  }

  async getMe(signal?: AbortSignal): Promise<{ bot: { user: NotionUser } }> {
    const res = await this.rest.req({ path: '/v1/users/me', signal }, signal);
    const json = requireJson(res, 'notion', 'getMe');
    return { bot: { user: parseUser(json) } };
  }

  async queryDatabase(databaseId: string, input: NotionQueryInput, signal?: AbortSignal): Promise<NotionPageResult<NotionPage>> {
    const res = await this.rest.req({
      method: 'POST',
      path: `/v1/databases/${encodeURIComponent(databaseId)}/query`,
      json: {
        filter: input.filter,
        sorts: input.sorts,
        page_size: input.pageSize,
        start_cursor: input.startCursor ?? undefined,
      },
      signal,
    }, signal);
    if (res.status === 404) return { results: [], nextCursor: null, hasMore: false };
    return parsePageResult(res.json, parsePage);
  }

  async getDatabase(databaseId: string, signal?: AbortSignal): Promise<NotionDatabase | null> {
    const res = await this.rest.req({ path: `/v1/databases/${encodeURIComponent(databaseId)}`, signal, allowStatuses: [404] }, signal);
    if (res.status === 404) return null;
    const json = requireJson(res, 'notion', 'getDatabase');
    return parseDatabase(json);
  }

  async getPage(pageId: string, signal?: AbortSignal): Promise<NotionPage | null> {
    const res = await this.rest.req({ path: `/v1/pages/${encodeURIComponent(pageId)}`, signal, allowStatuses: [404] }, signal);
    if (res.status === 404) return null;
    const json = requireJson(res, 'notion', 'getPage');
    return parsePage(json);
  }

  async createPage(input: { parentDatabaseId: string; properties: Record<string, unknown>; children?: Array<Record<string, unknown>> }, signal?: AbortSignal): Promise<NotionPage> {
    const res = await this.rest.req({
      method: 'POST',
      path: '/v1/pages',
      json: {
        parent: { database_id: input.parentDatabaseId },
        properties: input.properties,
        children: input.children ?? [],
      },
      signal,
    }, signal);
    const json = requireJson(res, 'notion', 'createPage');
    return parsePage(json);
  }

  async updatePage(pageId: string, patch: { properties?: Record<string, unknown>; archived?: boolean }, signal?: AbortSignal): Promise<NotionPage> {
    const res = await this.rest.req({
      method: 'PATCH',
      path: `/v1/pages/${encodeURIComponent(pageId)}`,
      json: {
        ...(patch.properties !== undefined ? { properties: patch.properties } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      },
      signal,
    }, signal);
    const json = requireJson(res, 'notion', 'updatePage');
    return parsePage(json);
  }

  async listBlockChildren(blockId: string, opts?: { pageSize?: number; startCursor?: string | null }, signal?: AbortSignal): Promise<NotionPageResult<NotionBlock>> {
    const res = await this.rest.req({
      path: `/v1/blocks/${encodeURIComponent(blockId)}/children`,
      query: { page_size: opts?.pageSize, start_cursor: opts?.startCursor ?? undefined },
      signal,
    }, signal);
    return parsePageResult(res.json, parseBlock);
  }

  async appendBlockChildren(blockId: string, children: Array<Record<string, unknown>>, signal?: AbortSignal): Promise<NotionBlock[]> {
    const res = await this.rest.req({
      method: 'PATCH',
      path: `/v1/blocks/${encodeURIComponent(blockId)}/children`,
      json: { children },
      signal,
    }, signal);
    const json = requireJson(res, 'notion', 'appendBlockChildren');
    const results = Array.isArray(json['results']) ? (json['results'] as Array<Record<string, unknown>>) : [];
    return results.map(parseBlock);
  }

  async search(input: NotionSearchInput, signal?: AbortSignal): Promise<NotionPageResult<NotionPage | NotionDatabase>> {
    const res = await this.rest.req({
      method: 'POST',
      path: '/v1/search',
      json: {
        query: input.query,
        filter: input.filter,
        page_size: input.pageSize,
        start_cursor: input.startCursor ?? undefined,
      },
      signal,
    }, signal);
    return parsePageResult(res.json, (raw) => {
      if (raw['object'] === 'database') return parseDatabase(raw);
      return parsePage(raw);
    });
  }
}

/* ------------------------------------------------------------------ */
/* Parsers                                                             */
/* ------------------------------------------------------------------ */

/** Parse a user record. */
export function parseUser(raw: Record<string, unknown>): NotionUser {
  return {
    id: String(raw['id'] ?? ''),
    name: typeof raw['name'] === 'string' ? (raw['name'] as string) : null,
    type: String(raw['type'] ?? 'person'),
    email: typeof raw['person'] === 'object' && raw['person'] !== null
      ? String((raw['person'] as Record<string, unknown>)['email'] ?? '') || null
      : null,
  };
}

/** Parse a rich text array from a property payload. */
export function parseRichText(raw: unknown): NotionRichText[] {
  if (!Array.isArray(raw)) return [];
  const out: NotionRichText[] = [];
  for (const item of raw as Array<Record<string, unknown>>) {
    const text = (item['text'] ?? null) as Record<string, unknown> | null;
    const annotations = (item['annotations'] ?? null) as Record<string, unknown> | null;
    const link = text !== null ? ((text['link'] ?? null) as Record<string, unknown> | null) : null;
    const rt: NotionRichText = {
      type: String(item['type'] ?? 'text') as NotionRichText['type'],
      plainText: typeof item['plain_text'] === 'string' ? (item['plain_text'] as string) : undefined,
      href: typeof item['href'] === 'string' ? (item['href'] as string) : null,
    };
    if (text !== null) {
      rt.text = { content: String(text['content'] ?? ''), ...(link !== null ? { link: { url: String(link['url'] ?? '') } } : {}) };
    }
    if (item['equation'] !== undefined && item['equation'] !== null) {
      rt.equation = { expression: String((item['equation'] as Record<string, unknown>)['expression'] ?? '') };
    }
    if (item['mention'] !== undefined && item['mention'] !== null) {
      rt.mention = item['mention'] as Record<string, unknown>;
    }
    if (annotations !== null) {
      rt.annotations = {
        bold: annotations['bold'] === true,
        italic: annotations['italic'] === true,
        strikethrough: annotations['strikethrough'] === true,
        underline: annotations['underline'] === true,
        code: annotations['code'] === true,
        color: String(annotations['color'] ?? 'default'),
      };
    }
    out.push(rt);
  }
  return out;
}

/** Parse a page property value. */
export function parseProperty(raw: Record<string, unknown>): NotionPropertyValue {
  const type = String(raw['type'] ?? 'rich_text');
  const select = (raw['select'] ?? null) as Record<string, unknown> | null;
  const status = (raw['status'] ?? null) as Record<string, unknown> | null;
  const date = (raw['date'] ?? null) as Record<string, unknown> | null;
  const base: NotionPropertyValue = { id: String(raw['id'] ?? ''), type };
  if (type === 'title') base.title = parseRichText(raw['title']);
  if (type === 'rich_text') base.richText = parseRichText(raw['rich_text']);
  if (type === 'number') base.number = typeof raw['number'] === 'number' ? (raw['number'] as number) : null;
  if (type === 'select' && select !== null) {
    base.select = { name: String(select['name'] ?? ''), color: typeof select['color'] === 'string' ? (select['color'] as string) : null };
  }
  if (type === 'status' && status !== null) {
    base.status = { name: String(status['name'] ?? ''), color: typeof status['color'] === 'string' ? (status['color'] as string) : null };
  }
  if (type === 'multi_select') {
    base.multiSelect = (Array.isArray(raw['multi_select']) ? (raw['multi_select'] as Array<Record<string, unknown>>) : []).map((o) => ({
      name: String(o['name'] ?? ''),
      color: typeof o['color'] === 'string' ? (o['color'] as string) : null,
    }));
  }
  if (type === 'date' && date !== null) {
    base.date = { start: String(date['start'] ?? ''), end: typeof date['end'] === 'string' ? (date['end'] as string) : null, timeZone: typeof date['time_zone'] === 'string' ? (date['time_zone'] as string) : null };
  }
  if (type === 'people') {
    base.people = (Array.isArray(raw['people']) ? (raw['people'] as Array<Record<string, unknown>>) : []).map(parseUser);
  }
  if (type === 'checkbox') base.checkbox = raw['checkbox'] === true;
  if (type === 'url') base.url = typeof raw['url'] === 'string' ? (raw['url'] as string) : null;
  if (type === 'email') base.email = typeof raw['email'] === 'string' ? (raw['email'] as string) : null;
  if (type === 'phone_number') base.phoneNumber = typeof raw['phone_number'] === 'string' ? (raw['phone_number'] as string) : null;
  if (type === 'created_time') base.createdTime = String(raw['created_time'] ?? '');
  if (type === 'last_edited_time') base.lastEditedTime = String(raw['last_edited_time'] ?? '');
  if (type === 'relation') {
    base.relation = (Array.isArray(raw['relation']) ? (raw['relation'] as Array<Record<string, unknown>>) : []).map((r) => ({ id: String(r['id'] ?? '') }));
  }
  return base;
}

/** Parse a page record. */
export function parsePage(raw: Record<string, unknown>): NotionPage {
  const parent = (raw['parent'] ?? null) as Record<string, unknown> | null;
  const props = (raw['properties'] ?? {}) as Record<string, Record<string, unknown>>;
  const properties: Record<string, NotionPropertyValue> = {};
  for (const [name, value] of Object.entries(props)) {
    properties[name] = parseProperty(value);
  }
  return {
    id: String(raw['id'] ?? ''),
    createdTime: String(raw['created_time'] ?? ''),
    lastEditedTime: String(raw['last_edited_time'] ?? ''),
    archived: raw['archived'] === true,
    url: typeof raw['url'] === 'string' ? (raw['url'] as string) : null,
    parentId: parent !== null
      ? String(parent['database_id'] ?? parent['page_id'] ?? parent['workspace'] ?? '') || null
      : null,
    properties,
  };
}

/** Parse a database record. */
export function parseDatabase(raw: Record<string, unknown>): NotionDatabase {
  const parent = (raw['parent'] ?? null) as Record<string, unknown> | null;
  const props = (raw['properties'] ?? {}) as Record<string, Record<string, unknown>>;
  const properties: NotionPropertySchema[] = [];
  for (const [name, value] of Object.entries(props)) {
    const type = String(value['type'] ?? '');
    const description = (value['description'] ?? null) as Record<string, unknown> | null;
    const schema: NotionPropertySchema = {
      name,
      type,
      description: description !== null && description['plain_text'] !== undefined ? String(description['plain_text']) : null,
    };
    if (type === 'select' || type === 'multi_select' || type === 'status') {
      const key = type === 'multi_select' ? 'multi_select' : type === 'status' ? 'status' : 'select';
      const options = (value[key] ?? {}) as Record<string, unknown>;
      if (Array.isArray(options['options'])) {
        schema.options = (options['options'] as Array<Record<string, unknown>>).map((o) => ({
          name: String(o['name'] ?? ''),
          color: typeof o['color'] === 'string' ? (o['color'] as string) : null,
        }));
      }
    }
    if (type === 'relation') {
      const relation = (value['relation'] ?? {}) as Record<string, unknown>;
      if (relation['database_id'] !== undefined) {
        schema.relationDatabaseId = String(relation['database_id']);
      }
    }
    if (type === 'number') {
      const number = (value['number'] ?? {}) as Record<string, unknown>;
      if (number['format'] !== undefined) schema.numberFormat = String(number['format']);
    }
    properties.push(schema);
  }
  return {
    id: String(raw['id'] ?? ''),
    title: parseRichText(raw['title']).map((rt) => rt.text?.content ?? '').join(''),
    description: parseRichText(raw['description']).map((rt) => rt.text?.content ?? '').join(''),
    url: typeof raw['url'] === 'string' ? (raw['url'] as string) : null,
    parentId: parent !== null ? String(parent['database_id'] ?? parent['page_id'] ?? parent['workspace'] ?? '') || null : null,
    properties,
  };
}

/** Parse a block record (normalized). */
export function parseBlock(raw: Record<string, unknown>): NotionBlock {
  const type = String(raw['type'] ?? '');
  const payload = (raw[type] ?? null) as Record<string, unknown> | null;
  const block: NotionBlock = {
    id: String(raw['id'] ?? ''),
    type,
    hasChildren: raw['has_children'] === true,
    archived: raw['archived'] === true,
  };
  if (payload !== null) {
    if (type === 'code') {
      block.richText = parseRichText(payload['rich_text']);
      block.language = String(payload['language'] ?? 'plain text');
    } else if (type === 'to_do') {
      block.richText = parseRichText(payload['rich_text']);
      block.checked = payload['checked'] === true;
    } else if (
      type === 'paragraph' || type === 'heading_1' || type === 'heading_2' || type === 'heading_3' ||
      type === 'quote' || type === 'bulleted_list_item' || type === 'numbered_list_item' ||
      type === 'toggle' || type === 'callout' || type === 'equation'
    ) {
      block.richText = parseRichText(payload['rich_text']);
    }
  }
  return block;
}

/** Parse a paginated result envelope. */
function parsePageResult<T>(json: unknown, parseItem: (raw: Record<string, unknown>) => T): NotionPageResult<T> {
  if (json === null || typeof json !== 'object') return { results: [], nextCursor: null, hasMore: false };
  const rec = json as Record<string, unknown>;
  return {
    results: Array.isArray(rec['results']) ? (rec['results'] as Array<Record<string, unknown>>).map(parseItem) : [],
    nextCursor: typeof rec['next_cursor'] === 'string' ? (rec['next_cursor'] as string) : null,
    hasMore: rec['has_more'] === true,
  };
}
