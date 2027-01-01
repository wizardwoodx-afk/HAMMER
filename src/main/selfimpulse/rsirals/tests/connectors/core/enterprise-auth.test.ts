/** Enterprise auth: service-account JWT assertions (pluggable RS256-ready
 * signer), on-behalf-of exchange and domain-wide delegation. */
import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  EnterpriseAuthProvider,
  buildAssertion,
  decodeJwtShape,
  parseEnterpriseToken,
  type AssertionClaims,
  type DomainWideDelegationPort,
  type EnterpriseTokenClient,
  type JwtSigner,
  type OboExchangePort,
} from '../../../src/connectors/core/auth/enterprise.js';
import { ConnectorAuthExpiredError, ConnectorAuthFailedError } from '../../../src/connectors/core/errors/index.js';
import type { TokenBundle } from '../../../src/connectors/core/schemas/auth.js';

const T0 = 1_700_000_000_000;

/** HMAC-SHA256 test signer (production injects RS256; the port is pluggable). */
const hs256: JwtSigner = {
  algorithm: 'HS256',
  sign: (data) => createHmac('sha256', 'unit-test-key').update(data).digest('base64url'),
};

function claims(overrides: Partial<AssertionClaims> = {}): AssertionClaims {
  return {
    iss: 'svc-1@project.iam.example.com',
    aud: 'https://oauth.example.com/token',
    scope: 'chat.messages tasks',
    iat: Math.floor(T0 / 1000),
    exp: Math.floor(T0 / 1000) + 3600,
    ...overrides,
  };
}

describe('service-account assertions', () => {
  it('builds a 3-segment JWT with header, claims and signature', () => {
    const jwt = buildAssertion(claims(), hs256, 'key-1');
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const { header, claims: parsed } = decodeJwtShape(jwt);
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT', kid: 'key-1' });
    expect(parsed.iss).toBe('svc-1@project.iam.example.com');
    expect(parsed.aud).toBe('https://oauth.example.com/token');
    expect(parsed.scope).toBe('chat.messages tasks');
    expect(parsed.exp).toBe(parsed.iat + 3600);
    // signature is verifiable with the same key
    const data = `${parts[0]}.${parts[1]}`;
    expect(hs256.sign(data)).toBe(parts[2]);
  });

  it('rejects exp <= iat and malformed JWTs', () => {
    expect(() => buildAssertion(claims({ exp: Math.floor(T0 / 1000) }), hs256)).toThrow(ConnectorAuthFailedError);
    expect(() => decodeJwtShape('two.segments')).toThrow(/three segments/);
    expect(() => decodeJwtShape('!!!.!!!.!!!')).toThrow(/decode failed/);
  });

  it('RS256 signers plug into the same port (header carries the algorithm)', () => {
    const rs256ish: JwtSigner = {
      algorithm: 'RS256',
      sign: (data) => createHmac('sha256', 'rsa-stand-in').update(data).digest('base64url'),
    };
    const jwt = buildAssertion(claims(), rs256ish);
    expect(decodeJwtShape(jwt).header.alg).toBe('RS256');
  });
});

describe('parseEnterpriseToken', () => {
  it('maps token-endpoint payloads including expires_in and account ids', () => {
    const bundle = parseEnterpriseToken(
      { access_token: 'at-1', token_type: 'Bearer', expires_in: 1800, scope: 'a b', account_id: 'acct-9' },
      T0,
      ['fallback'],
      'msgraph',
    );
    expect(bundle).toMatchObject({
      accessToken: 'at-1',
      expiresAt: T0 + 1_800_000,
      scopes: ['a', 'b'],
      accountId: 'acct-9',
      obtainedAt: T0,
    });
  });

  it('falls back to requested scopes; sub substitutes for account_id', () => {
    const b = parseEnterpriseToken({ access_token: 'at-2', sub: 'user-1' }, T0, ['one', 'two'], 'msgraph');
    expect(b.scopes).toEqual(['one', 'two']);
    expect(b.accountId).toBe('user-1');
    expect(b.expiresAt).toBeNull();
  });

  it('rejects non-object payloads and missing access tokens', () => {
    expect(() => parseEnterpriseToken(null, T0, [], 'x')).toThrow(ConnectorAuthFailedError);
    expect(() => parseEnterpriseToken({ hello: 'world' }, T0, [], 'x')).toThrow(/missing access_token/);
  });
});

describe('EnterpriseAuthProvider', () => {
  function tokenClient(responses: Array<Record<string, unknown>>): EnterpriseTokenClient & { calls: Array<Record<string, string>> } {
    const calls: Array<Record<string, string>> = [];
    let i = 0;
    return {
      calls,
      postToken: async (_url, body) => {
        calls.push(body);
        return responses[Math.min(i++, responses.length - 1)] ?? { access_token: 'fallback' };
      },
    };
  }

  it('serves static app tokens without network calls', async () => {
    const client = tokenClient([{ access_token: 'never' }]);
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:msgraph',
      platformId: 'msgraph',
      kind: 'service-account',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: ['tasks'],
      credential: { appToken: 'app-level-token' },
      client,
      clock: () => T0,
    });
    const bundle = await provider.acquire();
    expect(bundle).toMatchObject({ accessToken: 'app-level-token', expiresAt: null, scopes: ['tasks'] });
    expect(client.calls).toHaveLength(0);
    const summary = provider.summary();
    expect(JSON.stringify(summary)).not.toContain('app-level-token');
    expect(summary.accountId).toBeNull();
  });

  it('mints app tokens from signed assertions (jwt-bearer grant)', async () => {
    const client = tokenClient([{ access_token: 'minted-1', expires_in: 3600, scope: 'tasks chat' }]);
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:google',
      platformId: 'google',
      kind: 'service-account',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: ['tasks', 'chat'],
      credential: { serviceAccountEmail: 'svc-1@project.iam.example.com', signer: hs256, kid: 'key-1' },
      client,
      clock: () => T0,
    });
    const bundle = await provider.acquire();
    expect(bundle).toMatchObject({ accessToken: 'minted-1', expiresAt: T0 + 3_600_000 });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]!.grant_type).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const { header, claims: parsed } = decodeJwtShape(client.calls[0]!.assertion!);
    expect(header.kid).toBe('key-1');
    expect(parsed.iss).toBe('svc-1@project.iam.example.com');
    expect(parsed.aud).toBe('https://oauth.example.com/token');
    expect(parsed.scope).toBe('tasks chat');
  });

  it('caches the minted app token until near-expiry', async () => {
    const client = tokenClient([{ access_token: 'minted-1', expires_in: 3600 }]);
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:google',
      platformId: 'google',
      kind: 'service-account',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: ['tasks'],
      credential: { serviceAccountEmail: 'svc@x', signer: hs256 },
      client,
      clock: () => T0,
    });
    await provider.acquire();
    await provider.acquire();
    expect(client.calls).toHaveLength(1);
    expect(provider.expiresAt).toBe(T0 + 3_600_000);
  });

  it('fails fast when no usable credential is configured', async () => {
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:x',
      platformId: 'msgraph',
      kind: 'service-account',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: [],
      credential: {},
      client: tokenClient([]),
      clock: () => T0,
    });
    await expect(provider.acquire()).rejects.toThrow(/neither appToken/);
    await provider.invalidate();
    expect(provider.expiresAt).toBeNull();
  });

  it('OBO: exchanges the app token for user-scoped tokens and caches per user', async () => {
    const exchanges: Array<{ appToken: string; userAssertion: string; scopes: string[] }> = [];
    const obo: OboExchangePort = {
      exchange: async (input) => {
        exchanges.push({ appToken: input.appToken, userAssertion: input.userAssertion, scopes: [...input.scopes] });
        return { accessToken: `user-token-${input.userAssertion}`, tokenType: 'Bearer', refreshToken: null, expiresAt: T0 + 600_000, scopes: [...input.scopes], obtainedAt: T0, accountId: input.userAssertion };
      },
    };
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:msgraph',
      platformId: 'msgraph',
      kind: 'obo',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: ['tasks'],
      credential: { appToken: 'app-token-1' },
      client: tokenClient([]),
      obo,
      clock: () => T0,
    });
    const u1 = await provider.onBehalfOf!({ platformUserId: 'U1' });
    expect(u1).toMatchObject({ accessToken: 'user-token-U1', accountId: 'U1', scopes: ['tasks'] });
    expect(exchanges).toEqual([{ appToken: 'app-token-1', userAssertion: 'U1', scopes: ['tasks'] }]);
    // cached: no second exchange for the same user while unexpired
    const u1Again = await provider.onBehalfOf!({ platformUserId: 'U1' });
    expect(u1Again.accessToken).toBe('user-token-U1');
    expect(exchanges).toHaveLength(1);
    // a different user (and narrowed scopes) exchanges again
    const u2 = await provider.onBehalfOf!({ platformUserId: 'U2', scopes: ['tasks', 'calendar'] });
    expect(u2.scopes).toEqual(['tasks', 'calendar']);
    expect(exchanges).toHaveLength(2);
    expect(exchanges[1]!.userAssertion).toBe('U2');
  });

  it('OBO guardrails: wrong kind or missing port fail closed', async () => {
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:msgraph',
      platformId: 'msgraph',
      kind: 'service-account',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: [],
      credential: { appToken: 'x' },
      client: tokenClient([]),
      clock: () => T0,
    });
    await expect(provider.onBehalfOf!({ platformUserId: 'U1' })).rejects.toThrow(/cannot act on behalf/);
    const noPort = new EnterpriseAuthProvider({
      providerId: 'ent:msgraph',
      platformId: 'msgraph',
      kind: 'obo',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: [],
      credential: { appToken: 'x' },
      client: tokenClient([]),
      clock: () => T0,
    });
    await expect(noPort.onBehalfOf!({ platformUserId: 'U1' })).rejects.toThrow(/no OBO exchange port/);
  });

  it('domain-wide delegation: impersonates the user with sub in the assertion', async () => {
    const delegations: Array<{ assertion: string; userEmail: string; scopes: string[] }> = [];
    const dwd: DomainWideDelegationPort = {
      delegate: async (input) => {
        delegations.push({ assertion: input.serviceAccountAssertion, userEmail: input.userEmail, scopes: [...input.scopes] });
        const bundle: TokenBundle = {
          accessToken: `dwd-${input.userEmail}`,
          tokenType: 'Bearer',
          refreshToken: null,
          expiresAt: T0 + 300_000,
          scopes: [...input.scopes],
          obtainedAt: T0,
          accountId: input.userEmail,
        };
        return bundle;
      },
    };
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:google',
      platformId: 'google',
      kind: 'domain-delegation',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: ['admin.directory.user.readonly'],
      credential: { serviceAccountEmail: 'svc-1@project.iam.example.com', signer: hs256 },
      client: tokenClient([]),
      dwd,
      clock: () => T0,
    });
    const asAdmin = await provider.delegate('admin@example.com');
    expect(asAdmin).toMatchObject({ accessToken: 'dwd-admin@example.com', accountId: 'admin@example.com' });
    expect(delegations).toHaveLength(1);
    // the assertion must carry the impersonated subject
    const { claims: parsed } = decodeJwtShape(delegations[0]!.assertion);
    expect(parsed.sub).toBe('admin@example.com');
    expect(parsed.iss).toBe('svc-1@project.iam.example.com');
    // guardrails
    await expect(provider.onBehalfOf!({ platformUserId: 'U1' })).rejects.toThrow(/cannot act on behalf/);
    const wrongKind = new EnterpriseAuthProvider({
      providerId: 'ent:google',
      platformId: 'google',
      kind: 'service-account',
      tokenEndpoint: 'x',
      scopes: [],
      credential: { serviceAccountEmail: 'svc', signer: hs256 },
      client: tokenClient([]),
      clock: () => T0,
    });
    await expect(wrongKind.delegate('a@b.c')).rejects.toThrow(/cannot delegate/);
    const noCreds = new EnterpriseAuthProvider({
      providerId: 'ent:google',
      platformId: 'google',
      kind: 'domain-delegation',
      tokenEndpoint: 'x',
      scopes: [],
      credential: {},
      client: tokenClient([]),
      dwd: {
        delegate: async () => ({
          accessToken: 'never',
          tokenType: 'Bearer',
          refreshToken: null,
          expiresAt: null,
          scopes: [],
          obtainedAt: T0,
          accountId: null,
        }),
      },
      clock: () => T0,
    });
    await expect(noCreds.delegate('a@b.c')).rejects.toThrow(/needs a service account/);
  });

  it('app-token expiry (when the platform reports one) forces re-minting', async () => {
    let calls = 0;
    const client: EnterpriseTokenClient = {
      postToken: async () => {
        calls++;
        return { access_token: `minted-${calls}`, expires_in: 60 }; // 60s TTL
      },
    };
    let t = T0;
    const provider = new EnterpriseAuthProvider({
      providerId: 'ent:google',
      platformId: 'google',
      kind: 'service-account',
      tokenEndpoint: 'https://oauth.example.com/token',
      scopes: [],
      credential: { serviceAccountEmail: 'svc', signer: hs256 },
      client,
      clock: () => t,
    });
    await provider.acquire();
    expect(calls).toBe(1);
    t += 120_000; // past expiry
    const again = await provider.acquire();
    expect(again.accessToken).toBe('minted-2');
    expect(calls).toBe(2);
  });

  it('ConnectorAuthExpiredError distinguishes revocation for callers', () => {
    expect(new ConnectorAuthExpiredError('x', 'google').retryable).toBe(true);
    expect(new ConnectorAuthFailedError('x', 'google', 'bad').retryable).toBe(false);
  });
});
