/**
 * GitHub connector specs (offline, scripted HttpFetch over REST v3 + GraphQL
 * v4): issue/PR listing with page cursors, issue create/comment/close, PR
 * create + merge, notifications sync (cursor = timestamp, resumed since=),
 * issue + code search, check runs + combined statuses, GraphQL queries, and
 * the policy-gated surface (issue create audited, close-as-delete denied).
 */
import { describe, expect, it } from 'vitest';
import { GithubConnector, githubCapabilities, GITHUB_SCOPES, githubOAuthFlow } from '../../../src/connectors/personal/github/index.js';
import { GithubHttpClient } from '../../../src/connectors/personal/github/client.js';
import { issueRecordId, prRecordId, repoRecordId, notificationRecordId } from '../../../src/connectors/personal/github/mappers.js';
import { dataHarness, dataSafetyHarness, denyPolicy, auditFor, FakeDataHttp, expectRejection, freezeSyncLoop, waitFor } from './helpers.js';
import { ConnectorPolicyDeniedError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { ScriptedOAuthHttpClient, tokenResponsePayload } from '../../../src/connectors/core/mock-kit/fake-auth.js';

const REPO = 'acme/rsirals';

/** A repository JSON fixture. */
function repoJson(fullName = REPO): Record<string, unknown> {
  return {
    id: 1234,
    name: fullName.split('/')[1]!,
    full_name: fullName,
    private: false,
    description: 'The RSIRALS monorepo',
    default_branch: 'main',
    language: 'TypeScript',
    stargazers_count: 42,
    forks_count: 7,
    open_issues_count: 3,
    html_url: `https://github.com/${fullName}`,
    clone_url: `https://github.com/${fullName}.git`,
    owner: { login: fullName.split('/')[0]!, avatar_url: null },
    updated_at: '2026-02-05T10:00:00Z',
    pushed_at: '2026-02-06T10:00:00Z',
  };
}

/** An issue JSON fixture. */
function issueJson(number: number, opts: { title?: string; state?: 'open' | 'closed'; isPr?: boolean; labels?: string[] } = {}): Record<string, unknown> {
  return {
    id: 1000 + number,
    number,
    title: opts.title ?? `Issue #${number}`,
    body: `Body of issue ${number}`,
    state: opts.state ?? 'open',
    locked: false,
    labels: (opts.labels ?? ['bug']).map((name) => ({ name, color: 'ff0000', description: null })),
    assignees: [{ login: 'octocat', avatar_url: null, html_url: null }],
    user: { login: 'octocat', avatar_url: null, html_url: null },
    html_url: `https://github.com/${REPO}/issues/${number}`,
    comments: 2,
    created_at: '2026-02-01T08:00:00Z',
    updated_at: '2026-02-05T08:00:00Z',
    closed_at: opts.state === 'closed' ? '2026-02-06T08:00:00Z' : null,
    ...(opts.isPr === true ? { pull_request: { url: `https://api.github.com/repos/${REPO}/pulls/${number}`, html_url: `https://github.com/${REPO}/pull/${number}`, merged_at: null } } : {}),
  };
}

/** A pull request JSON fixture. */
function prJson(number: number, opts: { merged?: boolean; draft?: boolean; state?: 'open' | 'closed'; title?: string } = {}): Record<string, unknown> {
  return {
    id: 2000 + number,
    number,
    title: opts.title ?? `PR #${number}`,
    body: 'The pull request body',
    state: opts.state ?? 'open',
    draft: opts.draft === true,
    merged: opts.merged === true,
    mergeable: true,
    user: { login: 'octocat', avatar_url: null, html_url: null },
    head: { ref: 'feature-x', sha: 'abc123', repo: { full_name: REPO } },
    base: { ref: 'main', sha: 'def456', repo: { full_name: REPO } },
    html_url: `https://github.com/${REPO}/pull/${number}`,
    created_at: '2026-02-02T08:00:00Z',
    updated_at: '2026-02-06T08:00:00Z',
    merged_at: opts.merged === true ? '2026-02-06T12:00:00Z' : null,
    requested_reviewers: [{ login: 'reviewer', avatar_url: null, html_url: null }],
  };
}

/** A notification JSON fixture. */
function notificationJson(id: string, subjectTitle: string): Record<string, unknown> {
  return {
    id,
    reason: 'review_requested',
    unread: true,
    updated_at: '2026-02-06T09:00:00Z',
    last_read_at: null,
    subject: { title: subjectTitle, url: `https://api.github.com/repos/${REPO}/issues/5`, latest_comment_url: null, type: 'Issue' },
    repository: { full_name: REPO, html_url: `https://github.com/${REPO}` },
  };
}

/** Wire the standard GitHub REST route set. */
function wireGithubRoutes(http: FakeDataHttp): void {
  http
    .stub('GET', '/user', { login: 'octocat', name: 'Octo Cat', avatar_url: null })
    .stub('GET', '/user/repos', [repoJson()])
    .stub('GET', `/repos/${REPO}`, repoJson())
    .stub('GET', `/repos/${REPO}/labels`, [{ name: 'bug', color: 'ff0000', description: 'Something is broken' }])
    .stub('GET', `/repos/${REPO}/issues/5`, issueJson(5, { title: 'Fix the loop' }))
    .stub('GET', `/repos/${REPO}/issues/7`, issueJson(7, { isPr: true, title: 'Add the engine' }))
    .stub('GET', `/repos/${REPO}/pulls/7`, prJson(7))
    .stub('GET', `/repos/${REPO}/pulls/7/comments`, [
      { id: 9001, body: 'nit: naming', user: { login: 'reviewer', avatar_url: null, html_url: null }, html_url: 'https://github.com/x#discussion_r1', created_at: '2026-02-05T09:00:00Z', updated_at: '2026-02-05T09:00:00Z', path: 'src/engine.ts', diff_hunk: '@@ -1,2 +1,3 @@', in_reply_to_id: null },
    ])
    .stub('GET', '/notifications', [notificationJson('n1', 'Fix the loop')])
    .route('GET', `/repos/${REPO}/issues`, (call) => {
      const page = call.url.searchParams.get('page') ?? '1';
      if (page === '2') return { json: [issueJson(3)] };
      return { json: [issueJson(5), issueJson(7, { isPr: true })] };
    })
    .route('GET', `/repos/${REPO}/pulls`, (call) => {
      const page = call.url.searchParams.get('page') ?? '1';
      if (page === '2') return { json: [] };
      return { json: [prJson(7)] };
    });
}

describe('GitHub personal connector', () => {
  function makeGithub(http: FakeDataHttp, opts: { safety?: ReturnType<typeof dataSafetyHarness>; config?: Record<string, unknown> } = {}): {
    connector: GithubConnector;
    harness: ReturnType<typeof dataHarness>;
  } {
    const harness = dataHarness('github', { defaultRepo: REPO, ...(opts.config ?? {}) }, { safety: opts.safety });
    freezeSyncLoop(harness);
    const connector = new GithubConnector(harness.ctx, {
      client: new GithubHttpClient({ auth: harness.auth, fetch: (call) => http.call(call) }),
    });
    return { connector, harness };
  }

  it('exposes capabilities, metadata, OAuth scopes and canonical record ids', () => {
    const caps = githubCapabilities();
    expect(caps.dataRecords).toBe(true);
    expect(caps.threads).toBe(true);
    expect(GITHUB_SCOPES).toContain('repo');
    const { connector } = makeGithub(new FakeDataHttp());
    expect(connector.metadata.platformId).toBe('github');
    expect(connector.metadata.features).toContain('graphql');
    expect(issueRecordId(REPO, 5)).toBe(`issue/${REPO}/5`);
    expect(prRecordId(REPO, 7)).toBe(`pr/${REPO}/7`);
    expect(repoRecordId(REPO)).toBe(`repo/${REPO}`);
    expect(notificationRecordId('n1')).toBe('notification/n1');
  });

  it('lists tickets across pages with page cursors (issues + PR stubs)', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    const { connector } = makeGithub(http);
    await connector.connect();

    const page1 = await connector.listRecords({ kinds: ['ticket'], limit: 2, cursor: null, updatedSince: null, search: null });
    expect(page1.records.map((r) => r.id)).toEqual([issueRecordId(REPO, 5), prRecordId(REPO, 7)]);
    expect(page1.cursor).toBe('2');
    expect(page1.hasMore).toBe(true);
    expect(page1.records[0]!.kind).toBe('ticket');
    expect(page1.records[0]!.status).toBe('open');
    expect(page1.records[0]!.labels).toContain('bug');
    const fields = page1.records[1]!.fields as { isPullRequest: boolean; number: number };
    expect(fields.isPullRequest).toBe(true);
    expect(fields.number).toBe(7);

    const page2 = await connector.listRecords({ kinds: ['ticket'], limit: 2, cursor: '2', updatedSince: null, search: null });
    expect(page2.records.map((r) => r.id)).toEqual([issueRecordId(REPO, 3)]);
    expect(page2.cursor).toBeNull();

    const listCall = http.recorded('GET', `/repos/${REPO}/issues`)[0]!;
    expect(listCall.url.searchParams.get('state')).toBe('all');
    expect(listCall.url.searchParams.get('per_page')).toBe('2');
    // repo scoping through search
    await connector.listRecords({ kinds: ['ticket'], limit: 1, cursor: null, updatedSince: null, search: `repo:${REPO} is:open` });
    expect(http.recorded('GET', `/repos/${REPO}/issues`).length).toBe(3);
  });

  it('lists repos (doc) and requires a repo scope for tickets', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    const { connector } = makeGithub(http, { config: { defaultRepo: undefined } });
    await connector.connect();
    const repos = await connector.listRecords({ kinds: ['doc'], limit: 10, cursor: null, updatedSince: null, search: null });
    expect(repos.records.map((r) => r.id)).toEqual([repoRecordId(REPO)]);
    expect((repos.records[0]!.fields as { stars: number }).stars).toBe(42);
    await expectRejection(
      connector.listRecords({ kinds: ['ticket'], limit: 10, cursor: null, updatedSince: null, search: null }),
      ConnectorValidationError,
      'requires a repo',
    );
  });

  it('fetches single records: issue, pr, repo, notification', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    const { connector } = makeGithub(http);
    await connector.connect();

    const issue = await connector.getRecord('ticket', issueRecordId(REPO, 5));
    expect(issue!.title).toBe('Fix the loop');
    expect(issue!.reporter!.platformUserId).toBe('octocat');

    const pr = await connector.getRecord('ticket', prRecordId(REPO, 7));
    expect(pr!.title).toBe('Add the engine');
    const prFields = pr!.fields as { isPullRequest: boolean; number: number; prMergedAt: number | null };
    expect(prFields.isPullRequest).toBe(true);
    expect(prFields.number).toBe(7);
    expect(prFields.prMergedAt).toBeNull();

    const repo = await connector.getRecord('doc', repoRecordId(REPO));
    expect(repo!.description).toBe('The RSIRALS monorepo');

    const note = await connector.getRecord('note', notificationRecordId('n1'));
    expect(note!.title).toBe('Fix the loop');
    expect(note!.labels).toContain('Issue');

    expect(await connector.getRecord('ticket', 'garbage-id')).toBeNull();
  });

  it('creates issues behind the policy gate with audit + watcher fan-out', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.route('POST', `/repos/${REPO}/issues`, (call) => {
      const body = call.body as { title: string };
      return { json: issueJson(9, { title: body.title }) };
    });
    const { connector, harness } = makeGithub(http);
    await connector.connect();
    const received: Array<{ change: string; id: string }> = [];
    connector.watchRecords(({ record, change }) => {
      received.push({ change, id: record.id });
    });

    const created = await connector.createRecord({
      kind: 'ticket',
      title: 'Ship the engine',
      description: 'The engine must ship',
      status: 'open',
      priority: 'high',
      assignees: [{ platformUserId: 'octocat', displayName: null, email: null }],
      labels: ['feature'],
      parentId: REPO,
      timing: null,
      fields: {},
    });
    expect(created.id).toBe(issueRecordId(REPO, 9));
    expect(received).toContainEqual({ change: 'created', id: issueRecordId(REPO, 9) });
    const body = http.bodies('POST', `/repos/${REPO}/issues`)[0] as { title: string; body: string; labels: string[]; assignees: string[] };
    expect(body.title).toBe('Ship the engine');
    expect(body.labels).toEqual(['feature']);
    expect(body.assignees).toEqual(['octocat']);
    const audits = await auditFor(harness.safety, 'connector.send');
    const createAudits = audits.filter(
      (line) => (line['action'] as { params?: { action?: string } }).params?.['action'] === 'connector.github.createIssue',
    );
    expect(createAudits.length).toBeGreaterThanOrEqual(1);
    expect(createAudits.at(-1)!['outcome']).toBe('success');
  });

  it('creates pull requests with head/base fields', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.route('POST', `/repos/${REPO}/pulls`, (call) => {
      const body = call.body as { title: string; head: string; base: string };
      return { json: prJson(11, { title: (body as { title?: string }).title }) };
    });
    const { connector } = makeGithub(http);
    await connector.connect();
    const created = await connector.createRecord({
      kind: 'ticket',
      title: 'Add CLI polish',
      description: 'polish the CLI',
      status: null,
      priority: 'none',
      assignees: [],
      labels: [],
      parentId: REPO,
      timing: null,
      fields: { isPullRequest: true, head: 'feature-cli', base: 'main', draft: true },
    });
    expect(created.id).toBe(prRecordId(REPO, 11));
    expect(created.status).toBe('in-progress');
    const body = http.bodies('POST', `/repos/${REPO}/pulls`)[0] as { head: string; base: string; draft: boolean };
    expect(body.head).toBe('feature-cli');
    expect(body.base).toBe('main');
    expect(body.draft).toBe(true);
    await expectRejection(
      connector.createRecord({ kind: 'ticket', title: 'no head', description: '', status: null, priority: 'none', assignees: [], labels: [], parentId: REPO, timing: null, fields: { isPullRequest: true } }),
      ConnectorValidationError,
      'fields.head',
    );
  });

  it('comments, labels and closes through updateRecord patches', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.stub('POST', `/repos/${REPO}/issues/5/comments`, { id: 8001, body: 'looks good', user: { login: 'octocat', avatar_url: null, html_url: null }, html_url: 'https://github.com/x#comment-1', created_at: '2026-02-06T08:00:00Z', updated_at: '2026-02-06T08:00:00Z' });
    http.route('PATCH', `/repos/${REPO}/issues/5`, (call) => {
      const body = call.body as { state?: string; labels?: string[]; title?: string };
      return { json: issueJson(5, { state: body.state === 'closed' ? 'closed' : 'open', labels: body.labels, title: body.title ?? 'Fix the loop' }) };
    });
    const { connector } = makeGithub(http);
    await connector.connect();

    const updated = await connector.updateRecord('ticket', issueRecordId(REPO, 5), {
      fieldPatch: { comment: 'looks good', state: 'closed', labels: ['bug', 'done'] },
    });
    expect(updated.status).toBe('done');
    expect(http.bodies('POST', `/repos/${REPO}/issues/5/comments`)).toEqual([{ body: 'looks good' }]);
    const patchBody = http.bodies('PATCH', `/repos/${REPO}/issues/5`)[0] as { state: string; labels: string[] };
    expect(patchBody.state).toBe('closed');
    expect(patchBody.labels).toEqual(['bug', 'done']);
  });

  it('merges pull requests through the policy gate', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.stub('PUT', `/repos/${REPO}/pulls/7/merge`, { merged: true, sha: 'abc123def456' });
    http.stub('PATCH', `/repos/${REPO}/issues/7`, issueJson(7, { isPr: true }));
    const { connector } = makeGithub(http);
    await connector.connect();
    const merged = await connector.updateRecord('ticket', prRecordId(REPO, 7), { fieldPatch: { merge: true, mergeMethod: 'squash' } });
    expect(merged.id).toBe(prRecordId(REPO, 7));
    const body = http.bodies('PUT', `/repos/${REPO}/pulls/7/merge`)[0] as { merge_method: string };
    expect(body.merge_method).toBe('squash');
  });

  it('closes-as-deletes behind the gate and blocks when denied', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.route('PATCH', `/repos/${REPO}/issues/5`, (call) => {
      const body = call.body as { state?: string };
      return { json: issueJson(5, { state: body.state === 'closed' ? 'closed' : 'open' }) };
    });
    const { connector } = makeGithub(http);
    await connector.connect();
    await connector.deleteRecord('ticket', issueRecordId(REPO, 5));
    const closeBody = http.bodies('PATCH', `/repos/${REPO}/issues/5`)[0] as { state: string };
    expect(closeBody.state).toBe('closed');

    const deniedSafety = dataSafetyHarness(denyPolicy('connector.github.deleteRecord'));
    const deniedHttp = new FakeDataHttp();
    wireGithubRoutes(deniedHttp);
    const denied = makeGithub(deniedHttp, { safety: deniedSafety });
    await denied.connector.connect();
    await expectRejection(denied.connector.deleteRecord('ticket', issueRecordId(REPO, 5)), ConnectorPolicyDeniedError, 'policy denied');
    expect(deniedHttp.recorded('PATCH', `/repos/${REPO}/issues/5`)).toHaveLength(0);
  });

  it('reads PR review comments, check runs and combined statuses', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.stub('GET', `/repos/${REPO}/commits/abc123/check-runs`, {
      check_runs: [
        { id: 1, name: 'unit-tests', status: 'completed', conclusion: 'success', started_at: '2026-02-06T08:00:00Z', completed_at: '2026-02-06T08:05:00Z', html_url: null, app: { name: 'CI' } },
        { id: 2, name: 'lint', status: 'completed', conclusion: 'failure', started_at: null, completed_at: null, html_url: null, app: null },
      ],
    });
    http.stub('GET', `/repos/${REPO}/commits/abc123/status`, {
      state: 'failure',
      statuses: [{ state: 'failure', context: 'ci/linux', description: 'build failed', target_url: 'https://ci.example.com/1', updated_at: '2026-02-06T08:10:00Z' }],
    });
    const { connector } = makeGithub(http);
    await connector.connect();

    const reviewComments = await connector.listReviewComments(REPO, 7);
    expect(reviewComments[0]!.path).toBe('src/engine.ts');
    expect(reviewComments[0]!.diffHunk).toContain('@@');

    const checks = await connector.listCheckRuns(REPO, 'abc123');
    expect(checks.map((c) => c.conclusion)).toEqual(['success', 'failure']);
    expect(checks[0]!.app!.name).toBe('CI');

    const status = await connector.getCombinedStatus(REPO, 'abc123');
    expect(status.state).toBe('failure');
    expect(status.statuses[0]!.context).toBe('ci/linux');
  });

  it('searches issues and code with GitHub query syntax', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.stub('GET', '/search/issues', { total_count: 1, incomplete_results: false, items: [issueJson(5)] });
    http.stub('GET', '/search/code', { total_count: 1, incomplete_results: false, items: [{ name: 'engine.ts', path: 'src/engine.ts', html_url: `https://github.com/${REPO}/blob/main/src/engine.ts`, repository: { full_name: REPO } }] });
    const { connector } = makeGithub(http);
    await connector.connect();

    const issues = await connector.searchIssues(`repo:${REPO} is:open`);
    expect(issues.totalCount).toBe(1);
    expect(issues.items[0]!.number).toBe(5);
    expect(http.recorded('GET', '/search/issues')[0]!.url.searchParams.get('q')).toBe(`repo:${REPO} is:open`);

    const code = await connector.searchCode('BaseDataConnector');
    expect(code.items[0]!.path).toBe('src/engine.ts');
  });

  it('runs GraphQL v4 queries through the port', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    http.stub('POST', '/graphql', { data: { viewer: { login: 'octocat', repositories: { totalCount: 3 } } } });
    const { connector } = makeGithub(http);
    await connector.connect();

    const response = await connector.graphql<{ viewer: { login: string } }>('query { viewer { login } }', {});
    expect(response.data!.viewer.login).toBe('octocat');
    const body = http.bodies('POST', '/graphql')[0] as { query: string; variables: Record<string, unknown> };
    expect(body.query).toContain('viewer');
  });

  it('syncs notifications incrementally with a since cursor', async () => {
    const http = new FakeDataHttp();
    wireGithubRoutes(http);
    let phase = 0;
    http.route('GET', '/notifications', (call) => {
      const since = call.url.searchParams.get('since');
      if (since === null) return { json: [notificationJson('n1', 'Fix the loop')] };
      if (phase === 1) return { json: [notificationJson('n2', 'Add the engine')] };
      return { json: [] };
    });
    const { connector } = makeGithub(http);
    await connector.connect();
    // the parked background sync picked up n1 with no since cursor
    await waitFor(async () => (await connector.currentCursor()) !== null);

    const received: Array<{ change: string; id: string }> = [];
    connector.watchRecords(({ record, change }) => {
      received.push({ change, id: record.id });
    });
    phase = 1;
    await connector.syncOnce();
    expect(received).toContainEqual({ change: 'updated', id: notificationRecordId('n2') });
    // the second pass sent since=<clock ms> as ISO
    const sinceParam = http.recorded('GET', '/notifications').at(-1)!.url.searchParams.get('since');
    expect(sinceParam).not.toBeNull();
    expect(Number.isNaN(Date.parse(sinceParam!))).toBe(false);
  });

  it('exposes the OAuth2 PKCE flow wiring with GitHub scopes', async () => {
    const prompts: string[] = [];
    const http = new ScriptedOAuthHttpClient([
      { status: 200, json: tokenResponsePayload({ accessToken: 'gho-1', refreshToken: null, expiresInS: 28800, scope: 'repo read:user' }) },
    ]);
    const flow = githubOAuthFlow({ clientId: 'cid', redirectUri: 'http://localhost/cb', prompt: (url) => prompts.push(url), http });
    const { url, state, pkce } = flow.start();
    expect(url).toContain('github.com/login/oauth/authorize');
    expect(url).toContain('code_challenge_method=S256');
    expect(pkce.method).toBe('S256');
    const bundle = await flow.complete('the-code', state, http);
    expect(bundle.accessToken).toBe('gho-1');
    expect(bundle.scopes).toContain('repo');
  });
});
