/**
 * Notion personal connector: implements the core DataConnector port —
 * database queries with filter/sorts + cursor pagination, page get/create/
 * update/archive, paginated block-tree reads (walked into markdown) + block
 * appends, the search endpoint, schema introspection (properties → field
 * types), and incremental sync by last_edited_time cursor. Deletes map to
 * archive (Notion's only tombstone) behind the safety gate.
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
import { NotionHttpClient, type NotionBlock, type NotionDatabase, type NotionPage, type NotionPlatformClient } from './client.js';
import { fetchHttpFetch } from '../data-core/http.js';
import { mapNotionPage, recordToNotionProperties, notionBlocksToMarkdown, markdownToNotionBlocks, introspectDatabase, type NotionFieldDescriptor } from './mappers.js';

/** Notion connector config. */
export interface NotionConnectorConfig {
  /** Default database for listRecords/createRecord (required unless parentId given). */
  databaseId?: string;
  /** Max block-tree walk depth for descriptions (default 4). */
  maxBlockDepth?: number;
}

/** Connector options. */
export interface NotionConnectorOptions extends DataConnectorBaseOptions {
  client?: NotionPlatformClient;
}

/** Parse the notion config record. */
export function parseNotionConfig(config: Record<string, unknown>): NotionConnectorConfig {
  const databaseId = config['databaseId'];
  const maxBlockDepth = config['maxBlockDepth'];
  return {
    databaseId: typeof databaseId === 'string' && databaseId.length > 0 ? databaseId : undefined,
    maxBlockDepth: typeof maxBlockDepth === 'number' && Number.isFinite(maxBlockDepth) && maxBlockDepth > 0 ? maxBlockDepth : 4,
  };
}

/** Capabilities. */
export function notionCapabilities(): ConnectorCapabilities {
  return {
    sendMessages: false,
    receiveMessages: false,
    typing: false,
    threads: false,
    reactions: false,
    presence: false,
    channelEnumeration: true,
    editMessages: true,
    deleteMessages: true,
    mentionLookup: false,
    dataRecords: true,
    fileUpload: false,
    history: true,
    maxMessageLength: 0,
    maxAttachments: 0,
    maxFileSizeBytes: 0,
  };
}

/**
 * NotionConnector — the personal Notion DataConnector.
 */
export class NotionConnector extends BaseDataConnector implements DataConnector {
  readonly capabilities = notionCapabilities();
  readonly metadata: ConnectorMetadata = {
    platformId: 'notion',
    displayName: 'Notion (personal)',
    description: 'Personal Notion: databases, pages, blocks, search, schema introspection',
    mode: 'personal',
    version: '1.0.0',
    authKinds: ['oauth2-pkce'],
    features: ['database-query', 'pages', 'blocks', 'search', 'schema-introspection', 'rich-text-markdown'],
    docsUrl: 'https://developers.notion.com/reference',
  };

  readonly config: NotionConnectorConfig;
  private readonly client: NotionPlatformClient;
  private schemaCache = new Map<string, NotionDatabase>();

  constructor(ctx: ConnectorContext, opts: NotionConnectorOptions = {}) {
    super(ctx, 'notion', { ...dataOptionsFromConfig(ctx.config), ...opts });
    this.config = parseNotionConfig(ctx.config);
    this.client = opts.client ?? new NotionHttpClient({ auth: ctx.auth, fetch: fetchHttpFetch, now: () => this.clock.now() });
  }

  /* ---------------- DataConnector: reads ---------------- */

  /** Query the configured database (filter/sorts + cursor pagination). */
  async listRecords(query: RecordQuery, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    const dbId = this.databaseIdFor(query);
    const db = await this.schemaFor(dbId, signal);
    const filter = query.search !== null
      ? { property: titlePropertyOf(db), title: { contains: query.search } }
      : undefined;
    const page = await this.client.queryDatabase(
      dbId,
      {
        filter,
        ...(query.updatedSince !== null ? { sorts: [{ property: 'last_edited_time', direction: 'descending' as const }] } : {}),
        pageSize: query.limit,
        startCursor: query.cursor,
      },
      signal,
    );
    const records: NormalizedRecord[] = [];
    for (const notionPage of page.results) {
      const record = mapNotionPage(notionPage, db);
      if (query.updatedSince !== null && record.updatedAt < query.updatedSince) continue;
      records.push(record);
    }
    return {
      records,
      cursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  /** Fetch one page (block tree walked into markdown description). */
  async getRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<NormalizedRecord | null> {
    this.requireActive();
    this.assertKind(kind);
    const page = await this.client.getPage(id, signal);
    if (page === null) return null;
    const db = page.parentId !== null ? await this.schemaFor(page.parentId, signal) : null;
    const record = mapNotionPage(page, db);
    const blocks = await this.readBlockTree(id, this.config.maxBlockDepth ?? 4, signal);
    if (blocks.length > 0) {
      return { ...record, description: `${record.description}${record.description.length > 0 ? '\n' : ''}${notionBlocksToMarkdown(blocks)}` };
    }
    return record;
  }

  /* ---------------- DataConnector: writes ---------------- */

  /** createRecord = create a page in the database (policy gated). */
  async createRecord(input: CreateRecordInput, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    const dbId = input.parentId ?? this.config.databaseId;
    if (dbId === undefined) {
      throw new ConnectorValidationError('notion createRecord requires a database (parentId or config.databaseId)', 'notion', [
        { path: 'parentId', message: 'database id required' },
      ]);
    }
    const db = await this.schemaFor(dbId, signal);
    await this.authorize('connector.notion.createPage', {
      databaseId: dbId,
      title: input.title.slice(0, 200),
      labels: input.labels,
    });
    const properties = recordToNotionProperties(
      {
        title: input.title,
        description: input.description,
        labels: input.labels,
        status: input.status ?? null,
      },
      db,
    );
    const children: Array<Record<string, unknown>> = [];
    const bodyBlocks = (input.fields ?? {})['bodyBlocks'];
    if (Array.isArray(bodyBlocks)) {
      children.push(...(bodyBlocks as Array<Record<string, unknown>>));
    } else if (typeof (input.fields ?? {})['bodyMarkdown'] === 'string') {
      children.push(...markdownToNotionBlocks((input.fields as { bodyMarkdown: string })['bodyMarkdown']));
    }
    const created = await this.client.createPage({ parentDatabaseId: dbId, properties, children }, signal);
    const record = mapNotionPage(created, db);
    await this.fireRecordChange(record, 'created');
    return record;
  }

  /** updateRecord — property patches (title/description/labels/status). */
  async updateRecord(kind: RecordKind, id: string, patch: RecordPatch, signal?: AbortSignal): Promise<NormalizedRecord> {
    this.requireActive();
    this.assertKind(kind);
    const existing = await this.client.getPage(id, signal);
    if (existing === null) {
      throw new ConnectorValidationError(`notion page '${id}' not found`, 'notion', [{ path: 'id', message: 'unknown page' }]);
    }
    const db = existing.parentId !== null ? await this.schemaFor(existing.parentId, signal) : null;
    const fp = patch.fieldPatch ?? {};
    const properties = recordToNotionProperties(
      {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.labels !== undefined ? { labels: patch.labels } : {}),
        ...(fp['status'] !== undefined && typeof fp['status'] === 'string' ? { status: fp['status'] } : {}),
      },
      db,
    );
    if (Object.keys(properties).length > 0) {
      await this.authorize('connector.notion.updatePage', { id, fields: Object.keys(properties) });
    }
    if (typeof fp['appendMarkdown'] === 'string') {
      await this.authorize('connector.notion.appendBlocks', { id, bytes: (fp['appendMarkdown'] as string).length });
      await this.client.appendBlockChildren(id, markdownToNotionBlocks(fp['appendMarkdown']), signal);
    }
    const updated = await this.client.updatePage(id, { properties }, signal);
    const record = mapNotionPage(updated, db);
    await this.fireRecordChange(record, 'updated');
    return record;
  }

  /** deleteRecord = archive (Notion's tombstone; policy gated). */
  async deleteRecord(kind: RecordKind, id: string, signal?: AbortSignal): Promise<void> {
    this.requireActive();
    this.assertKind(kind);
    await this.authorize('connector.notion.archivePage', { id, mapping: 'archive' });
    const archived = await this.client.updatePage(id, { archived: true }, signal);
    const db = archived.parentId !== null ? await this.schemaFor(archived.parentId, signal) : null;
    const record = mapNotionPage(archived, db);
    await this.fireRecordChange({ ...record, deletedAt: this.clock.now() }, 'deleted');
  }

  /* ---------------- Notion-specific surface ---------------- */

  /** Search pages/databases. */
  async search(opts: { query: string; object?: 'page' | 'database'; limit?: number }, signal?: AbortSignal): Promise<RecordPage> {
    this.requireActive();
    const results = await this.client.search(
      {
        query: opts.query,
        ...(opts.object !== undefined ? { filter: { property: 'object', value: opts.object } } : {}),
        pageSize: opts.limit ?? 20,
      },
      signal,
    );
    const records: NormalizedRecord[] = [];
    for (const item of results.results) {
      // pages carry createdTime; databases (title/properties shape) do not
      if ('createdTime' in item) {
        const page = item as NotionPage;
        const db = page.parentId !== null ? await this.schemaFor(page.parentId, signal) : null;
        records.push(mapNotionPage(page, db));
      }
    }
    return { records, cursor: results.nextCursor, hasMore: results.hasMore };
  }

  /** Database schema introspection (properties → field descriptors). */
  async describeDatabase(databaseId?: string, signal?: AbortSignal): Promise<{ database: NotionDatabase; fields: NotionFieldDescriptor[] }> {
    this.requireActive();
    const id = databaseId ?? this.config.databaseId;
    if (id === undefined) {
      throw new ConnectorValidationError('notion describeDatabase requires a database id', 'notion', [
        { path: 'databaseId', message: 'database id required' },
      ]);
    }
    const db = await this.schemaFor(id, signal, true);
    return { database: db, fields: introspectDatabase(db) };
  }

  /** Read a page's block tree (paginated walk, depth-limited). */
  async readBlockTree(pageId: string, maxDepth = 4, signal?: AbortSignal): Promise<NotionBlock[]> {
    this.requireActive();
    const walk = async (blockId: string, depth: number): Promise<NotionBlock[]> => {
      const out: NotionBlock[] = [];
      let cursor: string | null = null;
      do {
        const page = await this.client.listBlockChildren(blockId, { startCursor: cursor }, signal);
        for (const block of page.results) {
          if (block.hasChildren && depth > 0) {
            block.children = await walk(block.id, depth - 1);
          }
          out.push(block);
        }
        cursor = page.nextCursor;
      } while (cursor !== null);
      return out;
    };
    return walk(pageId, maxDepth);
  }

  /** Append markdown blocks to a page. */
  async appendMarkdown(pageId: string, markdown: string, signal?: AbortSignal): Promise<NotionBlock[]> {
    this.requireActive();
    await this.authorize('connector.notion.appendBlocks', { pageId, bytes: markdown.length });
    return this.client.appendBlockChildren(pageId, markdownToNotionBlocks(markdown), signal);
  }

  /* ---------------- lifecycle + sync ---------------- */

  /** Probe: users/me. */
  protected async probe(signal?: AbortSignal): Promise<void> {
    await this.client.getMe(signal);
  }

  /** Incremental sync: query the database sorted by last_edited_time. */
  protected async runSync(signal?: AbortSignal): Promise<string | null> {
    const dbId = this.config.databaseId;
    if (dbId === undefined) return null;
    const cursor = await this.tracker.current();
    const db = await this.schemaFor(dbId, signal);
    const page = await this.client.queryDatabase(
      dbId,
      {
        sorts: [{ property: 'last_edited_time', direction: 'descending' }],
        pageSize: 50,
      },
      signal,
    );
    let latest: string | null = null;
    for (const notionPage of page.results) {
      const record = mapNotionPage(notionPage, db);
      await this.fireRecordChange(record, notionPage.archived ? 'deleted' : 'updated');
      if (latest === null || notionPage.lastEditedTime > latest) {
        latest = notionPage.lastEditedTime;
      }
    }
    void cursor;
    return latest !== null ? `edited:${latest}` : null;
  }

  /** Load + cache the database schema. */
  private async schemaFor(databaseId: string, signal?: AbortSignal, force = false): Promise<NotionDatabase> {
    const cached = this.schemaCache.get(databaseId);
    if (cached !== undefined && !force) return cached;
    const db = await this.client.getDatabase(databaseId, signal);
    if (db === null) {
      throw new ConnectorValidationError(`notion database '${databaseId}' not found`, 'notion', [
        { path: 'databaseId', message: 'unknown database (shared with the integration?)' },
      ]);
    }
    this.schemaCache.set(databaseId, db);
    return db;
  }

  /** Resolve the database for a listing (config-driven; search filters inside it). */
  private databaseIdFor(_query: RecordQuery): string {
    void _query;
    if (this.config.databaseId !== undefined) return this.config.databaseId;
    throw new ConnectorValidationError('notion listing requires config.databaseId', 'notion', [
      { path: 'databaseId', message: 'database id required' },
    ]);
  }

  /** Reject non-doc/task kinds. */
  private assertKind(kind: RecordKind): void {
    if (kind !== 'doc' && kind !== 'task') {
      throw new ConnectorValidationError(
        `notion serves 'doc' and 'task' records (requested '${kind}')`,
        'notion',
        [{ path: 'kind', message: 'expected doc or task' }],
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* OAuth2 wiring                                                       */
/* ------------------------------------------------------------------ */

/** Find (or default) the title property name of a database. */
function titlePropertyOf(db: NotionDatabase): string {
  const title = db.properties.find((p) => p.type === 'title');
  return title?.name ?? 'title';
}

/** Standard Notion personal scopes. */
export const NOTION_SCOPES: readonly string[] = ['read_content', 'update_content', 'read_user', 'insert_content'];

/** Build the OAuth2+PKCE flow for Notion (public integration). */
export function notionOAuthFlow(config: {
  clientId: string;
  redirectUri: string;
  scopes?: readonly string[];
  prompt: (url: string) => void;
  http: OAuthHttpClient;
  now?: () => number;
}): OAuth2PkceFlow {
  const provider: OAuth2ProviderConfig = {
    platformId: 'notion',
    clientId: config.clientId,
    authorizationEndpoint: 'https://api.notion.com/v1/oauth/authorize',
    tokenEndpoint: 'https://api.notion.com/v1/oauth/token',
    redirectUri: config.redirectUri,
    scopes: config.scopes ?? NOTION_SCOPES,
  };
  return new OAuth2PkceFlow(provider, ({ url }) => config.prompt(url), config.now ?? Date.now);
}
