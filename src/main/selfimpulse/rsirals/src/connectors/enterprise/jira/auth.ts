/**
 * Jira Cloud auth (enterprise connector): OAuth 2.0 (3LO) refresh-token
 * grant primary (Atlassian identity token endpoint, form-encoded) with API
 * token Basic auth as the machine-user fallback — both behind the token
 * client port. Basic credentials are base64(email:token); 3LO access tokens
 * expire in ~1h and refresh 60s early. Token material never leaves
 * TokenBundle / never gets logged.
 */
import type { AuthProvider } from '../../core/ports.js';
import { ConnectorAuthFailedError } from '../../core/errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../../core/schemas/auth.js';
import { summarizeToken } from '../../core/schemas/auth.js';
import { sha256, toBase64 } from '../../../core/utils/index.js';

/** Injectable token-endpoint adapter (fetch in prod, scripted fake in tests). */
export interface JiraTokenClient {
  postToken(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<unknown>;
}

/** Options for the provider. */
export interface JiraAuthOptions {
  siteBase: string;
  userEmail: string;
  apiToken: string;
  oauthClientId: string | null;
  oauthClientSecret: string | null;
  refreshToken: string | null;
  client: JiraTokenClient;
  clock?: () => number;
}

/** The 3LO scopes the connector needs. */
export const JIRA_OAUTH_SCOPES = ['read:jira-work', 'write:jira-work', 'read:jira-user', 'offline_access'] as const;

/**
 * JiraAuthProvider — AuthProvider over 3LO (primary) or API token Basic
 * (fallback). kind 'oauth2-pkce' (3LO uses authorization-code + PKCE on the
 * interactive leg; refresh grant here needs only the client credentials).
 */
export class JiraAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'jira';
  readonly kind: AuthKind = 'oauth2-pkce';
  readonly scopes: readonly string[] = [...JIRA_OAUTH_SCOPES];
  private bundle: TokenBundle | null = null;
  private readonly opts: JiraAuthOptions;
  private readonly now: () => number;

  constructor(opts: JiraAuthOptions) {
    this.id = `jira:${opts.oauthClientId ?? opts.userEmail}`;
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
  }

  /** The Atlassian identity token endpoint (3LO). */
  get tokenEndpoint(): string {
    return 'https://auth.atlassian.com/oauth/token';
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
      accountId: this.opts.userEmail,
    };
    return summarizeToken(this.bundle ?? fallback, { fingerprintOf: (t) => sha256(t) });
  }

  /** True when the provider runs the API-token Basic flow. */
  get usesBasicAuth(): boolean {
    return this.opts.oauthClientId === null || this.opts.refreshToken === null;
  }

  /** Basic auth header value (email:token base64) — the fallback credential. */
  basicAuthHeader(): string {
    if (this.usesBasicAuth && (this.opts.userEmail.length === 0 || this.opts.apiToken.length === 0)) {
      throw new ConnectorAuthFailedError('jira basic auth requires userEmail + apiToken', 'jira', 'missing_credential');
    }
    return `Basic ${toBase64(`${this.opts.userEmail}:${this.opts.apiToken}`)}`;
  }

  /** Usable credential: 3LO token when configured (cached, early refresh). */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.usesBasicAuth) {
      // Basic token is static: a synthetic non-expiring bundle keeps the
      // client's auth-injection path uniform.
      this.bundle = {
        accessToken: toBase64(`${this.opts.userEmail}:${this.opts.apiToken}`),
        tokenType: 'Basic',
        refreshToken: null,
        expiresAt: null,
        scopes: [],
        obtainedAt: this.now(),
        accountId: this.opts.userEmail,
      };
      return this.bundle;
    }
    if (this.bundle && this.bundle.expiresAt !== null && this.bundle.expiresAt > this.now() + 60_000) {
      return this.bundle;
    }
    return this.refresh(signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.usesBasicAuth) {
      return this.acquire(signal);
    }
    if (this.opts.oauthClientSecret === null || this.opts.refreshToken === null) {
      throw new ConnectorAuthFailedError('jira 3LO refresh needs clientSecret + refreshToken', 'jira', 'missing_credential');
    }
    const raw = await this.opts.client.postToken(
      this.tokenEndpoint,
      {
        grant_type: 'refresh_token',
        client_id: this.opts.oauthClientId!,
        client_secret: this.opts.oauthClientSecret,
        refresh_token: this.opts.refreshToken,
      },
      signal,
    );
    this.bundle = this.parseToken(raw);
    return this.bundle;
  }

  async invalidate(): Promise<void> {
    this.bundle = null;
  }

  /** Parse the 3LO token payload. */
  private parseToken(raw: unknown): TokenBundle {
    if (raw === null || typeof raw !== 'object') {
      throw new ConnectorAuthFailedError('jira token endpoint returned a non-object payload', 'jira', 'malformed_token_response');
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj['access_token'] !== 'string' || (obj['access_token'] as string).length === 0) {
      const error = typeof obj['error'] === 'string' ? (obj['error'] as string) : undefined;
      throw new ConnectorAuthFailedError(`jira 3LO refresh failed${error !== undefined ? `: ${error}` : ''}`, 'jira', error ?? 'malformed_token_response');
    }
    const expiresIn = typeof obj['expires_in'] === 'number' ? (obj['expires_in'] as number) : 3_600;
    return {
      accessToken: obj['access_token'] as string,
      tokenType: typeof obj['token_type'] === 'string' ? (obj['token_type'] as string) : 'Bearer',
      refreshToken: typeof obj['refresh_token'] === 'string' ? (obj['refresh_token'] as string) : this.opts.refreshToken,
      expiresAt: expiresIn > 0 ? this.now() + expiresIn * 1000 : null,
      scopes: [...this.scopes],
      obtainedAt: this.now(),
      accountId: typeof obj['account_id'] === 'string' ? (obj['account_id'] as string) : null,
    };
  }
}

/** Fetch-backed token client (production; tests inject the fake). */
export function fetchJiraTokenClient(fetchFn: typeof fetch = fetch): JiraTokenClient {
  return {
    async postToken(url, body, signal) {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body).toString(),
        signal,
      });
      const json = (await res.json().catch(() => null)) as { error?: string; error_description?: string } | null;
      if (!res.ok) {
        throw new ConnectorAuthFailedError(
          `jira token endpoint returned ${res.status}${json?.error !== undefined ? `: ${json.error}` : ''}`,
          'jira',
          json?.error ?? 'http_error',
          { status: res.status, description: json?.error_description },
        );
      }
      return json;
    },
  };
}
