/**
 * Enterprise HTTP client (REQUIRED coverage): tenant-residency endpoint
 * routing, app vs OBO-delegated auth injection (delegated without a user is
 * rejected; OBO tokens come from the provider's onBehalfOf), consistency-
 * level headers, rate-limit folding into the shared model, the typed error
 * mapping (429 → ConnectorRateLimitError with Retry-After, non-2xx →
 * ConnectorPlatformError) and the raw download port.
 */
import { describe, expect, it } from 'vitest';
import { FetchEnterpriseClient } from '../../../src/connectors/enterprise/client.js';
import type { EnterpriseHttpRequest } from '../../../src/connectors/enterprise/client.js';
import { ConnectorPlatformError, ConnectorRateLimitError, ConnectorAuthFailedError } from '../../../src/connectors/core/errors/index.js';
import type { AuthProvider, OnBehalfOfUser } from '../../../src/connectors/core/ports.js';
import type { TokenBundle, TokenSummary } from '../../../src/connectors/core/schemas/auth.js';
import { RateLimitModel } from '../../../src/connectors/core/ratelimits/model.js';
import { ManualClock, testTenant } from './helpers.js';

/** A scripted fetch implementation (Response objects, no network). */
function scriptedFetch(responses: Array<{ status?: number; headers?: Record<string, string>; body?: unknown }>) {
  let call = 0;
  const seen: Array<{ url: string; method: string; headers: Record<string, string>; body: string | undefined }> = [];
  const fn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    seen.push({
      url: u,
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])),
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    const r = responses[Math.min(call, responses.length - 1)]!;
    call++;
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: r.headers ?? {},
    });
  }) as unknown as typeof fetch;
  return { fetch: fn, seen };
}

/** A minimal auth provider with app + OBO token surfaces. */
class FakeOboProvider implements AuthProvider {
  readonly id = 'fake-obo';
  readonly platformId = 'msgraph';
  readonly kind = 'obo' as const;
  readonly scopes: readonly string[] = [];
  readonly exchanges: OnBehalfOfUser[] = [];
  expiresAt: number | null = null;
  async acquire(): Promise<TokenBundle> {
    return { accessToken: 'app-token', tokenType: 'Bearer', refreshToken: null, expiresAt: null, scopes: [], obtainedAt: 0, accountId: null };
  }
  async refresh(): Promise<TokenBundle> {
    return { accessToken: 'app-token-2', tokenType: 'Bearer', refreshToken: null, expiresAt: null, scopes: [], obtainedAt: 0, accountId: null };
  }
  async invalidate(): Promise<void> {
    return;
  }
  summary(): TokenSummary {
    return { tokenType: 'Bearer', expiresAt: null, scopes: [], obtainedAt: 0, accountId: null, hasRefreshToken: false, fingerprint: 'x' };
  }
  async onBehalfOf(user: OnBehalfOfUser): Promise<TokenBundle> {
    this.exchanges.push(user);
    return { accessToken: `obo-${user.platformUserId}`, tokenType: 'Bearer', refreshToken: null, expiresAt: null, scopes: [], obtainedAt: 0, accountId: null };
  }
}

describe('FetchEnterpriseClient — auth injection', () => {
  it('injects the app token as a Bearer header by default', async () => {
    const http200 = scriptedFetch([{ body: { ok: true } }]);
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, auth: new FakeOboProvider(), fetchFn: http200.fetch });
    await client.request({ method: 'GET', path: '/things' });
    expect(http200.seen[0]!.headers['authorization']).toBe('Bearer app-token');
    expect(http200.seen[0]!.url).toBe('https://api.test.local/things');
  });

  it('runs delegated requests through the provider OBO exchange (user token)', async () => {
    const http200 = scriptedFetch([{ body: {} }]);
    const provider = new FakeOboProvider();
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, auth: provider, fetchFn: http200.fetch });
    await client.request({
      method: 'GET',
      path: '/me/messages',
      auth: 'delegated',
      delegatedUser: { platformUserId: 'user-assertion-token', scopes: ['Mail.Read'] },
    });
    expect(http200.seen[0]!.headers['authorization']).toBe('Bearer obo-user-assertion-token');
    expect(provider.exchanges).toEqual([{ platformUserId: 'user-assertion-token', scopes: ['Mail.Read'] }]);
  });

  it('rejects delegated requests without a user (fail-closed)', async () => {
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, auth: new FakeOboProvider(), fetchFn: scriptedFetch([{ body: {} }]).fetch });
    await expect(client.request({ method: 'GET', path: '/me', auth: 'delegated' })).rejects.toBeInstanceOf(ConnectorPlatformError);
  });

  it('skips the Authorization header entirely for auth:none', async () => {
    const http200 = scriptedFetch([{ body: {} }]);
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, fetchFn: http200.fetch });
    await client.request({ method: 'GET', path: '/public', auth: 'none' });
    expect(http200.seen[0]!.headers['authorization']).toBeUndefined();
  });
});

describe('FetchEnterpriseClient — tenant routing + headers', () => {
  it('routes eu tenants to the residency-pinned base', async () => {
    const http200 = scriptedFetch([{ body: {} }]);
    const client = new FetchEnterpriseClient({
      platform: 'msgraph',
      endpoints: { default: 'https://graph.microsoft.com/v1.0', regions: { eu: 'https://graph.microsoft.eu/v1.0' } },
      fetchFn: http200.fetch,
    });
    await client.request({ method: 'GET', path: '/me', tenant: testTenant({ dataResidency: 'eu' }) });
    expect(http200.seen[0]!.url).toBe('https://graph.microsoft.eu/v1.0/me');
  });

  it('threads the ConsistencyLevel header for advanced queries', async () => {
    const http200 = scriptedFetch([{ body: {} }]);
    const client = new FetchEnterpriseClient({ platform: 'msgraph', endpoints: { default: 'https://graph.microsoft.com/v1.0' }, fetchFn: http200.fetch });
    const req: EnterpriseHttpRequest = { method: 'GET', path: '/me/messages', query: { $search: '"from:x"' }, consistencyLevel: 'eventual' };
    await client.request(req);
    expect(http200.seen[0]!.headers['consistencylevel']).toBe('eventual');
    expect(http200.seen[0]!.url).toContain('%24search=');
  });

  it('sends raw bodies with the overridden content type', async () => {
    const http200 = scriptedFetch([{ body: {} }]);
    const client = new FetchEnterpriseClient({ platform: 'msgraph', endpoints: { default: 'https://graph.microsoft.com/v1.0' }, fetchFn: http200.fetch });
    await client.request({ method: 'POST', path: '/me/sendMail', rawBody: 'cmF3LW1pbWU=', contentType: 'text/plain' });
    expect(http200.seen[0]!.body).toBe('cmF3LW1pbWU=');
    expect(http200.seen[0]!.headers['content-type']).toBe('text/plain');
  });
});

describe('FetchEnterpriseClient — typed error mapping', () => {
  it('maps 429s to ConnectorRateLimitError honoring Retry-After (seconds)', async () => {
    const throttled = scriptedFetch([{ status: 429, headers: { 'retry-after': '7', 'x-ratelimit-remaining': '0' }, body: { error: 'too many requests' } }]);
    const clock = new ManualClock();
    const client = new FetchEnterpriseClient({
      platform: 'test',
      endpoints: { default: 'https://api.test.local' },
      fetchFn: throttled.fetch,
      rateModel: new RateLimitModel('test', clock.now),
    });
    try {
      await client.request({ method: 'GET', path: '/things', bucket: 'test:things' });
      expect.unreachable('429 must throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ConnectorRateLimitError);
      const rate = e as ConnectorRateLimitError;
      expect(rate.retryAfterMs).toBe(7_000);
      expect(rate.retryable).toBe(true);
    }
  });

  it('maps non-2xx to ConnectorPlatformError with the platform code', async () => {
    const failing = scriptedFetch([{ status: 400, body: { error: 'invalid_request', error_description: 'bad scope' } }]);
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, fetchFn: failing.fetch });
    try {
      await client.request({ method: 'POST', path: '/things' });
      expect.unreachable('400 must throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ConnectorPlatformError);
      expect((e as ConnectorPlatformError).platformCode).toBe('invalid_request');
      expect((e as ConnectorPlatformError).status).toBe(400);
      expect((e as ConnectorPlatformError).message).toContain('bad scope');
    }
  });

  it('folds rate headers into the shared model on success', async () => {
    const clock = new ManualClock();
    const model = new RateLimitModel('test', clock.now);
    const withHeaders = scriptedFetch([{ headers: { 'x-ratelimit-remaining': '42', 'x-ratelimit-limit': '5000' }, body: {} }]);
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, fetchFn: withHeaders.fetch, rateModel: model });
    await client.request({ method: 'GET', path: '/things', bucket: 'folded' });
    expect(model.check('folded').allowed).toBe(true);
    expect(model.blockedForMs()).toBe(0);
  });

  it('maps network failures to transport errors (no throw-strings)', async () => {
    const broken = (async () => {
      throw new Error('fetch failed: ECONNREFUSED');
    }) as typeof fetch;
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, fetchFn: broken });
    await expect(client.request({ method: 'GET', path: '/things' })).rejects.toThrow(/ECONNREFUSED/);
  });

  it('downloads binaries through the raw port', async () => {
    const binary = scriptedFetch([{ body: null }]);
    const client = new FetchEnterpriseClient({ platform: 'test', endpoints: { default: 'https://api.test.local' }, fetchFn: binary.fetch });
    const res = await client.download({ method: 'GET', path: '/media/123' });
    expect(res.status).toBe(200);
    expect(res.bytes).toBeInstanceOf(Uint8Array);
  });
});

describe('RateLimitModel admission (shared with every connector)', () => {
  it('blocks local admission when remaining hits zero', async () => {
    const clock = new ManualClock();
    const model = new RateLimitModel('github', clock.now);
    model.update({ 'x-ratelimit-limit': '10', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(clock.now() / 1000) + 60) }, 'bucket-1');
    const check = model.check('bucket-1');
    expect(check.allowed).toBe(false);
    expect(check.waitMs).toBeGreaterThan(0);
  });

  it('registers typed rate-limit hits with the wait hint', () => {
    const clock = new ManualClock();
    const model = new RateLimitModel('msgraph', clock.now);
    const error = model.registerRateLimitHit({ 'retry-after': '3' }, 'bucket-2');
    expect(error).toBeInstanceOf(ConnectorRateLimitError);
    expect(error.retryAfterMs).toBe(3_000);
    expect(error.retryable).toBe(true);
  });
});

/** Auth failure mapping sanity (typed ladder, never throw-strings). */
describe('enterprise auth error mapping', () => {
  it('ConnectorAuthFailedError carries the oauth error code', () => {
    const err = new ConnectorAuthFailedError('exchange failed', 'msgraph', 'invalid_grant');
    expect(err.oauthError).toBe('invalid_grant');
    expect(err.retryable).toBe(false);
  });
});
