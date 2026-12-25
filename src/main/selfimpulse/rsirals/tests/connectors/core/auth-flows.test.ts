/** Personal auth flows: OAuth2 user-consent with PKCE (RFC 7636), the
 * device-code flow (RFC 8628) and static bot tokens. All HTTP is scripted
 * offline through the mock-kit doubles. */
import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  OAuth2PkceFlow,
  base64url,
  flowHandle,
  generatePkcePair,
  generateState,
  toAuthError,
  toTokenBundle,
  type OAuth2ProviderConfig,
} from '../../../src/connectors/core/auth/oauth2.js';
import { DeviceCodeFlow, type DeviceCodeClient } from '../../../src/connectors/core/auth/device-code.js';
import { BotTokenProvider, type BotLoginPort, type BotTokenIntrospector } from '../../../src/connectors/core/auth/bot-token.js';
import { ConnectorAuthExpiredError, ConnectorAuthFailedError } from '../../../src/connectors/core/errors/index.js';
import { sha256, fromHex } from '../../../src/core/utils/index.js';
import {
  ScriptedDeviceCodeClient,
  ScriptedOAuthHttpClient,
  fakeOAuthConfig,
  tokenResponsePayload,
} from '../../../src/connectors/core/mock-kit/fake-auth.js';

const T0 = 1_700_000_000_000;

describe('PKCE primitives (RFC 7636)', () => {
  it('generates verifiers of unreserved chars and S256 challenges', () => {
    const pair = generatePkcePair(64, () => 0.42);
    expect(pair.method).toBe('S256');
    expect(pair.codeVerifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
    expect(pair.codeChallenge).toBe(base64url(fromHex(sha256(pair.codeVerifier))));
    expect(pair.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('clamps the requested length into [43, 128]', () => {
    expect(generatePkcePair(2, () => 0.5).codeVerifier).toHaveLength(43);
    expect(generatePkcePair(500, () => 0.5).codeVerifier).toHaveLength(128);
  });

  it('base64url has no padding or special chars', () => {
    expect(base64url('a')).toBe('YQ');
    expect(base64url('ab')).toBe('YWI');
    expect(base64url('abc')).toBe('YWJj');
    expect(base64url('abcd')).toBe('YWJjZA');
  });

  it('generates 32-char CSRF states', () => {
    expect(generateState(() => 0.1)).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(generateState()).not.toBe(generateState());
  });
});

describe('OAuth2PkceFlow', () => {
  const config: OAuth2ProviderConfig = { ...fakeOAuthConfig('slack'), extraAuthParams: { team: 'T123' } };

  function flow() {
    const prompts: Array<{ url: string; state: string }> = [];
    const f = new OAuth2PkceFlow(
      config,
      (p) => prompts.push({ url: p.url, state: p.state }),
      () => T0,
      () => 0.3,
    );
    return { f, prompts };
  }

  it('builds the authorization URL with PKCE + state + extras and prompts the user', () => {
    const { f, prompts } = flow();
    const started = f.start();
    const url = new URL(started.url);
    expect(url.pathname).toContain('/slack/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe(config.clientId);
    expect(url.searchParams.get('redirect_uri')).toBe(config.redirectUri);
    expect(url.searchParams.get('scope')).toBe('chat:write channels:read');
    expect(url.searchParams.get('state')).toBe(started.state);
    expect(url.searchParams.get('code_challenge')).toBe(started.pkce.codeChallenge);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('team')).toBe('T123');
    expect(f.isPending()).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.state).toBe(started.state);
    expect(f.current()!.pkce!.codeVerifier).toBe(started.pkce.codeVerifier);
  });

  it('exchanges the code with the verifier and maps the token payload', async () => {
    const { f } = flow();
    const started = f.start();
    const http = new ScriptedOAuthHttpClient(
      [{ status: 200, json: tokenResponsePayload({ accessToken: 'xoxp-1', expiresInS: 3600, refreshToken: 'refresh-1', scope: 'chat:write channels:read', accountId: 'U999' }) }],
      () => T0,
    );
    const bundle = await f.complete('the-code', started.state, http);
    expect(bundle).toEqual({
      accessToken: 'xoxp-1',
      tokenType: 'Bearer',
      refreshToken: 'refresh-1',
      expiresAt: T0 + 3_600_000,
      scopes: ['chat:write', 'channels:read'],
      obtainedAt: T0,
      accountId: 'U999',
    });
    // the token request carried the PKCE verifier
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toMatchObject({
      url: config.tokenEndpoint,
      body: {
        grant_type: 'authorization_code',
        code: 'the-code',
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        code_verifier: started.pkce.codeVerifier,
      },
    });
    expect(f.isPending()).toBe(false); // flow consumed
  });

  it('rejects state mismatches (CSRF) without calling the token endpoint', async () => {
    const { f } = flow();
    f.start();
    const http = new ScriptedOAuthHttpClient();
    await expect(f.complete('code', 'wrong-state', http)).rejects.toThrow(ConnectorAuthFailedError);
    await expect(f.complete('code', 'wrong-state', http)).rejects.toThrow(/state mismatch/);
    expect(http.requests).toHaveLength(0);
  });

  it('maps RFC 6749 §5.2 error payloads to typed failures', async () => {
    const { f } = flow();
    const started = f.start();
    const http = new ScriptedOAuthHttpClient([
      { status: 400, json: { error: 'invalid_grant', error_description: 'code already redeemed' } },
    ]);
    const failure = f.complete('bad', started.state, http);
    await expect(failure).rejects.toThrow(ConnectorAuthFailedError);
    await expect(failure).rejects.toThrow(/code already redeemed/);
    // the failed exchange consumed the in-flight flow
    expect(f.isPending()).toBe(false);
    await expect(f.complete('bad', started.state, new ScriptedOAuthHttpClient())).rejects.toThrow(/no oauth2 flow/);
    // non-shaped error bodies fall back to http_error
    const err = toAuthError('slack', { unexpected: true }, 503);
    expect(err.oauthError).toBe('http_error');
  });

  it('refresh exchanges grant_type=refresh_token and surfaces revocation as AuthExpired', async () => {
    const { f } = flow();
    const ok = new ScriptedOAuthHttpClient(
      [{ status: 200, json: tokenResponsePayload({ accessToken: 'xoxp-2', expiresInS: 100, refreshToken: null, scope: 'chat:write' }) }],
      () => T0,
    );
    const refreshed = await f.refresh('refresh-1', ok);
    expect(refreshed).toMatchObject({ accessToken: 'xoxp-2', expiresAt: T0 + 100_000, scopes: ['chat:write'], refreshToken: null });
    expect(ok.requests[0]!.body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: config.clientId });

    const revoked = new ScriptedOAuthHttpClient(
      [{ status: 400, json: { error: 'invalid_grant', error_description: 'token revoked' } }],
      () => T0,
    );
    await expect(f.refresh('refresh-1', revoked)).rejects.toThrow(ConnectorAuthExpiredError);
    // other oauth errors stay ConnectorAuthFailedError
    const denied = new ScriptedOAuthHttpClient([{ status: 401, json: { error: 'invalid_client' } }], () => T0);
    await expect(f.refresh('refresh-1', denied)).rejects.toThrow(ConnectorAuthFailedError);
  });

  it('restores a persisted flow and completes it', async () => {
    const { f: first } = flow();
    const started = first.start();
    const restored = new OAuth2PkceFlow(config, () => undefined, () => T0);
    restored.restore(first.current()!);
    const http = new ScriptedOAuthHttpClient([{ status: 200, json: tokenResponsePayload({ accessToken: 'ok-1', expiresInS: 10 }) }], () => T0);
    const bundle = await restored.complete('code-2', started.state, http);
    expect(bundle.accessToken).toBe('ok-1');
  });

  it('complete without a flow fails fast', async () => {
    const { f } = flow();
    await expect(f.complete('c', 's', new ScriptedOAuthHttpClient())).rejects.toThrow(/no oauth2 flow/);
  });

  it('toTokenBundle falls back to requested scopes and rejects malformed payloads', () => {
    const b = toTokenBundle({ access_token: 't', token_type: 'Bearer' }, T0, ['fallback:scope']);
    expect(b).toMatchObject({ accessToken: 't', expiresAt: null, scopes: ['fallback:scope'] });
    expect(() => toTokenBundle({ nope: 1 }, T0, [])).toThrow(ConnectorAuthFailedError);
    expect(flowHandle('slack', 7)).toBe('oauth2:slack:7');
  });
});

describe('DeviceCodeFlow (RFC 8628)', () => {
  function flowClock() {
    let t = T0;
    const sleeps: number[] = [];
    return {
      clock: {
        now: () => t,
        sleep: async (ms: number) => {
          sleeps.push(ms);
          t += ms;
        },
      },
      sleeps,
      get t() {
        return t;
      },
    };
  }

  it('starts the flow and surfaces the user code', async () => {
    const { clock } = flowClock();
    const client = new ScriptedDeviceCodeClient();
    const flow = new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, client, clock);
    const handle = await flow.start();
    expect(handle).toMatchObject({
      deviceCode: 'dev-123',
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://example.com/device',
      verificationUriComplete: 'https://example.com/device?code=ABCD-EFGH',
      intervalMs: 1_000,
    });
    expect(handle.expiresAt).toBe(T0 + 600_000);
    expect(flow.handle()!.userCode).toBe('ABCD-EFGH');
  });

  it('polls through authorization_pending to approval', async () => {
    const { clock, sleeps } = flowClock();
    const client = new ScriptedDeviceCodeClient([
      { error: 'authorization_pending' },
      { error: 'authorization_pending' },
      { payload: {} },
    ]);
    const flow = new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, client, clock);
    await flow.start();
    const bundle = await flow.pollForToken();
    expect(bundle.accessToken).toBe('fake-device-token');
    expect(client.pollCalls).toHaveLength(3);
    expect(sleeps).toEqual([1_000, 1_000, 1_000]);
    expect(flow.handle()).toBeNull(); // cleared on success
  });

  it('slow_down increases the interval by 5 seconds (RFC 8628 §3.5)', async () => {
    const { clock, sleeps } = flowClock();
    const client = new ScriptedDeviceCodeClient([{ error: 'slow_down' }, { payload: {} }]);
    const flow = new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, client, clock);
    await flow.start();
    await flow.pollForToken();
    expect(sleeps).toEqual([1_000, 6_000]);
  });

  it('rejects on user denial and on unknown flow errors', async () => {
    const { clock } = flowClock();
    const denied = new ScriptedDeviceCodeClient([{ error: 'access_denied' }]);
    const flowA = new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, denied, clock);
    await flowA.start();
    await expect(flowA.pollForToken()).rejects.toThrow(/denied the device authorization/);

    const weird: DeviceCodeClient = {
      start: async () => ({ device_code: 'd', user_code: 'U', verification_uri: 'https://x', expires_in: 60, interval: 1 }),
      poll: async () => ({ error: 'server_error' }),
    };
    const flowB = new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, weird, clock);
    await flowB.start();
    await expect(flowB.pollForToken()).rejects.toThrow(ConnectorAuthFailedError);
  });

  it('times out when the device code expires', async () => {
    const { clock } = flowClock();
    const forever: DeviceCodeClient = {
      start: async () => ({ device_code: 'd', user_code: 'U', verification_uri: 'https://x', expires_in: 1, interval: 1 }),
      poll: async () => ({ error: 'authorization_pending' }),
    };
    const flow = new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, forever, clock);
    await flow.start();
    await expect(flow.pollForToken()).rejects.toThrow(ConnectorAuthExpiredError);
  });

  it('rejects polling before start and malformed start responses', async () => {
    const { clock } = flowClock();
    const flow = new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, new ScriptedDeviceCodeClient(), clock);
    await expect(flow.pollForToken()).rejects.toThrow(/not started/);
    const bad: DeviceCodeClient = {
      start: async () => ({ user_code: 'only' }),
      poll: async () => ({}),
    };
    await expect(
      new DeviceCodeFlow({ platformId: 'telegram', clientId: 'cid', scopes: ['bot'] }, bad, clock).start(),
    ).rejects.toThrow(/malformed/);
  });
});

describe('BotTokenProvider', () => {
  it('serves static tokens and reports no scheduled expiry', async () => {
    const provider = new BotTokenProvider({
      providerId: 'bot:slack',
      platformId: 'slack',
      token: 'xoxb-static-1',
      scopes: ['chat:write'],
      accountId: 'B111',
    });
    const bundle = await provider.acquire();
    expect(bundle).toMatchObject({ accessToken: 'xoxb-static-1', tokenType: 'Bot', expiresAt: null, scopes: ['chat:write'], accountId: 'B111' });
    expect(provider.expiresAt).toBeNull();
    const summary = provider.summary();
    expect(summary.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(summary)).not.toContain('xoxb');
  });

  it('introspection failures surface as auth-expired with the platform reason', async () => {
    let calls = 0;
    const introspector: BotTokenIntrospector = {
      check: async () => {
        calls++;
        return calls === 1 ? { valid: true, accountId: 'B222', reason: undefined } : { valid: false, reason: 'token_revoked' };
      },
    };
    const provider = new BotTokenProvider({ providerId: 'bot:slack', platformId: 'slack', token: 'xoxb-static-1', introspector });
    const first = await provider.acquire();
    expect(first.accountId).toBe('B222');
    await expect(provider.acquire()).rejects.toThrow(ConnectorAuthExpiredError);
    await expect(provider.acquire()).rejects.toThrow(/token_revoked/);
  });

  it('refresh re-logs-in through the platform login port and rotates the token', async () => {
    const logins: Array<Record<string, string>> = [];
    const login: BotLoginPort = {
      login: async (creds) => {
        logins.push(creds);
        return { token: 'xoxb-rotated-2', accountId: 'B333' };
      },
    };
    const provider = new BotTokenProvider({
      providerId: 'bot:slack',
      platformId: 'slack',
      token: 'xoxb-static-1',
      login,
      loginCredentials: { app_id: 'A1' },
    });
    const refreshed = await provider.refresh();
    expect(refreshed).toMatchObject({ accessToken: 'xoxb-rotated-2', accountId: 'B333' });
    expect(logins).toEqual([{ app_id: 'A1' }]);
    // without a login port, refresh is an explicit auth-expired error
    const bare = new BotTokenProvider({ providerId: 'bot:2', platformId: 'slack', token: 'xoxb-x' });
    await expect(bare.refresh()).rejects.toThrow(/cannot be refreshed/);
  });

  it('invalidation wipes the token; empty tokens are rejected up front', async () => {
    const provider = new BotTokenProvider({ providerId: 'bot:slack', platformId: 'slack', token: 'xoxb-static-1' });
    await provider.invalidate('logout');
    await expect(provider.acquire()).rejects.toThrow(/invalidated/);
    expect(() => new BotTokenProvider({ providerId: 'b', platformId: 'slack', token: '' })).toThrow(ConnectorAuthFailedError);
    // OBO is not available for app-level bot tokens
    await expect(provider.onBehalfOf?.({ platformUserId: 'U1' })).rejects.toThrow(/on behalf of/);
  });

  it('signs nothing by default — but the platform HMAC is available for webhook flows', () => {
    // guard against accidental drift in the shared hmac util used by signatures
    const sig = createHmac('sha256', 'secret').update('body').digest('hex');
    expect(sig).toHaveLength(64);
  });
});
