/**
 * Microsoft Graph auth (REQUIRED coverage — OBO exchange correctness): the
 * client-credentials grant body (grant_type, client_id, secret, .default
 * scope), the certificate-credential client-assertion path, and the OBO v2
 * exchange — grant type, `requested_token_use: on_behalf_of`, the inbound
 * user's assertion in `assertion`, delegated scopes — with per-user caching
 * and early refresh. Token-endpoint responses come from the fake client.
 */
import { describe, expect, it } from 'vitest';
import { MsGraphAuthProvider, OBO_GRANT_TYPE } from '../../../src/connectors/enterprise/msgraph/auth.js';
import { fetchGraphTokenClient } from '../../../src/connectors/enterprise/msgraph/connector.js';
import { decodeJwtShape } from '../../../src/connectors/core/auth/enterprise.js';
import { ConnectorAuthFailedError } from '../../../src/connectors/core/errors/index.js';
import { FakeTokenClient, HmacTestSigner, ManualClock } from './helpers.js';

function provider(opts: Partial<ConstructorParameters<typeof MsGraphAuthProvider>[0]> = {}) {
  const clock = new ManualClock();
  const client = new FakeTokenClient();
  const auth = new MsGraphAuthProvider({
    entraTenantId: 'entra-tenant-1',
    clientId: 'client-1',
    clientSecret: 'secret-1',
    authBase: 'https://login.microsoftonline.com',
    graphScope: 'https://graph.microsoft.com/.default',
    delegatedScopes: ['https://graph.microsoft.com/Mail.Read'],
    client,
    clock: clock.now,
    ...opts,
  });
  return { auth, client, clock };
}

describe('MsGraphAuthProvider — client credentials (app-only)', () => {
  it('runs the client-credentials grant against the v2 tenant endpoint', async () => {
    const { auth, client } = provider();
    const bundle = await auth.acquire();
    expect(bundle.accessToken).toBe('token-1');
    expect(client.calls.length).toBe(1);
    const call = client.calls[0]!;
    expect(call.url).toBe('https://login.microsoftonline.com/entra-tenant-1/oauth2/v2.0/token');
    expect(call.body['grant_type']).toBe('client_credentials');
    expect(call.body['client_id']).toBe('client-1');
    expect(call.body['client_secret']).toBe('secret-1');
    expect(call.body['scope']).toBe('https://graph.microsoft.com/.default');
  });

  it('caches the app token until near expiry (no re-mint inside the window)', async () => {
    const { auth, client, clock } = provider();
    await auth.acquire();
    await auth.acquire();
    expect(client.calls.length).toBe(1);
    clock.advance(3_550_000); // 59m10s — inside the 1h token, past the refresh margin
    await auth.acquire();
    expect(client.calls.length).toBe(2);
  });

  it('uses a signed JWT client assertion when a signer is configured', async () => {
    const { auth, client } = provider({ signer: new HmacTestSigner('cert-key') });
    await auth.acquire();
    const call = client.calls[0]!;
    expect(call.body['client_secret']).toBeUndefined();
    expect(call.body['client_assertion_type']).toBe('urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
    const { claims } = decodeJwtShape(call.body['client_assertion']!);
    expect(claims.iss).toBe('client-1');
    expect(claims.aud).toContain('/entra-tenant-1/oauth2/v2.0/token');
    expect(claims.exp! - claims.iat).toBe(600);
  });
});

describe('MsGraphAuthProvider — OBO exchange', () => {
  it('exchanges the user assertion for a delegated token with the OBO grant', async () => {
    const { auth, client } = provider();
    const bundle = await auth.onBehalfOf({ platformUserId: 'user-assertion-jwt', scopes: ['https://graph.microsoft.com/Mail.Read', 'https://graph.microsoft.com/Mail.Send'] });
    expect(bundle.accessToken).toBe('token-1');
    const call = client.calls[0]!;
    expect(call.body['grant_type']).toBe(OBO_GRANT_TYPE);
    expect(call.body['assertion']).toBe('user-assertion-jwt');
    expect(call.body['requested_token_use']).toBe('on_behalf_of');
    expect(call.body['scope']).toBe('https://graph.microsoft.com/Mail.Read https://graph.microsoft.com/Mail.Send');
    expect(call.body['client_id']).toBe('client-1');
    expect(call.body['client_secret']).toBe('secret-1');
  });

  it('caches delegated tokens per user (second call = no exchange)', async () => {
    const { auth, client } = provider();
    await auth.onBehalfOf({ platformUserId: 'user-a' });
    await auth.onBehalfOf({ platformUserId: 'user-a' });
    expect(client.calls.length).toBe(1);
    await auth.onBehalfOf({ platformUserId: 'user-b' });
    expect(client.calls.length).toBe(2);
    expect(client.calls[1]!.body['assertion']).toBe('user-b');
  });

  it('refreshes the delegated token when the cache window lapses', async () => {
    const { auth, client, clock } = provider();
    await auth.onBehalfOf({ platformUserId: 'user-a' });
    clock.advance(3_550_000);
    await auth.onBehalfOf({ platformUserId: 'user-a' });
    expect(client.calls.length).toBe(2);
    expect(client.calls.filter((c) => c.body['grant_type'] === OBO_GRANT_TYPE).length).toBe(2);
  });

  it('falls back to the configured delegated scopes when none are provided', async () => {
    const { auth, client } = provider();
    await auth.onBehalfOf({ platformUserId: 'user-c' });
    expect(client.calls[0]!.body['scope']).toBe('https://graph.microsoft.com/Mail.Read');
  });

  it('drops individual user caches and reports the count', async () => {
    const { auth } = provider();
    await auth.onBehalfOf({ platformUserId: 'u1' });
    await auth.onBehalfOf({ platformUserId: 'u2' });
    expect(auth.delegatedUserCount).toBe(2);
    expect(auth.dropUserCache('u1')).toBe(true);
    expect(auth.delegatedUserCount).toBe(1);
  });

  it('never exposes the token in the summary (fingerprint only)', () => {
    const { auth } = provider();
    const summary = auth.summary();
    expect(summary.fingerprint.length).toBeGreaterThan(0);
    expect(JSON.stringify(summary)).not.toContain('token-');
  });
});

describe('MsGraphAuthProvider — failure modes', () => {
  it('fails with the typed auth error on a malformed token response', async () => {
    const client = new FakeTokenClient().onGrant('client_credentials', () => ({ error: 'invalid_client' }));
    const auth = new MsGraphAuthProvider({
      entraTenantId: 't',
      clientId: 'c',
      clientSecret: 's',
      authBase: 'https://login.microsoftonline.com',
      graphScope: 's',
      delegatedScopes: [],
      client,
    });
    await expect(auth.acquire()).rejects.toBeInstanceOf(ConnectorAuthFailedError);
  });

  it('fetchGraphTokenClient maps non-2xx token endpoints to the typed error', async () => {
    const failing = (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as typeof fetch;
    const client = fetchGraphTokenClient(failing);
    await expect(client.postToken('https://login.test/token', {})).rejects.toThrow(/400/);
  });
});
