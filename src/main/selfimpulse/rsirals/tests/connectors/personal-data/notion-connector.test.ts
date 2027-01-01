/**
 * Notion connector specs (offline, scripted HttpFetch): database queries with
 * server-side title filters + cursor pagination, page mapping through the
 * introspected schema (title/status/priority/labels/timing), page create with
 * markdown body blocks, property patches + block appends, archive-as-delete
 * (policy gated + denied), search, schema introspection, block-tree walking
 * into markdown, and last_edited_time-cursor incremental sync.
 */
import { describe, expect, it } from 'vitest';
import { NotionConnector, notionCapabilities, NOTION_SCOPES, notionOAuthFlow } from '../../../src/connectors/personal/notion/index.js';
import { NotionHttpClient } from '../../../src/connectors/personal/notion/client.js';
import { dataHarness, dataSafetyHarness, denyPolicy, FakeDataHttp, expectRejection, freezeSyncLoop, waitFor } from './helpers.js';
import { ConnectorPolicyDeniedError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { ScriptedOAuthHttpClient, tokenResponsePayload } from '../../../src/connectors/core/mock-kit/fake-auth.js';

/** A rich-text array fixture. */
function richText(content: string): Array<Record<string, unknown>> {
  return [{ type: 'text', text: { content }, plain_text: content, annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' } }];
}

/** The shared database schema fixture. */
const DATABASE_JSON = {
  object: 'database',
  id: 'db-1',
  title: richText('Task tracker'),
  description: [],
  url: 'https://notion.so/db1',
  parent: { type: 'workspace', workspace: true },
  properties: {
    Name: { id: 'title', type: 'title', title: {} },
    Status: { id: 's1', type: 'status', status: { options: [{ name: 'Backlog', color: 'gray' }, { name: 'In progress', color: 'blue' }, { name: 'Done', color: 'green' }] } },
    Priority: { id: 'p1', type: 'select', select: { options: [{ name: 'High', color: 'red' }, { name: 'Low', color: 'default' }] } },
    Tags: { id: 't1', type: 'multi_select', multi_select: { options: [{ name: 'alpha', color: 'default' }, { name: 'beta', color: 'yellow' }] } },
    When: { id: 'w1', type: 'date', date: {} },
    Notes: { id: 'n1', type: 'rich_text', rich_text: {} },
    Done: { id: 'c1', type: 'checkbox', checkbox: {} },
  },
};

/** A Notion page JSON fixture. */
function pageJson(id: string, title: string, opts: { status?: string; priority?: string; tags?: string[]; archived?: boolean; edited?: string } = {}): Record<string, unknown> {
  return {
    object: 'page',
    id,
    created_time: '2026-02-01T08:00:00Z',
    last_edited_time: opts.edited ?? '2026-02-05T09:00:00Z',
    archived: opts.archived === true,
    url: `https://notion.so/${id}`,
    parent: { database_id: 'db-1' },
    properties: {
      Name: { id: 'title', type: 'title', title: richText(title) },
      ...(opts.status !== undefined ? { Status: { id: 's1', type: 'status', status: { name: opts.status, color: 'blue' } } } : {}),
      ...(opts.priority !== undefined ? { Priority: { id: 'p1', type: 'select', select: { name: opts.priority, color: 'red' } } } : {}),
      ...(opts.tags !== undefined ? { Tags: { id: 't1', type: 'multi_select', multi_select: opts.tags.map((name) => ({ name, color: 'default' })) } } : {}),
      When: { id: 'w1', type: 'date', date: { start: '2026-03-02T10:00:00.000Z', end: null, time_zone: null } },
      Notes: { id: 'n1', type: 'rich_text', rich_text: richText('the notes body') },
    },
  };
}

/** Wire the standard Notion route set. */
function wireNotionRoutes(http: FakeDataHttp): void {
  http
    .stub('GET', '/v1/users/me', { object: 'user', id: 'bot-1', name: 'Spec Bot', type: 'bot' })
    .stub('GET', '/v1/databases/db-1', DATABASE_JSON)
    .stub('GET', '/v1/pages/p-1', pageJson('p-1', 'First page', { status: 'In progress', priority: 'High', tags: ['alpha', 'beta'] }))
    .stub('GET', '/v1/pages/p-2', pageJson('p-2', 'Second page', { status: 'Done' }))
    .route('POST', '/v1/databases/db-1/query', (call) => {
      const body = call.body as { start_cursor?: string | null; filter?: { property: string; title?: { contains: string } } };
      const search = body.filter?.title?.contains;
      if (search === 'Second') return { json: { results: [pageJson('p-2', 'Second page', { status: 'Done' })], has_more: false } };
      if (body.start_cursor === 'cursor-2') return { json: { results: [pageJson('p-3', 'Third page')], has_more: false } };
      return { json: { results: [pageJson('p-1', 'First page', { status: 'In progress', priority: 'High', tags: ['alpha', 'beta'] })], has_more: true, next_cursor: 'cursor-2' } };
    })
    .route('GET', '/v1/blocks/p-1/children', (call) => {
      const cursor = call.url.searchParams.get('start_cursor');
      if (cursor === 'blocks-2') {
        return { json: { results: [{ id: 'b-4', type: 'code', has_children: false, archived: false, code: { rich_text: richText('const x = 1;'), language: 'typescript' } }], has_more: false } };
      }
      return {
        json: {
          results: [
            { id: 'b-1', type: 'heading_1', has_children: false, archived: false, heading_1: { rich_text: richText('The heading') } },
            { id: 'b-2', type: 'to_do', has_children: true, archived: false, to_do: { rich_text: richText('A task item'), checked: true } },
          ],
          has_more: true,
          next_cursor: 'blocks-2',
        },
      };
    })
    .stub('GET', '/v1/blocks/b-2/children', {
      results: [{ id: 'b-3', type: 'bulleted_list_item', has_children: false, archived: false, bulleted_list_item: { rich_text: richText('nested bullet') } }],
      has_more: false,
    })
    .route('POST', '/v1/search', (call) => {
      const body = call.body as { filter?: { value: string } };
      if (body.filter?.value === 'database') {
        return { json: { results: [{ object: 'database', id: 'db-9', title: richText('Other database'), description: [], url: 'https://notion.so/db9', parent: { workspace: true }, properties: {} }], has_more: false } };
      }
      return {
        json: {
          results: [
            { object: 'database', id: 'db-9', title: richText('Other database'), description: [], url: 'https://notion.so/db9', parent: { workspace: true }, properties: {} },
            pageJson('p-1', 'First page', { status: 'In progress', priority: 'High', tags: ['alpha'] }),
          ],
          has_more: false,
        },
      };
    });
}

describe('Notion personal connector', () => {
  function makeNotion(http: FakeDataHttp, opts: { safety?: ReturnType<typeof dataSafetyHarness>; config?: Record<string, unknown> } = {}): {
    connector: NotionConnector;
    harness: ReturnType<typeof dataHarness>;
  } {
    const harness = dataHarness('notion', { databaseId: 'db-1', ...(opts.config ?? {}) }, { safety: opts.safety });
    freezeSyncLoop(harness);
    const connector = new NotionConnector(harness.ctx, {
      client: new NotionHttpClient({ auth: harness.auth, fetch: (call) => http.call(call) }),
    });
    return { connector, harness };
  }

  it('exposes capabilities, metadata and the OAuth2 scopes', () => {
    const caps = notionCapabilities();
    expect(caps.dataRecords).toBe(true);
    expect(NOTION_SCOPES).toContain('read_content');
    const { connector } = makeNotion(new FakeDataHttp());
    expect(connector.metadata.platformId).toBe('notion');
    expect(connector.metadata.features).toContain('rich-text-markdown');
  });

  it('queries the database with cursor pagination and schema-driven mapping', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    const { connector } = makeNotion(http);
    await connector.connect();

    const page1 = await connector.listRecords({ kinds: ['task', 'doc'], limit: 10, cursor: null, updatedSince: null, search: null });
    expect(page1.records.map((r) => r.id)).toEqual(['p-1']);
    expect(page1.cursor).toBe('cursor-2');
    expect(page1.hasMore).toBe(true);
    const record = page1.records[0]!;
    expect(record.kind).toBe('task'); // status-bearing page
    expect(record.title).toBe('First page');
    expect(record.status).toBe('in-progress');
    expect(record.priority).toBe('high');
    expect(record.labels).toEqual(['alpha', 'beta']);
    expect(record.timing?.startAt).toBe(Date.parse('2026-03-02T10:00:00.000Z'));
    expect(record.description).toBe('the notes body');

    const page2 = await connector.listRecords({ kinds: ['task', 'doc'], limit: 10, cursor: 'cursor-2', updatedSince: null, search: null });
    expect(page2.records.map((r) => r.id)).toEqual(['p-3']);
    expect(page2.cursor).toBeNull();

    // server-side title filter passes through as Notion filter syntax
    await connector.listRecords({ kinds: ['task'], limit: 10, cursor: null, updatedSince: null, search: 'Second' });
    const queryBody = http.bodies('POST', '/v1/databases/db-1/query').at(-1) as { filter: { property: string; title: { contains: string } } };
    expect(queryBody.filter).toEqual({ property: 'Name', title: { contains: 'Second' } });
    // updatedSince drives the last_edited_time sort
    await connector.listRecords({ kinds: ['task'], limit: 10, cursor: null, updatedSince: 1, search: null });
    const sortedBody = http.bodies('POST', '/v1/databases/db-1/query').at(-1) as { sorts: Array<{ property: string; direction: string }> };
    expect(sortedBody.sorts[0]).toEqual({ property: 'last_edited_time', direction: 'descending' });
  });

  it('fetches one page with its block tree walked into markdown', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    const { connector } = makeNotion(http);
    await connector.connect();

    const record = await connector.getRecord('doc', 'p-1');
    expect(record!.title).toBe('First page');
    expect(record!.description).toContain('the notes body');
    expect(record!.description).toContain('# The heading');
    expect(record!.description).toContain('- [x] A task item');
    expect(record!.description).toContain('  - nested bullet');
    expect(record!.description).toContain('```typescript');

    expect(await connector.getRecord('doc', 'missing-page')).toBeNull();
    await expectRejection(connector.getRecord('note', 'p-1'), ConnectorValidationError);
  });

  it('creates pages with properties from the schema and markdown body blocks', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    http.route('POST', '/v1/pages', (call) => {
      const body = call.body as { properties: { Name: { title: Array<{ plain_text: string }> } } };
      const title = body.properties.Name.title[0]!.plain_text;
      return { json: pageJson('p-new', title, { status: 'In progress' }) };
    });
    const { connector } = makeNotion(http);
    await connector.connect();

    const created = await connector.createRecord({
      kind: 'task',
      title: 'Fresh task',
      description: 'The description text',
      status: 'done',
      priority: 'none',
      assignees: [],
      labels: ['alpha'],
      parentId: 'db-1',
      timing: null,
      fields: { bodyMarkdown: '# Heading\n\n- item one\n- [ ] a todo\n' },
    });
    expect(created.id).toBe('p-new');
    const body = http.bodies('POST', '/v1/pages')[0] as {
      parent: { database_id: string };
      properties: Record<string, unknown>;
      children: Array<Record<string, unknown>>;
    };
    expect(body.parent).toEqual({ database_id: 'db-1' });
    const props = body.properties as Record<string, { title?: Array<{ text: { content: string } }>; multi_select?: Array<{ name: string }>; rich_text?: unknown[]; status?: { name: string } }>;
    expect(props['Name'].title![0]!.text.content).toBe('Fresh task');
    expect(props['Tags'].multi_select).toEqual([{ name: 'alpha' }]);
    expect(props['Notes'].rich_text).toBeDefined();
    expect(props['Status'].status).toEqual({ name: 'Done' });
    expect(body.children.map((c) => c['type'])).toEqual(['heading_1', 'bulleted_list_item', 'to_do']);
  });

  it('patches properties and appends markdown blocks through updateRecord', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    http.route('PATCH', '/v1/pages/p-1', (call) => {
      const body = call.body as { properties?: { Name?: { title: Array<{ plain_text: string }> } } };
      return { json: pageJson('p-1', body.properties?.Name?.title[0]?.plain_text ?? 'First page', { status: 'Done' }) };
    });
    http.stub('PATCH', '/v1/blocks/p-1/children', { results: [], has_more: false });
    const { connector } = makeNotion(http);
    await connector.connect();

    const updated = await connector.updateRecord('doc', 'p-1', {
      title: 'Renamed page',
      fieldPatch: { appendMarkdown: '## Added section\n\nwith a paragraph' },
    });
    expect(updated.id).toBe('p-1');
    const appendBody = http.bodies('PATCH', '/v1/blocks/p-1/children')[0] as { children: Array<Record<string, unknown>> };
    expect(appendBody.children[0]).toMatchObject({ type: 'heading_2' });
    const patchBody = http.bodies('PATCH', '/v1/pages/p-1')[0] as { properties: { Name: { title: Array<{ text: { content: string } }> } } };
    expect(patchBody.properties.Name.title[0]!.text.content).toBe('Renamed page');
  });

  it('archives pages as deletes behind the policy gate and blocks when denied', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    http.route('PATCH', '/v1/pages/p-1', (call) => {
      const body = call.body as { archived?: boolean };
      return { json: pageJson('p-1', 'First page', { archived: body.archived === true }) };
    });
    const { connector } = makeNotion(http);
    await connector.connect();
    await connector.deleteRecord('doc', 'p-1');
    expect(http.bodies('PATCH', '/v1/pages/p-1')[0]).toEqual({ archived: true });

    const deniedSafety = dataSafetyHarness(denyPolicy('connector.notion.archivePage'));
    const deniedHttp = new FakeDataHttp();
    wireNotionRoutes(deniedHttp);
    const denied = makeNotion(deniedHttp, { safety: deniedSafety });
    await denied.connector.connect();
    await expectRejection(denied.connector.deleteRecord('doc', 'p-1'), ConnectorPolicyDeniedError, 'policy denied');
    expect(deniedHttp.recorded('PATCH', '/v1/pages/p-1')).toHaveLength(0);
  });

  it('searches pages and databases (databases are not page records)', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    const { connector } = makeNotion(http);
    await connector.connect();

    const results = await connector.search({ query: 'First' });
    expect(results.records.map((r) => r.id)).toEqual(['p-1']);
    const body = http.bodies('POST', '/v1/search')[0] as { query: string; page_size: number };
    expect(body.query).toBe('First');

    const filtered = await connector.search({ query: 'tracker', object: 'database' });
    expect(filtered.records).toEqual([]);
    const filterBody = http.bodies('POST', '/v1/search')[1] as { filter: { property: string; value: string } };
    expect(filterBody.filter).toEqual({ property: 'object', value: 'database' });
  });

  it('introspects the database schema into field descriptors', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    const { connector } = makeNotion(http);
    await connector.connect();

    const { database, fields } = await connector.describeDatabase('db-1');
    expect(database.title).toBe('Task tracker');
    const byName = new Map(fields.map((f) => [f.property, f]));
    expect(byName.get('Name')!.mapsTo).toBe('title');
    expect(byName.get('Tags')!.mapsTo).toBe('labels');
    expect(byName.get('Status')!.mapsTo).toBe('status');
    expect(byName.get('Priority')!.mapsTo).toBe('priority');
    expect(byName.get('When')!.mapsTo).toBe('timing');
    expect(byName.get('Status')!.options).toEqual(['Backlog', 'In progress', 'Done']);
    expect(byName.get('Notes')!.mapsTo).toBe('field');

    await expectRejection(connector.describeDatabase('db-none'), ConnectorValidationError, 'not found');
  });

  it('syncs incrementally by last_edited_time with cursor resume', async () => {
    const http = new FakeDataHttp();
    wireNotionRoutes(http);
    http.route('POST', '/v1/databases/db-1/query', (call) => {
      const body = call.body as { sorts?: Array<{ property: string }> };
      if (body.sorts?.[0]?.property === 'last_edited_time') {
        return {
          json: {
            results: [
              pageJson('p-1', 'First page', { status: 'In progress', edited: '2026-02-05T10:00:00Z' }),
              pageJson('p-archived', 'Old page', { archived: true, edited: '2026-02-05T08:00:00Z' }),
            ],
            has_more: false,
          },
        };
      }
      return { json: { results: [], has_more: false } };
    });
    const { connector } = makeNotion(http);
    await connector.connect();
    // the parked background sync ran the sorted query
    await waitFor(async () => (await connector.currentCursor()) === 'edited:2026-02-05T10:00:00Z');

    const received: Array<{ change: string; id: string }> = [];
    connector.watchRecords(({ record, change }) => {
      received.push({ change, id: record.id });
    });
    await connector.syncOnce();
    expect(received).toContainEqual({ change: 'updated', id: 'p-1' });
    expect(received).toContainEqual({ change: 'deleted', id: 'p-archived' });
  });

  it('exposes the OAuth2 PKCE flow wiring with Notion scopes', async () => {
    const prompts: string[] = [];
    const http = new ScriptedOAuthHttpClient([
      { status: 200, json: tokenResponsePayload({ accessToken: 'secret_notion', refreshToken: null, expiresInS: 3600, scope: 'read_content' }) },
    ]);
    const flow = notionOAuthFlow({ clientId: 'cid', redirectUri: 'http://localhost/cb', prompt: (url) => prompts.push(url), http });
    const { url, state, pkce } = flow.start();
    expect(url).toContain('api.notion.com/v1/oauth/authorize');
    expect(url).toContain('code_challenge_method=S256');
    expect(pkce.method).toBe('S256');
    const bundle = await flow.complete('the-code', state, http);
    expect(bundle.accessToken).toBe('secret_notion');
  });
});
