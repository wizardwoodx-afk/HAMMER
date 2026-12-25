import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  buildAuthorizeUrl,
  exchangeAuthorizationCode,
  expiresAtFromGrant,
  generatePkce,
  isValidPkceVerifier,
  OAuthStateStore,
  refreshAccessToken,
  scopesFromGrant,
  type OAuthProviderSpec
} from './oauth'
import { ConnectorAuthError, ConnectorResponseError, ConnectorStateError } from './errors'

const SPEC: OAuthProviderSpec = {
  authorizeUrl: 'https://provider.example/oauth/authorize',
  tokenUrl: 'https://provider.example/oauth/token',
  pkce: true,
  scopes: ['read', 'write'],
  clientAuth: 'body',
  extraAuthorizeParams: { prompt: 'consent' }
}

const BASIC_SPEC: OAuthProviderSpec = { ...SPEC, clientAuth: 'basic' }

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function recordingFetch(body: unknown, status = 200): { fetchImpl: typeof fetch; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    return jsonResponse(body, status)
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

describe('PKCE', () => {
  it('derives an S256 challenge from a 43-char base64url verifier', () => {
    const random = (size: number): Uint8Array => new Uint8Array(size).fill(7)
    const pair = generatePkce(random)
    expect(pair.method).toBe('S256')
    expect(pair.verifier).toHaveLength(43)
    expect(pair.challenge).toBe(createHash('sha256').update(pair.verifier, 'ascii').digest('base64url'))
    expect(pair.challenge).not.toBe(pair.verifier)
    expect(isValidPkceVerifier(pair.verifier)).toBe(true)
  })

  it('rejects verifiers outside the RFC 7636 shape', () => {
    expect(isValidPkceVerifier('short')).toBe(false)
    expect(isValidPkceVerifier('a'.repeat(42))).toBe(false)
    expect(isValidPkceVerifier('a'.repeat(43))).toBe(true)
    expect(isValidPkceVerifier('a'.repeat(128))).toBe(true)
    expect(isValidPkceVerifier('a'.repeat(129))).toBe(false)
    expect(isValidPkceVerifier('bad space '.repeat(6))).toBe(false)
  })
})

describe('OAuth state store', () => {
  it('issues a bound, single-use state', () => {
    const store = new OAuthStateStore({ secret: 'state-secret' })
    const state = store.issue('slack', 'https://app.example/cb')
    expect(state.connectorId).toBe('slack')
    expect(state.redirectUri).toBe('https://app.example/cb')
    expect(state.binding).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(store.consume(state.nonce, 'slack')).toEqual(state)
    expect(store.pending).toBe(0)
    expect(() => store.consume(state.nonce, 'slack')).toThrow(ConnectorStateError)
  })

  it('refuses a state issued for another connector (and burns it)', () => {
    const store = new OAuthStateStore({ secret: 'state-secret' })
    const state = store.issue('slack', 'https://app.example/cb')
    expect(() => store.consume(state.nonce, 'github')).toThrow(/different connector/)
    expect(() => store.consume(state.nonce, 'slack')).toThrow(/already consumed/)
  })

  it('expires states past the TTL', () => {
    let now = 1000
    const store = new OAuthStateStore({ secret: 'state-secret', ttlMs: 500, now: () => now })
    const state = store.issue('slack', 'https://app.example/cb')
    now += 501
    expect(() => store.consume(state.nonce, 'slack')).toThrow(/expired/)
  })

  it('sweeps expired states on issue', () => {
    let now = 0
    const store = new OAuthStateStore({ secret: 'state-secret', ttlMs: 10, now: () => now })
    store.issue('slack', 'https://a')
    now = 100
    store.issue('slack', 'https://b')
    expect(store.pending).toBe(1)
  })

  it('detects a tampered binding', () => {
    const store = new OAuthStateStore({ secret: 'state-secret' })
    const state = store.issue('slack', 'https://app.example/cb')
    ;(state as { binding: string }).binding = 'tampered'
    expect(() => store.consume(state.nonce, 'slack')).toThrow(/binding/)
  })

  it('binds with a different HMAC per secret', () => {
    const a = new OAuthStateStore({ secret: 'one' }).issue('slack', 'https://x')
    const b = new OAuthStateStore({ secret: 'two' }).issue('slack', 'https://x')
    expect(a.binding).not.toBe(b.binding)
  })

  it('refuses an empty binding secret', () => {
    expect(() => new OAuthStateStore({ secret: '' })).toThrow(ConnectorStateError)
  })
})

describe('authorize URL', () => {
  it('carries the standard params, scopes, PKCE and provider extras', () => {
    const pkce = generatePkce()
    const url = new URL(
      buildAuthorizeUrl(SPEC, {
        clientId: 'client-1',
        redirectUri: 'https://app.example/cb',
        state: { nonce: 'nonce-1' },
        pkce
      })
    )
    expect(url.origin + url.pathname).toBe('https://provider.example/oauth/authorize')
    expect(url.searchParams.get('client_id')).toBe('client-1')
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example/cb')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('state')).toBe('nonce-1')
    expect(url.searchParams.get('scope')).toBe('read write')
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('prompt')).toBe('consent')
  })

  it('omits PKCE when the provider does not support it, and honors overrides', () => {
    const url = new URL(
      buildAuthorizeUrl(
        { ...SPEC, pkce: false },
        { clientId: 'c', redirectUri: 'https://cb', state: { nonce: 'n' }, scopes: ['only'], pkce: generatePkce(), extraParams: { access_type: 'offline' } }
      )
    )
    expect(url.searchParams.has('code_challenge')).toBe(false)
    expect(url.searchParams.get('scope')).toBe('only')
    expect(url.searchParams.get('access_type')).toBe('offline')
  })

  it('refuses an empty client id', () => {
    expect(() => buildAuthorizeUrl(SPEC, { clientId: '', redirectUri: 'https://cb', state: { nonce: 'n' } })).toThrow(ConnectorAuthError)
  })
})

describe('authorization-code exchange', () => {
  it('POSTs the real authorization_code body with client secret and verifier', async () => {
    const pkce = generatePkce()
    const { fetchImpl, calls } = recordingFetch({ access_token: 'at-1', token_type: 'bearer', expires_in: 3600, refresh_token: 'rt-1', scope: 'read write' })
    const grant = await exchangeAuthorizationCode({
      spec: SPEC,
      clientId: 'client-1',
      clientSecret: 'shh',
      redirectUri: 'https://app.example/cb',
      code: 'code-1',
      pkce,
      fetchImpl
    })
    expect(grant.access_token).toBe('at-1')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(SPEC.tokenUrl)
    const body = new URLSearchParams(String(calls[0]!.init?.body))
    expect(body.get('grant_type')).toBe('authorization_code')
    expect(body.get('code')).toBe('code-1')
    expect(body.get('redirect_uri')).toBe('https://app.example/cb')
    expect(body.get('client_id')).toBe('client-1')
    expect(body.get('client_secret')).toBe('shh')
    expect(body.get('code_verifier')).toBe(pkce.verifier)
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBeUndefined()
  })

  it('uses the basic authorization header when the provider demands it', async () => {
    const { fetchImpl, calls } = recordingFetch({ access_token: 'at-1' })
    await exchangeAuthorizationCode({
      spec: BASIC_SPEC,
      clientId: 'client-1',
      clientSecret: 'shh',
      redirectUri: 'https://cb',
      code: 'code-1',
      pkce: generatePkce(),
      fetchImpl
    })
    const body = new URLSearchParams(String(calls[0]!.init?.body))
    expect(body.get('client_secret')).toBeNull()
    const headers = calls[0]!.init?.headers as Record<string, string>
    expect(headers.authorization).toBe(`Basic ${Buffer.from('client-1:shh').toString('base64')}`)
  })

  it('refuses a PKCE provider without a verifier, and a malformed verifier', async () => {
    const { fetchImpl } = recordingFetch({ access_token: 'x' })
    await expect(
      exchangeAuthorizationCode({ spec: SPEC, clientId: 'c', redirectUri: 'https://cb', code: 'code', fetchImpl })
    ).rejects.toThrow(/requires PKCE/)
    await expect(
      exchangeAuthorizationCode({
        spec: SPEC,
        clientId: 'c',
        redirectUri: 'https://cb',
        code: 'code',
        pkce: { verifier: 'short', challenge: 'x', method: 'S256' },
        fetchImpl
      })
    ).rejects.toThrow(/valid RFC 7636/)
  })

  it('maps a provider error payload to a typed auth error', async () => {
    const { fetchImpl } = recordingFetch({ error: 'invalid_grant', error_description: 'code expired' }, 400)
    await expect(
      exchangeAuthorizationCode({ spec: SPEC, clientId: 'c', redirectUri: 'https://cb', code: 'code', pkce: generatePkce(), fetchImpl })
    ).rejects.toMatchObject({ kind: 'auth-expired', message: expect.stringContaining('invalid_grant') })
  })

  it('maps non-JSON and malformed token responses to typed response errors', async () => {
    const htmlFetch = (async () => new Response('<html>gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    await expect(
      exchangeAuthorizationCode({ spec: SPEC, clientId: 'c', redirectUri: 'https://cb', code: 'code', pkce: generatePkce(), fetchImpl: htmlFetch })
    ).rejects.toBeInstanceOf(ConnectorResponseError)

    const { fetchImpl } = recordingFetch({ token_type: 'bearer' })
    await expect(
      exchangeAuthorizationCode({ spec: SPEC, clientId: 'c', redirectUri: 'https://cb', code: 'code', pkce: generatePkce(), fetchImpl })
    ).rejects.toBeInstanceOf(ConnectorResponseError)
  })

  it('maps an unreachable endpoint to a typed response error', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    await expect(
      exchangeAuthorizationCode({ spec: SPEC, clientId: 'c', redirectUri: 'https://cb', code: 'code', pkce: generatePkce(), fetchImpl: failing })
    ).rejects.toBeInstanceOf(ConnectorResponseError)
  })
})

describe('refresh grant', () => {
  it('POSTs grant_type=refresh_token with the stored refresh token', async () => {
    const { fetchImpl, calls } = recordingFetch({ access_token: 'at-2', expires_in: '60' })
    const grant = await refreshAccessToken({ spec: SPEC, clientId: 'client-1', clientSecret: 'shh', refreshToken: 'rt-1', fetchImpl })
    expect(grant.access_token).toBe('at-2')
    const body = new URLSearchParams(String(calls[0]!.init?.body))
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('rt-1')
    expect(body.get('client_id')).toBe('client-1')
    expect(body.get('client_secret')).toBe('shh')
  })

  it('refuses an empty refresh token before any network call', async () => {
    const { fetchImpl, calls } = recordingFetch({ access_token: 'x' })
    await expect(refreshAccessToken({ spec: SPEC, clientId: 'c', refreshToken: '', fetchImpl })).rejects.toBeInstanceOf(ConnectorAuthError)
    expect(calls).toHaveLength(0)
  })
})

describe('grant projections', () => {
  it('computes absolute expiry and treats a missing/zero expires_in as never', () => {
    expect(expiresAtFromGrant({ access_token: 'x', token_type: 'bearer' }, 1000)).toBe(0)
    expect(expiresAtFromGrant({ access_token: 'x', token_type: 'bearer', expires_in: 0 }, 1000)).toBe(0)
    expect(expiresAtFromGrant({ access_token: 'x', token_type: 'bearer', expires_in: 60 }, 1000)).toBe(61_000)
  })

  it('splits scopes on spaces and commas', () => {
    expect(scopesFromGrant({ access_token: 'x', token_type: 'bearer', scope: 'read write' })).toEqual(['read', 'write'])
    expect(scopesFromGrant({ access_token: 'x', token_type: 'bearer', scope: 'read,write, admin' })).toEqual(['read', 'write', 'admin'])
    expect(scopesFromGrant({ access_token: 'x', token_type: 'bearer' })).toEqual([])
  })
})
