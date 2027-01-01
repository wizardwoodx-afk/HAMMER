/**
 * Salesforce auth (enterprise): OAuth2 JWT-bearer (signed assertion over the
 * connected-app consumer key + instance URL + integration user sub) with the
 * refresh-token flow as a secondary credential. Token exchange stays behind
 * the EnterpriseTokenClient port; assertions use the core buildAssertion with
 * the pluggable JwtSigner (RS256 in production, HS256 in offline tests).
 */
import {
  buildAssertion,
  parseEnterpriseToken,
  type AssertionClaims,
  type EnterpriseTokenClient,
  type JwtSigner,
} from '../../core/auth/enterprise.js';
import type { AuthProvider } from '../../core/ports.js';
import { ConnectorAuthFailedError } from '../../core/errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../../core/schemas/auth.js';
import { summarizeToken } from '../../core/schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';

/** Options for the Salesforce auth provider. */
export interface SalesforceAuthOptions {
  instanceBase: string;
  consumerKey: string;
  apiUser: string;
  signer?: JwtSigner;
  refreshToken?: string | null;
  clientSecret?: string | null;
  client: EnterpriseTokenClient;
  clock?: () => number;
}

/**
 * SalesforceAuthProvider — JWT-bearer grant primary, refresh-token grant
 * secondary. kind 'service-account' (signed client assertion drives the
 * token exchange; the sub pins the integration user).
 */
export class SalesforceAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'salesforce';
  readonly kind: AuthKind = 'service-account';
  readonly scopes: readonly string[] = ['api', 'refresh_token', 'offline_access'];
  private bundle: TokenBundle | null = null;
  private readonly opts: SalesforceAuthOptions;
  private readonly now: () => number;

  constructor(opts: SalesforceAuthOptions) {
    this.id = `salesforce-jwt:${opts.consumerKey}`;
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
  }

  get tokenEndpoint(): string {
    return `${this.opts.instanceBase}/services/oauth2/token`;
  }

  get expiresAt(): number | null {
    return this.bundle?.expiresAt ?? null;
  }

  summary(): TokenSummary {
    const fallback: TokenBundle = {
      accessToken: 'unacquired',
      tokenType: 'Bearer',
      refreshToken: this.opts.refreshToken ?? null,
      expiresAt: null,
      scopes: [...this.scopes],
      obtainedAt: 0,
      accountId: this.opts.apiUser,
    };
    return summarizeToken(this.bundle ?? fallback, { fingerprintOf: (t) => sha256(t) });
  }

  /** Acquire: JWT-bearer first; refresh-token fallback. */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.bundle && this.bundle.expiresAt !== null && this.bundle.expiresAt > this.now() + 60_000) {
      return this.bundle;
    }
    return this.refresh(signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.opts.signer !== undefined) {
      const iat = Math.floor(this.now() / 1000);
      const claims: AssertionClaims = {
        iss: this.opts.consumerKey,
        aud: this.opts.instanceBase,
        scope: this.scopes.join(' '),
        sub: this.opts.apiUser,
        iat,
        exp: iat + 300, // Salesforce caps JWT assertion lifetime at 5 min
      };
      const assertion = buildAssertion(claims, this.opts.signer);
      const raw = await this.opts.client.postToken(
        this.tokenEndpoint,
        { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion },
        signal,
      );
      this.bundle = this.parseToken(raw);
      return this.bundle;
    }
    if (this.opts.refreshToken !== null && this.opts.refreshToken !== undefined) {
      const body: Record<string, string> = {
        grant_type: 'refresh_token',
        refresh_token: this.opts.refreshToken,
        client_id: this.opts.consumerKey,
      };
      if (this.opts.clientSecret !== null && this.opts.clientSecret !== undefined) {
        body['client_secret'] = this.opts.clientSecret;
      }
      const raw = await this.opts.client.postToken(this.tokenEndpoint, body, signal);
      this.bundle = this.parseToken(raw);
      return this.bundle;
    }
    throw new ConnectorAuthFailedError(
      'salesforce auth requires either a JWT signer or a refresh token',
      'salesforce',
      'missing_credential',
    );
  }

  async invalidate(): Promise<void> {
    this.bundle = null;
  }

  /** Build the JWT assertion WITHOUT exchanging (tests assert claims). */
  buildAssertion(iatSeconds?: number): string {
    if (this.opts.signer === undefined) {
      throw new ConnectorAuthFailedError('salesforce auth has no signer configured', 'salesforce', 'missing_credential');
    }
    const iat = iatSeconds ?? Math.floor(this.now() / 1000);
    const claims: AssertionClaims = {
      iss: this.opts.consumerKey,
      aud: this.opts.instanceBase,
      scope: this.scopes.join(' '),
      sub: this.opts.apiUser,
      iat,
      exp: iat + 300,
    };
    return buildAssertion(claims, this.opts.signer);
  }

  /** Parse a Salesforce token payload (instance_url + signature fields). */
  private parseToken(raw: unknown): TokenBundle {
    if (raw === null || typeof raw !== 'object') {
      throw new ConnectorAuthFailedError('salesforce token endpoint returned a non-object payload', 'salesforce', 'malformed_token_response');
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj['access_token'] !== 'string' || (obj['access_token'] as string).length === 0) {
      throw new ConnectorAuthFailedError('salesforce token response missing access_token', 'salesforce', 'malformed_token_response');
    }
    const bundle = parseEnterpriseToken(raw, this.now(), [...this.scopes], 'salesforce');
    // Salesforce tokens carry no expires_in on the JWT flow — session TTL is
    // org-configured; assume 60 min unless the payload says otherwise.
    if (bundle.expiresAt === null) {
      bundle.expiresAt = this.now() + 3_600_000;
    }
    if (typeof obj['instance_url'] === 'string') {
      bundle.accountId = this.opts.apiUser;
      (bundle as { instanceUrl?: string }).instanceUrl = obj['instance_url'];
    }
    return bundle;
  }

  /** The instance URL the token response named (null before first acquire). */
  get instanceUrl(): string | null {
    return (this.bundle as { instanceUrl?: string } | null)?.instanceUrl ?? null;
  }
}

/** Fetch-backed token client (production; tests inject the fake). */
export function fetchSalesforceTokenClient(fetchFn: typeof fetch = fetch): EnterpriseTokenClient {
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
          `salesforce token endpoint returned ${res.status}${json?.error ? `: ${json.error}` : ''}`,
          'salesforce',
          json?.error,
        );
      }
      return json;
    },
  };
}
