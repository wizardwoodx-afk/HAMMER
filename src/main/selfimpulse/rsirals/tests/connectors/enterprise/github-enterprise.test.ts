/**
 * GitHub App / Enterprise connector (REQUIRED coverage): the two-hop
 * credential chain — App JWT (iss = appId, ≤10 min TTL via the core signer
 * port) → installation tokens minted from
 * POST /app/installations/{id}/access_tokens with 5-minute-early refresh —
 * the installation-event webhook lifecycle (signature verification, delivery
 * dedupe, deleted/suspend → credential eviction), per-installation rate-limit
 * budgeting off x-ratelimit-* headers, the org read surface (repos/teams/
 * members, branch protection 404 → null), and Projects v2 GraphQL reads.
 */
import { describe, expect, it } from 'vitest';
import { GitHubEnterpriseConnector } from '../../../src/connectors/enterprise/github-enterprise/connector.js';
import { GitHubAppAuthProvider, GITHUB_APP_JWT_TTL_SECONDS } from '../../../src/connectors/enterprise/github-enterprise/auth.js';
import { GitHubEnterpriseApi } from '../../../src/connectors/enterprise/github-enterprise/api.js';
import { GitHubWebhookReceiver, githubWebhookSignature } from '../../../src/connectors/enterprise/github-enterprise/webhooks.js';
import { decodeJwtShape } from '../../../src/connectors/core/auth/enterprise.js';
import { ConnectorPlatformError, ConnectorValidationError } from '../../../src/connectors/core/errors/index.js';
import { FakeEnterpriseClient, HmacTestSigner, ManualClock, connectorHarness } from './helpers.js';

const CONFIG = {
  appId: 90210,
  org: 'acme',
  webhookSecret: 'github-webhook-secret',
  installationId: 4242,
};

const NOW = 1_700_000_000_000;

/** Fake GitHubTokenClient — records App-JWT-authenticated posts. */
class FakeGitHubTokenClient {
  readonly posts: Array<{ url: string; appJwt: string; body: Record<string, unknown> | undefined }> = [];
  private readonly expiresAtMs: number;
  constructor(expiresAtMs: number) {
    this.expiresAtMs = expiresAtMs;
  }
  readonly post = async (url: string, appJwt: string, body: Record<string, unknown> | undefined): Promise<unknown> => {
    this.posts.push({ url, appJwt, body });
    return { token: `ghs_${this.posts.length}_${url.includes('4242') ? 'acme' : 'other'}`, expires_at: new Date(this.expiresAtMs).toISOString(), permissions: { issues: 'write', metadata: 'read' }, repository_selection: 'all' };
  };
}

function githubFixture(opts: { http?: FakeEnterpriseClient; clock?: ManualClock; config?: Record<string, unknown> } = {}) {
  const http = opts.http ?? new FakeEnterpriseClient();
  const clock = opts.clock ?? new ManualClock(NOW);
  const tokenClient = new FakeGitHubTokenClient(NOW + 3_600_000);
  const base = connectorHarness('github-enterprise', { ...CONFIG, ...(opts.config ?? {}) }, { http, clock });
  const ctx = {
    ...base.ctx,
    config: {
      ...base.ctx.config,
      signer: new HmacTestSigner('app-private-key'),
      transports: { http, clock: clock.now, tokenClient },
    },
  };
  const connector = new GitHubEnterpriseConnector(ctx);
  return { connector, http, clock, events: base.events, safety: base.safety, tokenClient };
}

describe('GitHub App JWT — the bootstrap credential', () => {
  it('signs iss = appId with a ≤10-minute lifetime and the signer algorithm', () => {
    const clock = new ManualClock(NOW);
    const provider = new GitHubAppAuthProvider({
      appId: CONFIG.appId,
      signer: new HmacTestSigner('app-private-key'),
      apiBase: 'https://api.github.com',
      client: new FakeGitHubTokenClient(NOW),
      clock: clock.now,
    });
    const jwt = provider.buildAppJwt(1_700_000_000);
    const { header, claims } = decodeJwtShape(jwt);
    expect(header.alg).toBe('HS256'); // the test signer's algorithm (RS256 in production)
    expect(claims.iss).toBe(String(CONFIG.appId));
    expect(claims.aud).toBe('https://api.github.com');
    expect(claims.exp - claims.iat).toBe(GITHUB_APP_JWT_TTL_SECONDS);
    expect(GITHUB_APP_JWT_TTL_SECONDS).toBeLessThanOrEqual(600); // GitHub's 10-min cap
  });
});

describe('GitHub App installation tokens — mint + expiry refresh', () => {
  it('mints installation tokens via the App JWT and refreshes 5 minutes early', async () => {
    const clock = new ManualClock(NOW);
    const tokenClient = new FakeGitHubTokenClient(NOW + 3_600_000); // expires in 1h
    const provider = new GitHubAppAuthProvider({
      appId: CONFIG.appId,
      signer: new HmacTestSigner('app-private-key'),
      apiBase: 'https://api.github.com',
      client: tokenClient,
      clock: clock.now,
      defaultInstallationId: 4242,
    });
    const first = await provider.acquire();
    expect(first.accessToken).toBe('ghs_1_acme');
    expect(first.expiresAt).toBe(NOW + 3_600_000);
    expect(first.scopes).toEqual(['issues', 'metadata']); // permissions → scopes
    expect(tokenClient.posts[0]!.url).toBe('https://api.github.com/app/installations/4242/access_tokens');
    expect(decodeJwtShape(tokenClient.posts[0]!.appJwt).claims.iss).toBe(String(CONFIG.appId));

    // cached well before expiry — no second mint
    await provider.acquire();
    expect(tokenClient.posts.length).toBe(1);

    // 56 minutes in: inside the 5-minute refresh window → new App JWT + mint
    clock.advance(56 * 60_000);
    const second = await provider.acquire();
    expect(second.accessToken).toBe('ghs_2_acme');
    expect(tokenClient.posts.length).toBe(2);

    // per-installation isolation + eviction
    const other = await provider.tokenFor(9999);
    expect(other.accountId).toBe('9999');
    expect(provider.installationCount).toBe(2);
    expect(provider.dropInstallation(9999)).toBe(true);
    expect(provider.installationCount).toBe(1);
  });

  it('fails typed when no installation is configured', async () => {
    const provider = new GitHubAppAuthProvider({
      appId: CONFIG.appId,
      signer: new HmacTestSigner('k'),
      apiBase: 'https://api.github.com',
      client: new FakeGitHubTokenClient(NOW),
    });
    await expect(provider.acquire()).rejects.toMatchObject({ details: { oauthError: 'missing_installation' } });
  });
});

describe('GitHub webhooks — signature + installation lifecycle', () => {
  function installationPayload(action: string, installationId = 4242): string {
    return JSON.stringify({
      action,
      installation: { id: installationId, account: { login: 'acme', id: 1, type: 'Organization' }, repository_selection: 'all', events: ['issues'], created_at: '2024-01-01T00:00:00Z', updated_at: null },
      repositories: [{ id: 1, name: 'core', full_name: 'acme/core', private: false }],
      sender: { login: 'ops' },
    });
  }

  function issuesPayload(action: string): string {
    return JSON.stringify({
      action,
      issue: { id: 101, number: 7, title: 'Broken build', body: 'steps to reproduce', state: 'open', user: { login: 'karl', id: 5 }, labels: [{ name: 'ci' }], html_url: 'https://github.test/acme/core/issues/7', created_at: '2024-03-01T10:00:00Z', updated_at: '2024-03-01T10:00:00Z', closed_at: null },
      repository: { id: 1, name: 'core', full_name: 'acme/core', private: false },
      installation: { id: 4242 },
    });
  }

  function signed(rawBody: string): { event: string; signature: string; rawBody: string; deliveryId: string } {
    return { event: 'issues', signature: githubWebhookSignature(CONFIG.webhookSecret, rawBody), rawBody, deliveryId: `d-${Math.random().toString(36).slice(2)}` };
  }

  it('verifies signatures timing-safely and fails closed on mismatch', () => {
    const rawBody = installationPayload('created');
    expect(githubWebhookSignature(CONFIG.webhookSecret, rawBody)).toMatch(/^sha256=[0-9a-f]{64}$/);
    const receiver = new GitHubWebhookReceiver({ webhookSecret: CONFIG.webhookSecret });
    const ok = receiver.receive({ event: 'installation', signature: githubWebhookSignature(CONFIG.webhookSecret, rawBody), rawBody, deliveryId: 'd-1' });
    expect(ok.ok).toBe(true);
    expect(ok.event?.kind).toBe('installation');
    const forged = receiver.receive({ event: 'installation', signature: 'sha256=' + '0'.repeat(64), rawBody, deliveryId: 'd-2' });
    expect(forged.ok).toBe(false);
    expect(forged.reason).toContain('signature mismatch');
  });

  it('dedupes redelivered delivery ids and rejects unhandled events', () => {
    const receiver = new GitHubWebhookReceiver({ webhookSecret: CONFIG.webhookSecret });
    const rawBody = installationPayload('created');
    const first = receiver.receive({ event: 'installation', signature: githubWebhookSignature(CONFIG.webhookSecret, rawBody), rawBody, deliveryId: 'same-id' });
    const retry = receiver.receive({ event: 'installation', signature: githubWebhookSignature(CONFIG.webhookSecret, rawBody), rawBody, deliveryId: 'same-id' });
    expect(first.ok).toBe(true);
    expect(retry.ok).toBe(false);
    expect(retry.reason).toContain('duplicate delivery same-id');
    const unhandled = receiver.receive({ event: 'star', signature: githubWebhookSignature(CONFIG.webhookSecret, rawBody), rawBody, deliveryId: 'd-3' });
    expect(unhandled.ok).toBe(false);
    expect(unhandled.reason).toContain("unhandled event 'star'");
  });

  it('dispatches issues events as record.changed fanout', async () => {
    const fx = githubFixture();
    await fx.connector.connect();
    const result = await fx.connector.handleWebhook(signed(issuesPayload('opened')));
    expect(result).toEqual({ ok: true, dispatched: ['created'] });
    const change = fx.events.find((e) => e.type === 'record.changed');
    expect(change?.type === 'record.changed' && change.record.id).toBe('core#7');
    expect(change?.type === 'record.changed' && change.record.labels).toEqual(['ci']);
  });

  it('evicts the cached installation token on deleted/suspend (fail-closed lifecycle)', async () => {
    const fx = githubFixture();
    await fx.connector.connect();
    expect(fx.connector.auth.installationCount).toBe(1);
    const deleted = signed(installationPayload('deleted'));
    const result = await fx.connector.handleWebhook({ ...deleted, event: 'installation' });
    expect(result.ok).toBe(true);
    expect(fx.connector.auth.installationCount).toBe(0); // token cache evicted
    expect(fx.connector.connectionState).toBe('degraded'); // the active installation went away
  });
});

describe('GitHub rate budgeting — per installation', () => {
  it('folds x-ratelimit headers into a local budget and sheds load before 403s', async () => {
    const http = new FakeEnterpriseClient();
    const api = new GitHubEnterpriseApi({ http, apiBase: 'https://api.github.com', rateBudgetRatio: 0.5, rateReserve: 2 });
    expect(api.checkBudget(4242)).toEqual({ ok: true }); // no headers yet → permissive

    http.stub('GET', '/orgs/acme/members', [ { login: 'karl', id: 5, site_admin: false, type: 'User' } ]);
    // after folding limit=10, remaining=10 → localBudget = 5 - 2 = 3
    api.foldRateHeaders(4242, { 'x-ratelimit-limit': '10', 'x-ratelimit-remaining': '10', 'x-ratelimit-reset': '1893456000' });
    expect(api.budgetOf(4242)).toMatchObject({ limit: 10, remaining: 10, localBudget: 3, used: 0 });

    await api.listOrgMembers('acme', 4242); // used = 1
    await api.listOrgMembers('acme', 4242); // used = 2
    await api.listOrgMembers('acme', 4242); // used = 3 → local budget exhausted
    expect(api.checkBudget(4242).ok).toBe(false);
    await expect(api.listOrgMembers('acme', 4242)).rejects.toMatchObject({ platformCode: 'rate_budget_exceeded', retryable: true });
    expect(http.callCount('GET', '/orgs/acme/members')).toBe(3); // the 4th never left

    // the upstream reserve also sheds: remaining <= reserve
    api.foldRateHeaders(4242, { 'x-ratelimit-limit': '10', 'x-ratelimit-remaining': '2' });
    expect(api.checkBudget(4242).ok).toBe(false);
  });

  it('reads branch protection with 404 → null (unprotected branch)', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('GET', '/repos/acme/core/branches/main/protection', { required_status_checks: null, enforce_admins: { enabled: true }, required_pull_request_reviews: { dismiss_stale_reviews: true, require_code_owner_reviews: false, required_approving_review_count: 2 }, restrictions: null, allow_force_pushes: false, allow_deletions: null });
    http.route('GET', '/repos/acme/core/branches/dev/protection', () => ({ status: 404, json: { message: 'Not Found' } }));
    const api = new GitHubEnterpriseApi({ http, apiBase: 'https://api.github.com', rateBudgetRatio: 1, rateReserve: 0 });
    const protection = await api.getBranchProtection('acme', 'core', 'main', 4242);
    expect(protection?.enforce_admins?.enabled).toBe(true);
    expect(protection?.required_pull_request_reviews?.required_approving_review_count).toBe(2);
    expect(await api.getBranchProtection('acme', 'core', 'dev', 4242)).toBeNull();
  });
});

describe('GitHubEnterpriseConnector — org surface + connect', () => {
  it('auto-resolves the installation when none is configured, then serves org reads', async () => {
    const http = new FakeEnterpriseClient();
    http.route('GET', '/app/installations', () => ({
      json: [
        { id: 1111, account: { login: 'other-org', id: 2, type: 'Organization' }, repository_selection: 'all', events: [], created_at: null, updated_at: null },
        { id: 4242, account: { login: 'acme', id: 1, type: 'Organization' }, repository_selection: 'all', events: ['issues'], created_at: '2024-01-01T00:00:00Z', updated_at: null },
      ],
    }));
    http.stub('GET', '/orgs/acme/repos', [{ id: 1, name: 'core', full_name: 'acme/core', private: false, archived: false, default_branch: 'main', html_url: 'https://github.test/acme/core', updated_at: '2024-03-01T10:00:00Z', permissions: { admin: false, push: true, pull: true } }]);
    http.stub('GET', '/orgs/acme/teams', [{ id: 8, name: 'Platform', slug: 'platform', description: null, privacy: 'closed', members_count: 6 }]);
    http.stub('GET', '/orgs/acme/members', [{ login: 'karl', id: 5, site_admin: false, type: 'User' }]);
    const fx = githubFixture({ http, config: { installationId: null } });
    await fx.connector.connect();
    expect(fx.connector.activeInstallationId).toBe(4242); // matched the org account login
    expect(fx.tokenClient.posts.length).toBe(1); // installation token minted once

    const teams = await fx.connector.listTeams();
    expect(teams[0]!.slug).toBe('platform');
    const members = await fx.connector.listMembers();
    expect(members[0]!.login).toBe('karl');
    const health = await fx.connector.health();
    expect(health.status).toBe('healthy');
  });
});

describe('GitHubEnterpriseConnector — projects v2 + issue records', () => {
  it('reads Projects v2 through GraphQL and maps issues to records', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/graphql', {
      data: { organization: { projectsV2: { nodes: [{ id: 'PVT_1', number: 3, title: 'Sustaining', closed: false, items: { totalCount: 12 }, url: 'https://github.test/orgs/acme/projects/3' }] } } },
      errors: null,
    });
    http.stub('GET', '/orgs/acme/repos', [{ id: 1, name: 'core', full_name: 'acme/core', private: false, archived: false, default_branch: 'main', html_url: null, updated_at: null, permissions: null }]);
    http.stub('GET', '/repos/acme/core/issues', [{ id: 101, number: 7, title: 'Broken build', body: 'repro', state: 'open', user: { login: 'karl', id: 5 }, labels: [{ name: 'ci' }], html_url: 'https://github.test/acme/core/issues/7', created_at: '2024-03-01T10:00:00Z', updated_at: '2024-03-01T10:00:00Z', closed_at: null }]);
    const fx = githubFixture({ http });
    await fx.connector.connect();

    const projects = await fx.connector.listProjectsV2();
    expect(projects[0]!.title).toBe('Sustaining');
    expect(projects[0]!.items?.totalCount).toBe(12);
    const graphql = http.lastBody('POST', '/graphql') as { query: string; variables: Record<string, unknown> };
    expect(graphql.query).toContain('projectsV2(first: 20)');
    expect(graphql.variables).toEqual({ org: 'acme' });

    const page = await fx.connector.listRecords({ kinds: ['ticket'], updatedSince: null, limit: 10, cursor: null, search: null });
    expect(page.records[0]!.id).toBe('core#7');
    expect(page.records[0]!.url).toBe('https://github.test/acme/core/issues/7');
  });

  it('surfaces GraphQL errors as typed platform errors and rejects missing signer config', async () => {
    const http = new FakeEnterpriseClient();
    http.stub('POST', '/graphql', { data: null, errors: [{ type: 'NOT_FOUND', message: 'org missing' }] });
    const fx = githubFixture({ http });
    await fx.connector.connect();
    await expect(fx.connector.listProjectsV2()).rejects.toBeInstanceOf(ConnectorPlatformError);

    const bare = connectorHarness('github-enterprise', { appId: 1, org: 'acme', webhookSecret: 's' }, { http: new FakeEnterpriseClient() });
    expect(() => new GitHubEnterpriseConnector(bare.ctx)).toThrow(ConnectorValidationError);
  });
});
