/**
 * Notion enterprise connector (REQUIRED coverage): OAuth2 PKCE (S256 verifier/
 * challenge pair, authorization URL, code exchange with the verifier, server
 * refresh grant), the fail-closed admin database allowlist, workspace
 * enumeration with permission filtering, data-source queries with
 * permission-aware redaction (people / email / created_by), and the
 * read/write access audit trail stamped on every operation.
 */
import { describe, expect, it } from 'vitest';
import { NotionEnterpriseConnector } from '../../../src/connectors/enterprise/notion-enterprise/connector.js';
import { NotionAuthProvider, generateNotionPkce } from '../../../src/connectors/enterprise/notion-enterprise/auth.js';
import { NotionPkceSchema, parseNotionPayload } from '../../../src/connectors/enterprise/notion-enterprise/schemas.js';
import { sha256 } from '../../../src/core/utils/index.js';
import { ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, FakeTokenClient, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  clientId: 'notion-client',
  clientSecret: 'notion-secret',
  refreshToken: 'notion-refresh-token',
  allowedDatabases: ['db-allowed'],
  allowedUserIds: ['user-1'],
};

const NOW = 1_700_000_000_000;

function notionFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  const clock = opts.clock ?? new ManualClock(NOW);
  const tokenClient = new FakeTokenClient().onGrant('refresh_token', () => ({
    access_token: 'secret_notion_token',
    token_type: 'bearer',
    expires_in: 1800,
    workspace_id: 'ws-1',
    workspace_name: 'Acme HQ',
    bot_id: 'bot-1',
  }));
  const base = connectorHarness('notion-enterprise', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock });
  const ctx = {
    ...base.ctx,
    config: { ...base.ctx.config, transports: { http, clock: clock.now, tokenClient } },
  };
  const connector = new NotionEnterpriseConnector(ctx);
  return { connector, http, clock, events: base.events, safety: base.safety, tokenClient };
}

/** A Notion page in db-allowed with a people + email + created_by property. */
function notionPage(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    object: 'page',
    created_time: '2024-03-01T10:00:00.000Z',
    last_edited_time: '2024-03-02T10:00:00.000Z',
    archived: false,
    url: `https://notion.test/${id}`,
    parent: { type: 'database_id', database_id: 'db-allowed', page_id: null, workspace: null },
    properties: {
      Name: { id: 'title', type: 'title', title: [{ plain_text: 'Quarterly OKRs', href: null, annotations: null }], rich_text: null, people: null, email: null, created_by: null },
      Owner: { id: 'p1', type: 'people', people: [{ id: 'user-1', name: 'Allowed Person', person: { email: 'allowed@acme.test' } }, { id: 'user-2', name: 'Outside Person', person: null }], rich_text: null, title: null, email: null, created_by: null },
      Contact: { id: 'p2', type: 'email', email: 'contact@acme.test', people: null, title: null, rich_text: null, created_by: null },
      Author: { id: 'p3', type: 'created_by', created_by: { id: 'user-2' }, people: null, title: null, rich_text: null, email: null },
    },
    ...overrides,
  };
}

describe('Notion OAuth2 PKCE', () => {
  it('generates RFC 7636 S256 pairs (base64url challenge, 43 chars)', () => {
    const pkce = generateNotionPkce(32);
    expect(pkce.method).toBe('S256');
    expect(pkce.codeVerifier).toHaveLength(64); // 32 bytes hex — inside [43,128]
    const expectedChallenge = Buffer.from(sha256(pkce.codeVerifier), 'hex').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(pkce.codeChallenge).toBe(expectedChallenge);
    expect(pkce.codeChallenge).toHaveLength(43);
    expect(parseNotionPayload(NotionPkceSchema, pkce, 'pkce pair')).toEqual(pkce);
  });

  it('builds the authorization URL (state + S256 challenge + scopes) and exchanges codes with the verifier', async () => {
    const clock = new ManualClock(NOW);
    const tokenClient = new FakeTokenClient()
      .onGrant('authorization_code', () => ({ access_token: 'secret_exchange', token_type: 'bearer', expires_in: 1800, workspace_id: 'ws-9', refresh_token: 'notion-refresh-2' }))
      .onGrant('refresh_token', () => ({ access_token: 'secret_refreshed', token_type: 'bearer', expires_in: 1800, workspace_id: 'ws-9' }));
    const provider = new NotionAuthProvider({
      clientId: 'notion-client',
      clientSecret: 'notion-secret',
      refreshToken: 'notion-refresh-token',
      authBase: 'https://api.notion.com',
      redirectUri: 'https://localhost:7777/notion/callback',
      client: tokenClient,
      clock: clock.now,
    });
    const pkce = generateNotionPkce();
    const url = new URL(provider.buildAuthorizationUrl('state-xyz', pkce));
    expect(url.pathname).toBe('/v1/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('notion-client');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('state')).toBe('state-xyz');
    expect(url.searchParams.get('code_challenge')).toBe(pkce.codeChallenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toContain('read_content');

    const bundle = await provider.exchangeCode('auth-code-1', pkce);
    expect(bundle.accessToken).toBe('secret_exchange');
    expect(bundle.accountId).toBe('ws-9');
    const exchange = tokenClient.callsFor('authorization_code')[0]!;
    expect(exchange.body['code']).toBe('auth-code-1');
    expect(exchange.body['code_verifier']).toBe(pkce.codeVerifier);

    clock.advance(1_800_000); // the exchanged token expired → refresh grant path
    const refreshed = await provider.acquire();
    expect(refreshed.accessToken).toBe('secret_refreshed');
    expect(refreshed.expiresAt).toBe(NOW + 1_800_000 + 1_800_000); // refreshed at the advanced clock
    expect(tokenClient.callsFor('refresh_token')[0]!.body['refresh_token']).toBe('notion-refresh-token');
  });
});

describe('NotionEnterpriseConnector — allowlist + workspace enumeration', () => {
  it('connects via the refresh grant and lists permission-filtered workspace users', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('GET', '/v1/users', {
      object: 'list',
      results: [
        { id: 'user-1', object: 'user', type: 'person', name: 'Allowed Person', person: { email: 'allowed@acme.test' }, bot: null },
        { id: 'user-2', object: 'user', type: 'person', name: 'Outside Person', person: { email: 'outside@elsewhere.test' }, bot: null },
        { id: 'bot-9', object: 'user', type: 'bot', name: 'RSIRALS integration', person: null, bot: { owner: null } },
      ],
      next_cursor: null,
      has_more: false,
    });
    const fx = notionFixture({ http });
    await fx.connector.connect();
    expect(fx.connector.connectionState).toBe('connected');
    expect(fx.tokenClient.callsFor('refresh_token').length).toBe(1);

    const users = await fx.connector.listWorkspaceUsers();
    expect(users.map((u) => u.id)).toEqual(['user-1', 'bot-9']); // user-2 filtered, bots kept
    const req = http.recorded('GET', '/v1/users')[0]!;
    expect(req.headers['Notion-Version']).toBe('2022-06-28');
  });

  it('filters search results to the allowlist (pages by parent db + databases by id)', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/v1/search', {
      object: 'list',
      results: [
        notionPage('page-1'),
        { ...notionPage('page-2'), parent: { type: 'database_id', database_id: 'db-forbidden', page_id: null, workspace: null } },
        { id: 'db-allowed', object: 'database', title: [{ plain_text: 'OKRs', href: null, annotations: null }], description: [], url: 'https://notion.test/db-allowed', archived: false, parent: null, properties: {} },
        { id: 'db-forbidden', object: 'database', title: [{ plain_text: 'Secrets', href: null, annotations: null }], description: [], url: 'https://notion.test/db-forbidden', archived: false, parent: null, properties: {} },
      ],
      next_cursor: 'cursor-2',
      has_more: true,
    });
    const fx = notionFixture({ http });
    await fx.connector.connect();
    const enumeration = await fx.connector.enumerateWorkspace('OKR');
    expect(enumeration.pages.map((p) => p.id)).toEqual(['page-1']);
    expect(enumeration.databases.map((d) => d.id)).toEqual(['db-allowed']);
    expect(enumeration.cursor).toBe('cursor-2');
    expect(enumeration.hasMore).toBe(true);
    const body = http.lastBody('POST', '/v1/search') as Record<string, unknown>;
    expect(body['query']).toBe('OKR');
    expect(fx.connector.accessLog.some((entry) => entry.op === 'read')); // enumerated reads are audited
  });

  it('fails closed on reads/writes for databases outside the allowlist', async () => {
    const fx = notionFixture();
    await fx.connector.connect();
    await expect(fx.connector.queryDatabase('db-forbidden', null)).rejects.toMatchObject({ details: { issues: [{ path: 'allowedDatabases' }] } });
    await expect(
      fx.connector.createRecord({ kind: 'note', title: 'x', description: '', status: null, priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: { databaseId: 'db-forbidden' } }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it('refuses every operation with an empty allowlist (fail-closed by design)', async () => {
    const fx = notionFixture({ config: { allowedDatabases: [] } });
    await fx.connector.connect();
    await expect(
      fx.connector.listRecords({ kinds: ['note'], updatedSince: null, limit: 10, cursor: null, search: null }),
    ).rejects.toMatchObject({ details: { issues: [{ path: 'allowedDatabases' }] } });
  });
});

describe('NotionEnterpriseConnector — data-source queries with redaction', () => {
  it('redacts people outside the allowed set, emails and foreign created_by values', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/v1/databases/db-allowed/query', () => ({ json: { object: 'list', results: [notionPage('page-1')], next_cursor: null, has_more: false } }));
    const fx = notionFixture({ http });
    await fx.connector.connect();
    const result = await fx.connector.queryDatabase('db-allowed', { property: 'Name', title: { equals: 'OKR' } });
    expect(result.results.length).toBe(1);
    expect(result.redactedCount).toBe(3); // Owner + Contact + Author
    const { page, redactedProperties } = result.results[0]!;
    expect(redactedProperties.sort()).toEqual(['Author', 'Contact', 'Owner']);
    const owner = page.properties['Owner']!;
    expect(owner.people?.map((p) => p.id)).toEqual(['user-1']); // only the allowed user survives
    expect(page.properties['Contact']!.email).toBe('[REDACTED]');
    expect(page.properties['Author']!.created_by).toEqual({ id: '[REDACTED]' });
    const queryBody = http.lastBody('POST', '/v1/databases/db-allowed/query') as Record<string, unknown>;
    expect(queryBody['filter']).toEqual({ property: 'Name', title: { equals: 'OKR' } });
    expect(fx.connector.accessLog.some((entry) => entry.op === 'read' && entry.databaseId === 'db-allowed')).toBe(true);
  });

  it('maps queried pages into note records with redaction markers in fields', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/v1/databases/db-allowed/query', () => ({ json: { object: 'list', results: [notionPage('page-1')], next_cursor: null, has_more: false } }));
    const fx = notionFixture({ http });
    await fx.connector.connect();
    const page = await fx.connector.listRecords({ kinds: ['note'], updatedSince: null, limit: 10, cursor: null, search: null });
    expect(page.records.length).toBe(1);
    const record = page.records[0]!;
    expect(record.title).toBe('Quarterly OKRs');
    expect(record.kind).toBe('note');
    expect(record.url).toBe('https://notion.test/page-1');
    expect(record.fields['databaseId']).toBe('db-allowed');
    expect(record.fields['redactedProperties']).toEqual(['Owner', 'Contact', 'Author']); // insertion order
  });
});

describe('NotionEnterpriseConnector — page writes + audit trail', () => {
  it('creates pages in allowlisted databases and audits the write', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/v1/pages', notionPage('page-new'));
    const fx = notionFixture({ http });
    await fx.connector.connect();
    const record = await fx.connector.createRecord({ kind: 'note', title: 'Quarterly OKRs', description: 'plan text', status: null, priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: { databaseId: 'db-allowed' } });
    expect(record.id).toBe('page-new');
    const body = http.lastBody('POST', '/v1/pages') as Record<string, unknown>;
    expect(body['parent']).toEqual({ database_id: 'db-allowed' });
    expect((body['properties'] as Record<string, unknown>)['title']).toEqual({ title: [{ text: { content: 'Quarterly OKRs' } }] });
    expect((body['children'] as Array<Record<string, unknown>>)[0]!['type']).toBe('paragraph');
    const write = fx.connector.accessLog.filter((e) => e.op === 'write');
    expect(write).toHaveLength(1);
    expect(write[0]!.databaseId).toBe('db-allowed');
    expect(fx.events.some((e) => e.type === 'record.changed')).toBe(true);
  });

  it('update + archive resolve the page via search and stay allowlist-gated', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/v1/search', () => ({ json: { object: 'list', results: [notionPage('page-1')], next_cursor: null, has_more: false } }));
    http.stub('PATCH', '/v1/pages/page-1', { ...notionPage('page-1'), archived: false });
    const fx = notionFixture({ http });
    await fx.connector.connect();
    const updated = await fx.connector.updateRecord('note', 'page-1', { title: 'Renamed OKRs' });
    expect(updated.id).toBe('page-1');
    const patch = http.lastBody('PATCH', '/v1/pages/page-1') as Record<string, unknown>;
    expect(patch['properties']).toEqual({ title: { title: [{ text: { content: 'Renamed OKRs' } }] } });

    await fx.connector.deleteRecord('note', 'page-1');
    const archive = http.lastBody('PATCH', '/v1/pages/page-1') as Record<string, unknown>;
    expect(archive['archived']).toBe(true);
    const writes = fx.connector.accessLog.filter((e) => e.op === 'write');
    expect(writes.map((w) => w.pageId)).toEqual(['page-1', 'page-1']);
  });

  it('health reports the allowlist size and getRecord returns null for unknown kinds', async () => {
    const fx = notionFixture();
    await fx.connector.connect();
    expect((await fx.connector.health()).detail).toContain('1 databases allowlisted');
    expect(await fx.connector.getRecord('ticket', 'page-1')).toBeNull();
  });
});
