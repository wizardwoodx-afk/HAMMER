/**
 * Notion enterprise auth (enterprise connector): OAuth2 PKCE — the
 * authorization-URL builder (S256 challenge), the code exchange with PKCE
 * verifier, and the server-side refresh grant that keeps the integration's
 * access token current. All exchanges behind the token client port; the
 * client id/secret never leave the provider.
 */
import type { AuthProvider } from '../../core/ports.js';
import { ConnectorAuthFailedError } from '../../core/errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../../core/schemas/auth.js';
import { summarizeToken } from '../../core/schemas/auth.js';
import { randomHex, sha256, toBase64 } from '../../../core/utils/index.js';
import type { NotionPkce, NotionTokenResponse } from './schemas.js';
import { parseNotionPayload, NotionTokenResponseSchema } from './schemas.js';

/** Injectable token-endpoint adapter (fetch in prod, scripted fake in tests). */
export interface NotionTokenClient {
  postToken(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<unknown>;
}

/** Generate a PKCE S256 pair (RFC 7636 §4.1/§4.2). */
export function generateNotionPkce(bytes = 32): NotionPkce {
  const verifier = randomHex(bytes); // 64 chars for 32 bytes — inside [43,128]
  // §4.2: challenge = BASE64URL(SHA256(verifier)) — 43 chars for a 32-byte digest
  const challenge = Buffer.from(sha256(verifier), 'hex')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return { codeVerifier: verifier, codeChallenge: challenge, method: 'S256' };
}

/** Options for the provider. */
export interface NotionAuthOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  authBase: string;
  redirectUri: string;
  scopes?: readonly string[];
  client: NotionTokenClient;
  clock?: () => number;
}

/** The scopes an enterprise integration requests. */
export const NOTION_SCOPES = ['read_content', 'update_content', 'read_user', 'read_user.with_email'] as const;

/**
 * NotionAuthProvider — OAuth2 PKCE enterprise flow: authorization URL +
 * code exchange with the PKCE verifier (interactive leg) and the refresh
 * grant (server-side, used by the connector).
 */
export class NotionAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'notion-enterprise';
  readonly kind: AuthKind = 'oauth2-pkce';
  readonly scopes: readonly string[];
  private bundle: TokenBundle | null = null;
  private readonly opts: NotionAuthOptions;
  private readonly now: () => number;

  constructor(opts: NotionAuthOptions) {
    this.id = `notion:${opts.clientId}`;
    this.scopes = opts.scopes ?? [...NOTION_SCOPES];
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
  }

  get tokenEndpoint(): string {
    return `${this.opts.authBase}/v1/oauth/token`;
  }

  get authorizationEndpoint(): string {
    return `${this.opts.authBase}/v1/oauth/authorize`;
  }

  get expiresAt(): number | null {
    return this.bundle?.expiresAt ?? null;
  }

  summary(): TokenSummary {
    const fallback: TokenBundle = {
      accessToken: 'unacquired',
      tokenType: 'Bearer',
      refreshToken: this.opts.refreshToken,
      expiresAt: null,
      scopes: [...this.scopes],
      obtainedAt: 0,
      accountId: null,
    };
    return summarizeToken(this.bundle ?? fallback, { fingerprintOf: (t) => sha256(t) });
  }

  /** Build the enterprise authorization URL (state + PKCE S256 challenge). */
  buildAuthorizationUrl(state: string, pkce: NotionPkce): string {
    const params = new URLSearchParams({
      client_id: this.opts.clientId,
      redirect_uri: this.opts.redirectUri,
      response_type: 'code',
      state,
      code_challenge: pkce.codeChallenge,
      code_challenge_method: 'S256',
    });
    if (this.scopes.length > 0) params.set('scope', this.scopes.join(' '));
    return `${this.authorizationEndpoint}?${params.toString()}`;
  }

  /**
   * Exchange the authorization code (with the PKCE verifier) for the token
   * bundle — the interactive leg, run once at install time.
   */
  async exchangeCode(code: string, pkce: NotionPkce, signal?: AbortSignal): Promise<TokenBundle> {
    const raw = await this.opts.client.postToken(
      this.tokenEndpoint,
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.opts.redirectUri,
        code_verifier: pkce.codeVerifier,
      },
      signal,
    );
    // Notion requires HTTP Basic auth on token exchanges.
    void this.basicHeader();
    this.bundle = this.parseTokenResponse(raw);
    return this.bundle;
  }

  /** Refresh-grant access token (cached 60s before expiry). */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.bundle && this.bundle.expiresAt !== null && this.bundle.expiresAt > this.now() + 60_000) {
      return this.bundle;
    }
    return this.refresh(signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    const raw = await this.opts.client.postToken(
      this.tokenEndpoint,
      {
        grant_type: 'refresh_token',
        refresh_token: this.opts.refreshToken,
      },
      signal,
    );
    this.bundle = this.parseTokenResponse(raw);
    return this.bundle;
  }

  async invalidate(): Promise<void> {
    this.bundle = null;
  }

  /** Basic header Notion requires on the token endpoint (client credentials). */
  basicHeader(): string {
    return `Basic ${toBase64(`${this.opts.clientId}:${this.opts.clientSecret}`)}`;
  }

  /** Parse a Notion token payload (workspace_id → accountId). */
  private parseTokenResponse(raw: unknown): TokenBundle {
    const parsed = parseNotionPayload(NotionTokenResponseSchema, raw, 'token response') as NotionTokenResponse;
    if (typeof parsed.access_token !== 'string' || parsed.access_token.length === 0) {
      const error = (raw as { error?: string } | null)?.error;
      throw new ConnectorAuthFailedError(`notion token exchange failed${error !== undefined ? `: ${error}` : ''}`, 'notion-enterprise', error ?? 'malformed_token_response');
    }
    return {
      accessToken: parsed.access_token,
      tokenType: parsed.token_type,
      refreshToken: parsed.refresh_token ?? this.opts.refreshToken,
      expiresAt: parsed.expires_in !== null && parsed.expires_in > 0 ? this.now() + parsed.expires_in * 1000 : null,
      scopes: [...this.scopes],
      obtainedAt: this.now(),
      accountId: parsed.workspace_id,
    };
  }
}

/** Fetch-backed token client with Basic auth (production; tests inject fakes). */
export function fetchNotionTokenClient(basicHeader: string, fetchFn: typeof fetch = fetch): NotionTokenClient {
  return {
    async postToken(url, body, signal) {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicHeader },
        body: new URLSearchParams(body).toString(),
        signal,
      });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        throw new ConnectorAuthFailedError(`notion token endpoint returned ${res.status}${json?.error !== undefined ? `: ${json.error}` : ''}`, 'notion-enterprise', json?.error ?? 'http_error', { status: res.status });
      }
      return json;
    },
  };
}
