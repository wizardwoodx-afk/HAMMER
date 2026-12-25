/**
 * Microsoft Graph auth (enterprise msgraph): client-credentials (app-only)
 * AND the OAuth2 on-behalf-of (OBO) v2 flow, both behind the EnterpriseTokenClient
 * port. App tokens are minted once and cached; user tokens are exchanged per
 * delegated user (assertion = the inbound user's access token) and cached with
 * early refresh. Token material never leaves TokenBundle / never gets logged.
 */
import {
  buildAssertion,
  parseEnterpriseToken,
  type AssertionClaims,
  type JwtSigner,
} from '../../core/auth/enterprise.js';
import type { AuthProvider, OnBehalfOfUser } from '../../core/ports.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../../core/schemas/auth.js';
import { summarizeToken } from '../../core/schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';

/** Injectable token-endpoint adapter (fetch in prod, scripted fake in tests). */
export interface GraphTokenClient {
  postToken(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<unknown>;
}

/** Options for the Graph auth provider. */
export interface MsGraphAuthOptions {
  entraTenantId: string;
  clientId: string;
  clientSecret: string;
  authBase: string;
  /** App-only scope (default https://graph.microsoft.com/.default). */
  graphScope: string;
  /** Delegated scopes for OBO exchanges without explicit user scopes. */
  delegatedScopes: readonly string[];
  client: GraphTokenClient;
  /** Optional assertion signer for certificate-based client credentials. */
  signer?: JwtSigner;
  clock?: () => number;
}

/** The v2.0 OBO grant type (RFC 7523 assertion grant, MS-specific use). */
export const OBO_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

/**
 * MsGraphAuthProvider — AuthProvider over an Entra app registration.
 * `acquire()` runs the client-credentials grant (app-only); `onBehalfOf()`
 * runs the OBO exchange for user-delegated access. Kind is 'obo': the app
 * token is the bootstrap credential for every delegated exchange.
 */
export class MsGraphAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'msgraph';
  readonly kind: AuthKind = 'obo';
  readonly scopes: readonly string[];
  private appBundle: TokenBundle | null = null;
  private readonly userCache = new Map<string, TokenBundle>();
  private readonly opts: MsGraphAuthOptions;
  private readonly now: () => number;

  constructor(opts: MsGraphAuthOptions) {
    this.id = `msgraph:${opts.clientId}`;
    this.scopes = opts.delegatedScopes;
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
  }

  get tokenEndpoint(): string {
    return `${this.opts.authBase}/${this.opts.entraTenantId}/oauth2/v2.0/token`;
  }

  get expiresAt(): number | null {
    return this.appBundle?.expiresAt ?? null;
  }

  summary(): TokenSummary {
    const bundle =
      this.appBundle ?? {
        accessToken: 'unacquired',
        tokenType: 'Bearer',
        refreshToken: null,
        expiresAt: null,
        scopes: [...this.scopes],
        obtainedAt: 0,
        accountId: this.opts.clientId,
      };
    return summarizeToken(bundle, { fingerprintOf: (t) => sha256(t) });
  }

  /** App-only token (client credentials). Refreshes when near expiry. */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.appBundle && this.appBundle.expiresAt !== null && this.appBundle.expiresAt > this.now() + 60_000) {
      return this.appBundle;
    }
    return this.refresh(signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    const body: Record<string, string> = {
      grant_type: 'client_credentials',
      client_id: this.opts.clientId,
      scope: this.opts.graphScope,
    };
    if (this.opts.signer) {
      // Certificate credential: JWT client assertion instead of a secret.
      const iat = Math.floor(this.now() / 1000);
      const claims: AssertionClaims = {
        iss: this.opts.clientId,
        aud: this.tokenEndpoint,
        scope: this.opts.graphScope,
        iat,
        exp: iat + 600,
      };
      body['client_assertion_type'] = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
      body['client_assertion'] = buildAssertion(claims, this.opts.signer);
    } else {
      body['client_secret'] = this.opts.clientSecret;
    }
    const raw = await this.opts.client.postToken(this.tokenEndpoint, body, signal);
    this.appBundle = parseEnterpriseToken(raw, this.now(), [this.opts.graphScope], 'msgraph');
    return this.appBundle;
  }

  async invalidate(): Promise<void> {
    this.appBundle = null;
    this.userCache.clear();
  }

  /**
   * OBO: exchange the app token + the inbound user's token (assertion) for a
   * user-scoped token. The user assertion arrives as platformUserId on the
   * OnBehalfOfUser contract.
   */
  async onBehalfOf(user: OnBehalfOfUser, signal?: AbortSignal): Promise<TokenBundle> {
    const cached = this.userCache.get(user.platformUserId);
    if (cached && cached.expiresAt !== null && cached.expiresAt > this.now() + 60_000) {
      return cached;
    }
    const scopes = user.scopes ?? this.opts.delegatedScopes;
    const body: Record<string, string> = {
      grant_type: OBO_GRANT_TYPE,
      client_id: this.opts.clientId,
      client_secret: this.opts.clientSecret,
      assertion: user.platformUserId,
      scope: scopes.join(' '),
      requested_token_use: 'on_behalf_of',
    };
    const raw = await this.opts.client.postToken(this.tokenEndpoint, body, signal);
    const bundle = parseEnterpriseToken(raw, this.now(), [...scopes], 'msgraph');
    if (bundle.accountId === null) {
      bundle.accountId = user.platformUserId.length > 0 ? 'assertion-user' : null;
    }
    this.userCache.set(user.platformUserId, bundle);
    return bundle;
  }

  /** Drop one user's delegated token (logout / revoked user). */
  dropUserCache(platformUserId: string): boolean {
    return this.userCache.delete(platformUserId);
  }

  /** Count of cached delegated users (telemetry — no ids). */
  get delegatedUserCount(): number {
    return this.userCache.size;
  }
}
