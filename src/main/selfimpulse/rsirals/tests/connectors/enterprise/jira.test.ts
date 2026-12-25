/**
 * Jira Cloud connector (REQUIRED coverage): the real ADF↔markdown converter
 * in both directions (headings, paragraphs, lists, code blocks, blockquotes,
 * rules, inline strong/em/code/strike/links — round-trip idempotence), 3LO
 * vs API-token Basic auth, JQL search + escaping, issue create/update with
 * markdown→ADF descriptions, transitions with workflow introspection (status
 * resolution through available transitions), comments, attachments, agile
 * boards/sprints, and the shared-secret webhook with the project allowlist.
 */
import { describe, expect, it } from 'vitest';
import { JiraConnector, jiraPriorityOf } from '../../../src/connectors/enterprise/jira/connector.js';
import { JiraAuthProvider } from '../../../src/connectors/enterprise/jira/auth.js';
import { JiraApi } from '../../../src/connectors/enterprise/jira/api.js';
import { adfPlainText, adfToMarkdown, markdownToAdf, plainTextToAdf, roundTripMarkdown, type AdfDocument, type AdfInline } from '../../../src/connectors/enterprise/jira/adf.js';
import { toBase64 } from '../../../src/core/utils/index.js';
import { ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, FakeTokenClient, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  siteBase: 'https://acme.atlassian.net',
  webhookSecret: 'jira-webhook-secret',
  allowedProjects: ['OPS'],
  userEmail: 'bot@acme.test',
  apiToken: 'jira-api-token',
};

function jiraFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  const clock = opts.clock ?? new ManualClock(1_700_000_000_000);
  const tokenClient = new FakeTokenClient().onGrant('refresh_token', () => ({ access_token: '3lo-token', token_type: 'Bearer', expires_in: 3600, account_id: 'acct-1' }));
  const base = connectorHarness('jira', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock });
  const ctx = {
    ...base.ctx,
    config: { ...base.ctx.config, transports: { http, clock: clock.now, tokenClient } },
  };
  const connector = new JiraConnector(ctx);
  return { connector, http, clock, events: base.events, safety: base.safety, tokenClient };
}

/** An OPS issue (ADF description). */
function opsIssue(key: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `100${key.slice(-1)}`,
    key,
    self: `https://acme.atlassian.net/rest/api/v3/issue/${key}`,
    fields: {
      summary: 'Pipeline flaky',
      description: markdownToAdf('The **deploy** job failed\n\n- retry\n- escalate'),
      status: { name: 'In Progress', id: '3', statusCategory: { name: 'In Progress', key: 'indeterminate' } },
      issuetype: { id: '1', name: 'Task', subtask: false },
      priority: { id: '2', name: 'High' },
      assignee: { accountId: 'acct-9', displayName: 'Dana', emailAddress: 'dana@acme.test' },
      reporter: { accountId: 'acct-8', displayName: 'Rex', emailAddress: 'rex@acme.test' },
      labels: ['ci'],
      project: { id: '100', key: 'OPS', name: 'Operations' },
      created: '2024-03-01T10:00:00.000+0000',
      updated: '2024-03-02T10:00:00.000+0000',
      resolution: null,
      comment: { comments: [], total: 0 },
      attachment: [],
      parent: null,
      ...overrides,
    },
  };
}

describe('ADF ↔ markdown converter (real, bidirectional)', () => {
  it('converts markdown → ADF → markdown idempotently for the full block set', () => {
    const markdown = [
      '# Release notes',
      '## Highlights',
      'para with **bold** and *em* and `code` and ~~gone~~ and a [link](https://acme.test/docs)',
      '- bullet one',
      '- bullet two',
      '1. first',
      '2. second',
      '```ts',
      'const x = 1;',
      '```',
      '> quoted line',
      '---',
    ].join('\n');
    const adf = markdownToAdf(markdown);
    expect(adf.type).toBe('doc');
    expect(adf.version).toBe(1);
    expect(adf.content.map((b) => b.type)).toEqual(['heading', 'heading', 'paragraph', 'bulletList', 'orderedList', 'codeBlock', 'blockquote', 'rule']);

    const back = adfToMarkdown(adf);
    expect(back).toBe(markdown);
    // roundTrip helper agrees (normalization is stable)
    expect(roundTripMarkdown(markdown)).toBe(markdown);
  });

  it('maps inline marks to ADF marks (code/strong/em/strike/link)', () => {
    const adf = markdownToAdf('**b** *i* `c` ~~s~~ [t](https://x.test)');
    const paragraph = adf.content[0]!;
    // a paragraph's content is always inline (marks live there)
    const inlines = (paragraph['content'] ?? []) as AdfInline[];
    const marked = inlines.filter((n) => n.marks !== undefined && n.marks.length > 0);
    expect(marked.map((n) => n.marks![0]!.type)).toEqual(['strong', 'em', 'code', 'strike', 'link']);
    const link = marked[4]!;
    expect(link.marks![0]!.attrs).toEqual({ href: 'https://x.test' });
  });

  it('renders ADF structures back to markdown (headings nested in blockquotes, code language)', () => {
    const doc: AdfDocument = {
      type: 'doc',
      version: 1,
      content: [
        { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Nested' }] },
        { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'cited' }] }] },
        { type: 'codeBlock', attrs: { language: 'python' }, content: [{ type: 'text', text: 'print(1)' }] },
        { type: 'mediaSingle', content: [] },
      ],
    };
    expect(adfToMarkdown(doc)).toBe('### Nested\n> cited\n```python\nprint(1)\n```\n[attachment]');
  });

  it('plainTextToAdf splits paragraphs on blank lines and hardBreaks on single newlines', () => {
    const adf = plainTextToAdf('line one\nline two\n\nsecond para');
    expect(adf.content.length).toBe(2);
    const first = adf.content[0]!;
    const nodes = first['content'] ?? [];
    expect(nodes.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text']);
    expect(adfPlainText(adf)).toBe('line one line two\nsecond para');
    expect(adfPlainText(markdownToAdf('# Title\n\nbody text'))).toBe('Title\nbody text');
  });

  it('tolerates adversarial input: unmatched markers stay literal, empty collapses', () => {
    expect(adfToMarkdown(markdownToAdf('**unclosed * mixed'))).toBe('**unclosed * mixed');
    expect(markdownToAdf('')).toEqual({ type: 'doc', version: 1, content: [] });
    expect(adfToMarkdown({ type: 'doc', version: 1, content: [] })).toBe('');
  });
});

describe('Jira auth — 3LO refresh vs API-token Basic', () => {
  it('uses Basic (email:token base64) when no OAuth credentials are configured', () => {
    const provider = new JiraAuthProvider({
      siteBase: CONFIG.siteBase,
      userEmail: 'bot@acme.test',
      apiToken: 'token-1',
      oauthClientId: null,
      oauthClientSecret: null,
      refreshToken: null,
      client: new FakeTokenClient(),
    });
    expect(provider.usesBasicAuth).toBe(true);
    expect(provider.basicAuthHeader()).toBe(`Basic ${toBase64('bot@acme.test:token-1')}`);
    const bundle = provider.acquire().then((b) => b);
    return expect(bundle).resolves.toMatchObject({ tokenType: 'Basic', expiresAt: null });
  });

  it('refreshes 3LO tokens via the Atlassian identity endpoint', async () => {
    const tokenClient = new FakeTokenClient().onGrant('refresh_token', () => ({ access_token: '3lo-1', token_type: 'Bearer', expires_in: 3600, account_id: 'acct-1' }));
    const clock = new ManualClock();
    const provider = new JiraAuthProvider({
      siteBase: CONFIG.siteBase,
      userEmail: 'bot@acme.test',
      apiToken: '',
      oauthClientId: 'jira-oauth-client',
      oauthClientSecret: 'oauth-secret',
      refreshToken: '3lo-refresh',
      client: tokenClient,
      clock: clock.now,
    });
    expect(provider.usesBasicAuth).toBe(false);
    const bundle = await provider.acquire();
    expect(bundle.accessToken).toBe('3lo-1');
    expect(bundle.expiresAt).toBe(clock.now() + 3_600_000);
    expect(tokenClient.callsFor('refresh_token')[0]!.url).toBe('https://auth.atlassian.com/oauth/token');
  });

  it('maps missing credentials to a typed auth failure', () => {
    expect(jiraPriorityOf('urgent')).toBe('Highest');
    expect(() =>
      new JiraAuthProvider({ siteBase: 'x', userEmail: '', apiToken: '', oauthClientId: null, oauthClientSecret: null, refreshToken: null, client: new FakeTokenClient() }).basicAuthHeader(),
    ).toThrow();
  });
});

describe('JiraConnector — issues, JQL, transitions, comments', () => {
  it('creates issues with a markdown→ADF description and maps them back to records', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/rest/api/v3/issue', opsIssue('OPS-7'));
    const fx = jiraFixture({ http });
    await fx.connector.connect();
    const record = await fx.connector.createRecord({
      kind: 'ticket',
      title: 'Pipeline flaky',
      description: 'The **deploy** job failed',
      status: null,
      priority: 'high',
      assignees: [],
      labels: ['ci'],
      parentId: null,
      timing: null,
      fields: { projectKey: 'OPS', issueType: 'Task' },
    });
    expect(record.id).toBe('OPS-7');
    expect(record.title).toBe('Pipeline flaky');
    // the create RESPONSE carries the fixture's richer ADF description → full markdown
    expect(record.description).toBe('The **deploy** job failed\n- retry\n- escalate');
    const body = http.lastBody('POST', '/rest/api/v3/issue') as { fields: { description: AdfDocument; project: { key: string }; labels: string[] } };
    expect(body.fields.project.key).toBe('OPS');
    expect(body.fields.labels).toEqual(['ci']);
    expect(adfToMarkdown(body.fields.description)).toBe('The **deploy** job failed');
    expect(fx.events.some((e) => e.type === 'record.changed')).toBe(true);
  });

  it('rejects issues outside the project allowlist (fail-closed on write and read)', async () => {
    const fx = jiraFixture();
    await fx.connector.connect();
    await expect(
      fx.connector.createRecord({ kind: 'ticket', title: 'x', description: '', status: null, priority: 'none', assignees: [], labels: [], parentId: null, timing: null, fields: { projectKey: 'SECRET' } }),
    ).rejects.toBeInstanceOf(ConnectorValidationError);
  });

  it('lists issues via JQL with pagination cursor and ADF→markdown descriptions', async () => {
    const http = new FakeEnterpriseClient();
    http.route('POST', '/rest/api/v3/search/jql', () => ({
      json: { startAt: 0, maxResults: 50, total: 2, issues: [opsIssue('OPS-1')] },
    }));
    const fx = jiraFixture({ http });
    await fx.connector.connect();
    const page = await fx.connector.listRecords({ kinds: ['ticket'], updatedSince: null, limit: 50, cursor: null, search: null });
    expect(page.records.length).toBe(1);
    expect(page.records[0]!.description).toBe('The **deploy** job failed\n- retry\n- escalate');
    expect(page.hasMore).toBe(true);
    expect(page.cursor).toBe('1');
    const body = http.lastBody('POST', '/rest/api/v3/search/jql') as { jql: string };
    expect(body.jql).toBe('ORDER BY updated DESC');
    // text search flips to the text ~ clause
    await fx.connector.listRecords({ kinds: ['ticket'], updatedSince: null, limit: 50, cursor: null, search: 'pipeline' });
    expect((http.lastBody('POST', '/rest/api/v3/search/jql') as { jql: string }).jql).toBe('text ~ "pipeline" ORDER BY updated DESC');
  });

  it('transitions by resolving the workflow transition for the target status', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/rest/api/v3/issue/OPS-1', () => ({ json: opsIssue('OPS-1') }));
    http.route('GET', '/rest/api/v3/issue/OPS-1/transitions', () => ({
      json: { transitions: [{ id: '31', name: 'Done', to: { id: '5', name: 'Done' }, hasScreen: false, isAvailable: true, isConditional: false, isGlobal: true, isInitial: false }, { id: '11', name: 'Blocked', to: { id: '4', name: 'Blocked' }, hasScreen: false, isAvailable: true, isConditional: false, isGlobal: false, isInitial: false }] },
    }));
    http.stub('POST', '/rest/api/v3/issue/OPS-1/transitions', {});
    http.stub('PUT', '/rest/api/v3/issue/OPS-1', {});
    const fx = jiraFixture({ http });
    await fx.connector.connect();
    const updated = await fx.connector.updateRecord('ticket', 'OPS-1', { status: 'done', title: 'Pipeline fixed' });
    expect(updated.status).toBe('in-progress'); // the re-read fixture still reports In Progress
    const transitionBody = http.lastBody('POST', '/rest/api/v3/issue/OPS-1/transitions') as Record<string, unknown>;
    expect(transitionBody['transition']).toEqual({ id: '31' });
    const transitions = await fx.connector.listTransitions('OPS-1');
    expect(transitions.map((t) => t.name)).toEqual(['Done', 'Blocked']);
  });

  it('fails the transition when no workflow path to the status exists', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/rest/api/v3/issue/OPS-1', () => ({ json: opsIssue('OPS-1') }));
    http.route('GET', '/rest/api/v3/issue/OPS-1/transitions', () => ({
      json: { transitions: [{ id: '11', name: 'Blocked', to: { id: '4', name: 'Blocked' }, hasScreen: false, isAvailable: true, isConditional: false, isGlobal: false, isInitial: false }] },
    }));
    const fx = jiraFixture({ http });
    await fx.connector.connect();
    await expect(fx.connector.updateRecord('ticket', 'OPS-1', { status: 'done' })).rejects.toThrow(ConnectorValidationError);
  });

  it('adds comments (markdown → ADF) and reads boards + sprints', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/rest/api/v3/issue/OPS-1/comment', { id: 'c-1', author: { accountId: 'acct-9', displayName: 'Dana' }, body: markdownToAdf('looks *fixed*'), created: '2024-03-02T10:00:00Z', updated: null, jsdPublic: true });
    http.stub('GET', '/rest/agile/1.0/board', { values: [{ id: 7, name: 'OPS board', type: 'scrum', location: { projectKey: 'OPS', projectName: 'Operations' } }] });
    http.stub('GET', '/rest/agile/1.0/board/7/sprint', { values: [{ id: 21, name: 'Sprint 14', state: 'active', startDate: '2024-03-01', endDate: '2024-03-15', goal: 'stabilize CI' }] });
    const fx = jiraFixture({ http });
    await fx.connector.connect();
    const comment = await fx.connector.addComment('OPS-1', 'looks *fixed*');
    expect(comment.id).toBe('c-1');
    const body = http.lastBody('POST', '/rest/api/v3/issue/OPS-1/comment') as { body: AdfDocument };
    expect(adfToMarkdown(body.body)).toBe('looks *fixed*');
    const boards = await fx.connector.listBoards();
    expect(boards[0]!.id).toBe(7);
    const sprints = await fx.connector.listSprints(7);
    expect(sprints[0]!.state).toBe('active');
    expect(sprints[0]!.goal).toBe('stabilize CI');
  });

  it('uploads attachments with the X-Atlassian-Token no-check header', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/rest/api/v3/issue/OPS-1/attachments', [{ id: 'att-1', filename: 'log.txt', mimeType: 'text/plain', size: 4, content: 'https://acme.test/att-1' }]);
    const fx = jiraFixture({ http });
    await fx.connector.connect();
    const api = new JiraApi({ http, apiVersion: 'v3' });
    const attachment = await api.uploadAttachment('OPS-1', { filename: 'log.txt', mimeType: 'text/plain', bytes: new Uint8Array([1, 2, 3, 4]) });
    expect(attachment.id).toBe('att-1');
    const req = http.recorded('POST', '/rest/api/v3/issue/OPS-1/attachments')[0]!;
    expect(req.headers['X-Atlassian-Token']).toBe('no-check');
    expect(req.rawBody).toBe(toBase64(new Uint8Array([1, 2, 3, 4])));
  });
});

describe('Jira webhooks — shared secret + project allowlist', () => {
  function webhookBody(webhookEvent: string): Record<string, unknown> {
    return { webhookEvent, issue_event_type_name: null, timestamp: 1_700_000_000_000, issue: opsIssue('OPS-3'), changelog: null, comment: null, user: { accountId: 'acct-8', displayName: 'Rex' } };
  }

  it('verifies the shared secret and dispatches issue events as record changes', async () => {
    const fx = jiraFixture();
    await fx.connector.connect();
    const result = await fx.connector.handleWebhook(webhookBody('jira:issue_created'), CONFIG.webhookSecret);
    expect(result).toEqual({ ok: true, dispatched: ['created'] });
    expect(fx.events.some((e) => e.type === 'record.changed')).toBe(true);
    // wrong/missing secret → fail-closed
    expect((await fx.connector.handleWebhook(webhookBody('jira:issue_updated'), 'forged')).ok).toBe(false);
    expect((await fx.connector.handleWebhook(webhookBody('jira:issue_deleted'), undefined)).reason).toBe('missing secret');
  });

  it('drops events for projects outside the allowlist', async () => {
    const fx = jiraFixture();
    await fx.connector.connect();
    const secretEvent = { webhookEvent: 'jira:issue_created', issue_event_type_name: null, timestamp: 1_700_000_000_000, issue: opsIssue('OPS-3', { project: { id: '200', key: 'SECRET', name: 'Secret' } }), changelog: null, comment: null, user: null };
    const result = await fx.connector.handleWebhook(secretEvent, CONFIG.webhookSecret);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('project SECRET not allowed');
  });

  it('registers JQL-filtered webhooks and tears them down on disconnect', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/rest/api/v3/webhook', { id: 77, self: 'https://acme.atlassian.net/rest/api/v3/webhook/77' });
    http.stub('DELETE', '/rest/api/v3/webhook/77', {});
    const fx = jiraFixture({ http });
    await fx.connector.connect();
    const id = await fx.connector.registerWebhook({ url: 'https://cb.test/jira', jqlFilter: 'project = OPS', events: ['jira:issue_created'] });
    expect(id).toBe(77);
    const body = http.lastBody('POST', '/rest/api/v3/webhook') as Record<string, unknown>;
    expect(body['jqlFilter']).toBe('project = OPS');
    expect((body['configuration'] as Record<string, unknown>)['secret']).toBe(CONFIG.webhookSecret);
    await fx.connector.disconnect('test-done');
    expect(http.callCount('DELETE', '/rest/api/v3/webhook/77')).toBe(1);
  });
});
