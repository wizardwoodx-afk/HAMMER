/**
 * HubSpot auth (enterprise connector): the OAuth2 app flow's refresh grant —
 * a long-lived refresh token (from the app-install callback) is exchanged for
 * short-lived portal access tokens at /oauth/v1/token (form-encoded), with
 * early-expiry caching and the typed token-error mapping. Token material
 * stays inside TokenBundle; the port keeps the endpoint injectable.
 */
import type { AuthProvider } from '../../core/ports.js';
import { ConnectorAuthFailedError } from '../../core/errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../../core/schemas/auth.js';
import { summarizeToken } from '../../core/schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';

/** Injectable token-endpoint adapter (fetch in prod, scripted fake in tests). */
export interface HubSpotTokenClient {
  postToken(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<unknown>;
}

/** Options for the provider. */
export interface HubSpotAuthOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  tokenUrl: string;
  scopes?: readonly string[];
  client: HubSpotTokenClient;
  clock?: () => number;
}

/**
 * HubSpotAuthProvider — refresh-grant AuthProvider over a private-app
 * install. kind 'oauth2-pkce' (HubSpot apps use OAuth2 + optional PKCE on
 * the interactive leg; the server-side refresh grant needs no PKCE).
 */
export class HubSpotAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'hubspot';
  readonly kind: AuthKind = 'oauth2-pkce';
  readonly scopes: readonly string[];
  private bundle: TokenBundle | null = null;
  private readonly opts: HubSpotAuthOptions;
  private readonly now: () => number;

  constructor(opts: HubSpotAuthOptions) {
    this.id = `hubspot:${opts.clientId}`;
    this.scopes = opts.scopes ?? ['crm.objects.contacts.read', 'crm.objects.deals.read', 'crm.objects.deals.write', 'crm.objects.companies.read', 'crm.objects.tickets.read'];
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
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

  /** Portal access token (refreshed 60s before expiry). */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.bundle && this.bundle.expiresAt !== null && this.bundle.expiresAt > this.now() + 60_000) {
      return this.bundle;
    }
    return this.refresh(signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    const raw = await this.opts.client.postToken(
      this.opts.tokenUrl,
      {
        grant_type: 'refresh_token',
        client_id: this.opts.clientId,
        client_secret: this.opts.clientSecret,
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

  /** The portal id when the token payload carried one (hub-…). */
  get portalId(): string | null {
    return this.bundle?.accountId ?? null;
  }

  /** Parse the OAuth2 token payload (RFC 6749 §5.1). */
  private parseToken(raw: unknown): TokenBundle {
    if (raw === null || typeof raw !== 'object') {
      throw new ConnectorAuthFailedError('hubspot token endpoint returned a non-object payload', 'hubspot', 'malformed_token_response');
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj['access_token'] !== 'string' || (obj['access_token'] as string).length === 0) {
      const error = typeof obj['error'] === 'string' ? (obj['error'] as string) : undefined;
      throw new ConnectorAuthFailedError(
        `hubspot token refresh failed${error !== undefined ? `: ${error}` : ' (missing access_token)'}`,
        'hubspot',
        error ?? 'malformed_token_response',
      );
    }
    const expiresIn = typeof obj['expires_in'] === 'number' ? (obj['expires_in'] as number) : 1_800;
    return {
      accessToken: obj['access_token'] as string,
      tokenType: typeof obj['token_type'] === 'string' ? (obj['token_type'] as string) : 'Bearer',
      refreshToken: typeof obj['refresh_token'] === 'string' ? (obj['refresh_token'] as string) : this.opts.refreshToken,
      expiresAt: expiresIn > 0 ? this.now() + expiresIn * 1000 : null,
      scopes: typeof obj['scope'] === 'string' && (obj['scope'] as string).length > 0 ? (obj['scope'] as string).split(/\s+/).filter(Boolean) : [...this.scopes],
      obtainedAt: this.now(),
      accountId: null,
    };
  }
}

/** Fetch-backed token client (production; tests inject the fake). */
export function fetchHubSpotTokenClient(fetchFn: typeof fetch = fetch): HubSpotTokenClient {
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
          `hubspot token endpoint returned ${res.status}${json?.error !== undefined ? `: ${json.error}` : ''}`,
          'hubspot',
          json?.error ?? 'http_error',
          { status: res.status, description: json?.error_description },
        );
      }
      return json;
    },
  };
}
