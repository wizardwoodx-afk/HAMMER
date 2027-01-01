/**
 * OAuth2 user-consent flow with PKCE (RFC 7636) for personal connectors.
 * Builds authorization URLs with S256 code challenges, exchanges codes for
 * TokenBundles, refreshes via refresh-token grants, and parses RFC 6749 §5.2
 * errors. HTTP stays behind the `OAuthHttpClient` port (SDK-free domain
 * logic, mockable offline). Token material NEVER appears in errors — see
 * `redactConnectorDetails` — or logs.
 */
import { ValidationError } from '../../../core/errors/index.js';
import { fromHex, randomHex, sha256, toBase64 } from '../../../core/utils/index.js';
import { ConnectorAuthFailedError, ConnectorAuthExpiredError } from '../errors/index.js';
import type { AuthFlowState, OAuthError, PkcePair, TokenBundle, TokenResponse } from '../schemas/auth.js';
import { TokenResponseSchema, OAuthErrorSchema, PkcePairSchema } from '../schemas/auth.js';

/** base64url without padding (RFC 7636 §4.2 challenge encoding). */
export function base64url(input: string | Uint8Array): string {
  return toBase64(input).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Unreserved characters used by code verifiers (RFC 7636 §4.1). */
const VERIFIER_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

/**
 * Generate a PKCE pair: verifier (43–128 unreserved chars) + S256 challenge.
 * `length` clamps to [43, 128].
 */
export function generatePkcePair(length = 64, rand: () => number = Math.random): PkcePair {
  const clamped = Math.max(43, Math.min(128, Math.floor(length)));
  let verifier = '';
  while (verifier.length < clamped) {
    const r = rand();
    verifier += VERIFIER_ALPHABET[Math.floor(r * VERIFIER_ALPHABET.length)]!;
  }
  // S256: BASE64URL-ENCODE(SHA256(ASCII(code_verifier)))
  const challenge = base64url(fromHex(sha256(verifier)));
  return PkcePairSchema.parse({ codeVerifier: verifier, codeChallenge: challenge, method: 'S256' });
}

/** CSRF `state` token. */
export function generateState(rand: () => number = Math.random): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars[Math.floor(rand() * chars.length)]!;
  return out;
}

/** Static provider configuration (from connector config, not secrets). */
export interface OAuth2ProviderConfig {
  platformId: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  redirectUri: string;
  scopes: readonly string[];
  /** Extra query params merged into the authorization URL (e.g. Slack's `user=`). */
  extraAuthParams?: Record<string, string>;
}

/** Minimal HTTP port for token endpoint calls (injected by infra / mock-kit). */
export interface OAuthHttpClient {
  /** POST a form-encoded body; returns {status, json}. Never throws on HTTP errors. */
  postForm(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<{ status: number; json: unknown }>;
}

/** Callback for surfacing the authorization URL to the user. */
export type AuthorizationPrompt = (input: { url: string; state: string; expiresInMs: number | null }) => void;

/** Convert an RFC 6749 error payload into a typed auth failure. */
export function toAuthError(platformId: string, payload: unknown, status: number): ConnectorAuthFailedError {
  const parsed = OAuthErrorSchema.safeParse(payload);
  if (parsed.success) {
    const oauth: OAuthError = parsed.data;
    const desc = oauth.error_description ? `: ${oauth.error_description}` : '';
    return new ConnectorAuthFailedError(
      `oauth error '${oauth.error}'${desc}`,
      platformId,
      oauth.error,
      { status },
    );
  }
  return new ConnectorAuthFailedError(`oauth token endpoint returned ${status}`, platformId, 'http_error', { status });
}

/** Convert a token-endpoint payload into a TokenBundle (now = clock ms). */
export function toTokenBundle(payload: unknown, now: number, requestedScopes: readonly string[]): TokenBundle {
  const parsed = TokenResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ConnectorAuthFailedError('token endpoint returned a malformed payload', '', 'malformed_token_response', {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const tr: TokenResponse = parsed.data;
  return {
    accessToken: tr.access_token,
    tokenType: tr.token_type,
    refreshToken: tr.refresh_token,
    expiresAt: tr.expires_in !== null && tr.expires_in > 0 ? now + tr.expires_in * 1000 : null,
    scopes: tr.scope !== null && tr.scope.length > 0 ? tr.scope.split(/[\s+]/).filter(Boolean) : [...requestedScopes],
    obtainedAt: now,
    accountId: tr.account_id ?? tr.sub ?? null,
  };
}

/**
 * OAuth2 + PKCE flow state machine (personal mode user consent).
 * Usage: `start()` → user visits url → platform redirects with `code` +
 * `state` → `complete(code, state)` exchanges the code for tokens.
 */
export class OAuth2PkceFlow {
  private flow: AuthFlowState | null = null;

  constructor(
    private readonly config: OAuth2ProviderConfig,
    private readonly prompt: AuthorizationPrompt,
    private readonly now: () => number = Date.now,
    private readonly rand: () => number = Math.random,
  ) {
    if (this.config.clientId.length === 0) throw new ValidationError('oauth2 clientId must not be empty');
  }

  /** Start the flow: build the authorization URL with a fresh PKCE pair. */
  start(): { url: string; state: string; pkce: PkcePair } {
    const pkce = generatePkcePair(64, this.rand);
    const state = generateState(this.rand);
    const url = new URL(this.config.authorizationEndpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', this.config.redirectUri);
    url.searchParams.set('scope', this.config.scopes.join(' '));
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', pkce.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    for (const [k, v] of Object.entries(this.config.extraAuthParams ?? {})) {
      url.searchParams.set(k, v);
    }
    this.flow = {
      providerId: `oauth2:${this.config.platformId}`,
      kind: 'oauth2-pkce',
      startedAt: this.now(),
      expiresAt: null,
      authorizationUrl: url.toString(),
      pkce,
      state,
    };
    this.prompt({ url: url.toString(), state, expiresInMs: null });
    return { url: url.toString(), state, pkce };
  }

  /** True when a flow is in-flight and the state token matches. */
  isPending(): boolean {
    return this.flow !== null;
  }

  /** The in-flight flow (for persistence), or null. */
  current(): AuthFlowState | null {
    return this.flow;
  }

  /** Restore a previously persisted flow (resume after restart). */
  restore(flow: AuthFlowState): void {
    this.flow = flow;
  }

  /**
   * Complete the flow: verify state, exchange the code (with verifier) for
   * tokens via the injected HTTP client. Clears the in-flight flow.
   */
  async complete(code: string, state: string, http: OAuthHttpClient, signal?: AbortSignal): Promise<TokenBundle> {
    if (!this.flow) {
      throw new ConnectorAuthFailedError('no oauth2 flow in flight', this.config.platformId, 'no_flow');
    }
    if (state !== this.flow.state) {
      throw new ConnectorAuthFailedError('oauth2 state mismatch (possible CSRF)', this.config.platformId, 'state_mismatch');
    }
    const pkce = this.flow.pkce;
    if (!pkce) {
      throw new ConnectorAuthFailedError('in-flight flow has no PKCE pair', this.config.platformId, 'pkce_missing');
    }
    const body: Record<string, string> = {
      grant_type: 'authorization_code',
      code,
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      code_verifier: pkce.codeVerifier,
    };
    const { status, json } = await http.postForm(this.config.tokenEndpoint, body, signal);
    if (status !== 200) {
      this.flow = null;
      throw toAuthError(this.config.platformId, json, status);
    }
    const bundle = toTokenBundle(json, this.now(), this.config.scopes);
    this.flow = null;
    return bundle;
  }

  /**
   * Refresh using a refresh token (RFC 6749 §6). Throws AuthExpiredError
   * when the refresh token itself was revoked (caller must re-consent).
   */
  async refresh(refreshToken: string, http: OAuthHttpClient, signal?: AbortSignal): Promise<TokenBundle> {
    const { status, json } = await http.postForm(this.config.tokenEndpoint, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.config.clientId,
    }, signal);
    if (status === 400 || status === 401) {
      const err = toAuthError(this.config.platformId, json, status);
      if (err.oauthError === 'invalid_grant' || err.oauthError === 'invalid_refresh_token') {
        throw new ConnectorAuthExpiredError(
          `refresh token expired or revoked (${err.message})`,
          this.config.platformId,
          { oauthError: err.oauthError },
        );
      }
      throw err;
    }
    if (status !== 200) throw toAuthError(this.config.platformId, json, status);
    return toTokenBundle(json, this.now(), this.config.scopes);
  }
}

/** Opaque random handle for correlating one PKCE flow instance. */
export function flowHandle(platformId: string, salt = 0): string {
  return `oauth2:${platformId}:${salt || randomHex(4)}`;
}
