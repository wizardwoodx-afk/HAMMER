/**
 * OAuth 2.0 helpers for connector authorization: PKCE (RFC 7636, S256),
 * CSRF state issuance/consumption, the authorize-URL builder and the two
 * token grants connectors need (authorization code, refresh token).
 *
 * Security posture:
 *  - `code_verifier` is 32 random bytes, base64url-encoded (43 chars, inside
 *    the RFC's 43-128 unreserved-character range); the challenge is its
 *    SHA-256, never the verifier itself.
 *  - `state` is a random nonce bound to the connector and redirect URI with
 *    an HMAC, single-use and TTL-bounded. A state that was issued for one
 *    connector cannot be replayed against another.
 *  - Token endpoint responses are parsed through a zod schema before any
 *    field is trusted; provider errors become typed connector errors whose
 *    messages are redacted by the error taxonomy.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import {
  ConnectorAuthError,
  ConnectorResponseError,
  ConnectorStateError
} from './errors'

/* ── PKCE ───────────────────────────────────────────────────────────────── */

export interface PkcePair {
  readonly verifier: string
  readonly challenge: string
  readonly method: 'S256'
}

export type RandomBytesSource = (size: number) => Uint8Array

/** RFC 7636 §4.1: 43-128 characters from the unreserved set. */
const PKCE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/

/** Generates a PKCE pair: random verifier + S256 challenge. */
export function generatePkce(random: RandomBytesSource = randomBytes): PkcePair {
  const verifier = Buffer.from(random(32)).toString('base64url')
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')
  return { verifier, challenge, method: 'S256' }
}

export function isValidPkceVerifier(verifier: string): boolean {
  return PKCE_VERIFIER_RE.test(String(verifier ?? ''))
}

/* ── State (CSRF binding) ───────────────────────────────────────────────── */

export interface OAuthState {
  readonly nonce: string
  readonly connectorId: string
  readonly redirectUri: string
  readonly createdAt: number
  /** HMAC of nonce + connector id, so a stolen state is still connector-bound. */
  readonly binding: string
}

export interface OAuthStateStoreOptions {
  /** Secret key for the state binding HMAC (never persisted in the state). */
  readonly secret: Uint8Array | string
  readonly ttlMs?: number
  readonly now?: () => number
  readonly random?: RandomBytesSource
}

const DEFAULT_STATE_TTL_MS = 10 * 60_000

export class OAuthStateStore {
  private readonly issued = new Map<string, OAuthState>()
  private readonly secret: Uint8Array | string
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly random: RandomBytesSource

  constructor(options: OAuthStateStoreOptions) {
    const secretLength = typeof options.secret === 'string' ? options.secret.length : options.secret.byteLength
    if (secretLength === 0) throw new ConnectorStateError('OAuth state store needs a non-empty binding secret')
    this.secret = options.secret
    this.ttlMs = options.ttlMs ?? DEFAULT_STATE_TTL_MS
    this.now = options.now ?? Date.now
    this.random = options.random ?? randomBytes
  }

  /** Issues a fresh state for one authorization attempt. */
  issue(connectorId: string, redirectUri: string): OAuthState {
    if (!connectorId) throw new ConnectorStateError('OAuth state needs a connector id')
    const nonce = Buffer.from(this.random(24)).toString('base64url')
    const state: OAuthState = {
      nonce,
      connectorId,
      redirectUri,
      createdAt: this.now(),
      binding: this.bindingFor(nonce, connectorId)
    }
    this.issued.set(nonce, state)
    this.sweep()
    return state
  }

  /**
   * Consumes a state exactly once and validates freshness and binding.
   * The entry is removed before any check runs, so a failed consume burns
   * the state instead of leaving it replayable.
   */
  consume(nonce: string, expectedConnectorId: string): OAuthState {
    const state = this.issued.get(nonce)
    if (!state) throw new ConnectorStateError('OAuth state is unknown or was already consumed', { details: { connectorId: expectedConnectorId } })
    this.issued.delete(nonce)
    if (this.now() - state.createdAt > this.ttlMs) {
      throw new ConnectorStateError('OAuth state expired before the callback arrived')
    }
    if (state.connectorId !== expectedConnectorId) {
      throw new ConnectorStateError('OAuth state was issued for a different connector')
    }
    const expected = this.bindingFor(nonce, state.connectorId)
    const a = Buffer.from(expected, 'utf8')
    const b = Buffer.from(state.binding, 'utf8')
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ConnectorStateError('OAuth state binding does not verify')
    }
    return state
  }

  /** Number of unexpired states currently held (diagnostics only). */
  get pending(): number {
    this.sweep()
    return this.issued.size
  }

  private bindingFor(nonce: string, connectorId: string): string {
    return createHmac('sha256', this.secret).update(`${nonce}|${connectorId}`).digest('base64url')
  }

  private sweep(): void {
    const now = this.now()
    for (const [nonce, state] of this.issued) {
      if (now - state.createdAt > this.ttlMs) this.issued.delete(nonce)
    }
  }
}

/* ── Provider OAuth descriptor + authorize URL ─────────────────────────── */

export interface OAuthProviderSpec {
  readonly authorizeUrl: string
  readonly tokenUrl: string
  /** Whether the provider accepts PKCE (S256). */
  readonly pkce: boolean
  readonly scopes: readonly string[]
  /** How the client secret is transported at the token endpoint. */
  readonly clientAuth: 'body' | 'basic'
  /** Extra authorize-time parameters some providers require. */
  readonly extraAuthorizeParams?: Readonly<Record<string, string>>
}

export interface AuthorizeUrlParams {
  readonly clientId: string
  readonly redirectUri: string
  readonly state: Pick<OAuthState, 'nonce'>
  readonly scopes?: readonly string[]
  readonly pkce?: PkcePair
  readonly extraParams?: Readonly<Record<string, string>>
}

/** Builds the authorization URL the user is sent to. */
export function buildAuthorizeUrl(spec: OAuthProviderSpec, params: AuthorizeUrlParams): string {
  if (!params.clientId) throw new ConnectorAuthError('OAuth authorize URL needs a client id')
  const url = new URL(spec.authorizeUrl)
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('state', params.state.nonce)
  const scopes = params.scopes ?? spec.scopes
  if (scopes.length > 0) url.searchParams.set('scope', scopes.join(' '))
  if (spec.pkce && params.pkce) {
    url.searchParams.set('code_challenge', params.pkce.challenge)
    url.searchParams.set('code_challenge_method', params.pkce.method)
  }
  for (const [key, value] of Object.entries(spec.extraAuthorizeParams ?? {})) {
    url.searchParams.set(key, value)
  }
  for (const [key, value] of Object.entries(params.extraParams ?? {})) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

/* ── Token grants ──────────────────────────────────────────────────────── */

export const TokenGrantSchema = z
  .object({
    access_token: z.string().min(1),
    token_type: z.string().min(1).default('bearer'),
    // Providers disagree on the wire type (number vs numeric string), so the
    // field is coerced; a negative or non-finite value still fails the grant.
    expires_in: z.coerce.number().finite().nonnegative().optional(),
    refresh_token: z.string().min(1).optional(),
    scope: z.string().optional(),
    error: z.string().optional(),
    error_description: z.string().optional()
  })
  .passthrough()

export type TokenGrant = z.infer<typeof TokenGrantSchema>

/** OAuth error responses: no token, just a provider error code. */
const TokenErrorEnvelope = z
  .object({
    error: z.string().min(1),
    error_description: z.string().optional()
  })
  .passthrough()

export interface ExchangeAuthorizationCodeInput {
  readonly spec: OAuthProviderSpec
  readonly clientId: string
  readonly clientSecret?: string
  readonly redirectUri: string
  readonly code: string
  readonly pkce?: PkcePair
  readonly fetchImpl?: typeof fetch
}

/** Authorization-code grant (with `code_verifier` when PKCE is in play). */
export async function exchangeAuthorizationCode(input: ExchangeAuthorizationCodeInput): Promise<TokenGrant> {
  if (!input.code) throw new ConnectorAuthError('OAuth code exchange needs the authorization code')
  if (input.spec.pkce && !input.pkce) {
    throw new ConnectorAuthError('this provider requires PKCE, but no code verifier was supplied')
  }
  if (input.pkce && !isValidPkceVerifier(input.pkce.verifier)) {
    throw new ConnectorAuthError('the PKCE code verifier is not a valid RFC 7636 verifier')
  }
  const body = new URLSearchParams()
  body.set('grant_type', 'authorization_code')
  body.set('code', input.code)
  body.set('redirect_uri', input.redirectUri)
  body.set('client_id', input.clientId)
  if (input.clientSecret !== undefined && input.spec.clientAuth === 'body') {
    body.set('client_secret', input.clientSecret)
  }
  if (input.spec.pkce && input.pkce) body.set('code_verifier', input.pkce.verifier)
  return postTokenGrant(input.spec, body, input.clientSecret, input.fetchImpl ?? fetch)
}

export interface RefreshTokenInput {
  readonly spec: OAuthProviderSpec
  readonly clientId: string
  readonly clientSecret?: string
  readonly refreshToken: string
  readonly fetchImpl?: typeof fetch
}

/** Refresh-token grant (RFC 6749 §6). */
export async function refreshAccessToken(input: RefreshTokenInput): Promise<TokenGrant> {
  if (!input.refreshToken) throw new ConnectorAuthError('refresh grant needs a refresh token')
  const body = new URLSearchParams()
  body.set('grant_type', 'refresh_token')
  body.set('refresh_token', input.refreshToken)
  body.set('client_id', input.clientId)
  if (input.clientSecret !== undefined && input.spec.clientAuth === 'body') {
    body.set('client_secret', input.clientSecret)
  }
  return postTokenGrant(input.spec, body, input.clientSecret, input.fetchImpl ?? fetch)
}

async function postTokenGrant(
  spec: OAuthProviderSpec,
  body: URLSearchParams,
  clientSecret: string | undefined,
  fetchImpl: typeof fetch
): Promise<TokenGrant> {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json'
  }
  if (spec.clientAuth === 'basic' && clientSecret !== undefined) {
    const clientId = body.get('client_id') ?? ''
    headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`
  }
  let response: Response
  try {
    response = await fetchImpl(spec.tokenUrl, { method: 'POST', headers, body })
  } catch (cause) {
    throw new ConnectorResponseError('token endpoint is unreachable', { cause })
  }
  const text = await response.text()
  let json: unknown
  try {
    json = text === '' ? {} : JSON.parse(text)
  } catch (cause) {
    throw new ConnectorResponseError(`token endpoint returned non-JSON (HTTP ${response.status})`, {
      status: response.status,
      cause,
      details: { contentType: response.headers.get('content-type') ?? '', head: redactHead(text) }
    })
  }
  // OAuth error responses (`{ error, error_description }`) carry no access
  // token, so they are recognized before the grant schema can reject them as
  // malformed. The message is redacted by the error constructor.
  const errorEnvelope = TokenErrorEnvelope.safeParse(json)
  if (errorEnvelope.success) {
    throw new ConnectorAuthError(
      `token endpoint refused the grant: ${errorEnvelope.data.error}${
        errorEnvelope.data.error_description ? ` (${errorEnvelope.data.error_description})` : ''
      }`,
      { status: response.status, details: { providerError: errorEnvelope.data.error } }
    )
  }
  const parsed = TokenGrantSchema.safeParse(json)
  if (!parsed.success) {
    throw new ConnectorResponseError('token endpoint response is malformed', {
      status: response.status,
      details: { issues: parsed.error.issues.slice(0, 5).map((issue) => ({ path: issue.path.join('.'), message: issue.message })) }
    })
  }
  const grant = parsed.data
  if (!response.ok) {
    throw new ConnectorAuthError(`token endpoint responded HTTP ${response.status}`, { status: response.status })
  }
  return grant
}

/** Bounded, redacted slice of an unexpected token-endpoint body (diagnostics only). */
function redactHead(text: string): string {
  // Local, minimal masking: this module must not depend on the vault to log.
  return text
    .slice(0, 200)
    .replace(/([A-Za-z0-9_-]{20,})/g, '[REDACTED]')
}

/* ── Grant projections ─────────────────────────────────────────────────── */

/** Absolute expiry (epoch ms) from `expires_in`; 0 means "never expires". */
export function expiresAtFromGrant(grant: TokenGrant, now = Date.now()): number {
  if (typeof grant.expires_in !== 'number' || grant.expires_in <= 0) return 0
  return now + grant.expires_in * 1000
}

/** Granted scopes split from the space/comma-delimited `scope` field. */
export function scopesFromGrant(grant: TokenGrant): string[] {
  return grant.scope ? grant.scope.split(/[\s,]+/).filter(Boolean) : []
}
