/**
 * Enterprise auth extensions (connectors conventions): on-behalf-of (OBO)
 * token exchange, domain-wide delegation, and service-account JWT assertions
 * with a pluggable signer (RS256-ready — the signer port accepts any
 * implementation; tests use HMAC while production injects RSA).
 */
import { ConnectorAuthFailedError } from '../errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../schemas/auth.js';
import { summarizeToken } from '../schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';
import type { AuthProvider, OnBehalfOfUser } from '../ports.js';

/* ------------------------------------------------------------------ */
/* Service-account JWT signing                                        */
/* ------------------------------------------------------------------ */

/** JWT header + claim set used by enterprise assertions. */
export interface JwtHeader {
  alg: 'RS256' | 'HS256';
  typ: 'JWT';
  /** Service-account key id when the platform requires one. */
  kid?: string;
}

/** Service-account assertion claims (Google-style). */
export interface AssertionClaims {
  /** Token issuer = service-account email. */
  iss: string;
  /** Token audience = platform token endpoint or API base. */
  aud: string;
  /** Scope string requested. */
  scope: string;
  /** Identity being impersonated (DWD) — the admin-set user email. */
  sub?: string;
  iat: number;
  exp: number;
}

/** Pluggable JWT signer (RS256 in production; HMAC for offline tests). */
export interface JwtSigner {
  readonly algorithm: 'RS256' | 'HS256';
  /** Sign the raw `header.payload` string; returns the signature (base64url). */
  sign(data: string): string;
}

/** base64url of a UTF-8 string. */
function b64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decode + validate a JWT (verifies shape, not the signature). */
export function decodeJwtShape(jwt: string): { header: JwtHeader; claims: AssertionClaims } {
  const parts = jwt.split('.');
  if (parts.length !== 3) {
    throw new ConnectorAuthFailedError('JWT must have three segments', 'enterprise', 'malformed_jwt');
  }
  try {
    const header = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8')) as JwtHeader;
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as AssertionClaims;
    return { header, claims };
  } catch (e) {
    throw new ConnectorAuthFailedError(
      `JWT decode failed: ${e instanceof Error ? e.message : String(e)}`,
      'enterprise',
      'malformed_jwt',
    );
  }
}

/** Build + sign a service-account assertion (RS256-ready via the signer port). */
export function buildAssertion(claims: AssertionClaims, signer: JwtSigner, kid?: string): string {
  const header: JwtHeader = { alg: signer.algorithm, typ: 'JWT', ...(kid !== undefined ? { kid } : {}) };
  if (claims.exp <= claims.iat) {
    throw new ConnectorAuthFailedError('assertion exp must be after iat', 'enterprise', 'invalid_claims');
  }
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  return `${data}.${signer.sign(data)}`;
}

/* ------------------------------------------------------------------ */
/* OBO exchange + domain-wide delegation ports                        */
/* ------------------------------------------------------------------ */

/** On-behalf-of exchange port (e.g. Microsoft OBO v2.0). */
export interface OboExchangePort {
  /** Exchange an app token + user assertion for a user-scoped token. */
  exchange(input: {
    appToken: string;
    userAssertion: string;
    scopes: readonly string[];
    signal?: AbortSignal;
  }): Promise<TokenBundle>;
}

/** Domain-wide-delegation port (service-account impersonation). */
export interface DomainWideDelegationPort {
  /** Mint a token acting as `userEmail` via the service account. */
  delegate(input: {
    serviceAccountAssertion: string;
    userEmail: string;
    scopes: readonly string[];
    signal?: AbortSignal;
  }): Promise<TokenBundle>;
}

/** Token endpoint caller for both ports (injected HTTP adapter). */
export interface EnterpriseTokenClient {
  postToken(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<unknown>;
}

/** Enterprise provider options. */
export interface EnterpriseAuthProviderOptions {
  providerId: string;
  platformId: string;
  /** Kind: OBO exchange vs domain-wide delegation vs service account. */
  kind: 'obo' | 'domain-delegation' | 'service-account';
  /** Token endpoint for exchanges/assertions. */
  tokenEndpoint: string;
  scopes: readonly string[];
  /** The app/service-account credential (token or key reference). */
  credential: { appToken?: string; serviceAccountEmail?: string; signer?: JwtSigner; kid?: string };
  client: EnterpriseTokenClient;
  obo?: OboExchangePort;
  dwd?: DomainWideDelegationPort;
  clock?: () => number;
}

/**
 * EnterpriseAuthProvider — AuthProvider over app-level credentials with
 * on-behalf-of exchange and domain-wide delegation. App tokens are minted
 * from service-account assertions when a signer is configured.
 */
export class EnterpriseAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId: string;
  readonly kind: AuthKind;
  readonly scopes: readonly string[];
  private appBundle: TokenBundle | null = null;
  private readonly userCache = new Map<string, TokenBundle>();
  private readonly opts: EnterpriseAuthProviderOptions;
  private readonly now: () => number;

  constructor(opts: EnterpriseAuthProviderOptions) {
    this.id = opts.providerId;
    this.platformId = opts.platformId;
    this.kind = opts.kind;
    this.scopes = opts.scopes;
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
  }

  get expiresAt(): number | null {
    return this.appBundle?.expiresAt ?? null;
  }

  summary(): TokenSummary {
    const bundle = this.appBundle ?? this.fallbackSummaryBundle();
    return summarizeToken(bundle, { fingerprintOf: (t) => sha256(t) });
  }

  private fallbackSummaryBundle(): TokenBundle {
    // placeholder redaction-safe bundle for the pre-acquire summary
    return {
      accessToken: 'unacquired',
      tokenType: 'Bearer',
      refreshToken: null,
      expiresAt: null,
      scopes: [...this.scopes],
      obtainedAt: 0,
      accountId: this.opts.credential.serviceAccountEmail ?? null,
    };
  }

  /** Mint/refresh the app-level token (service-account assertion grant). */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.appBundle && this.appBundle.expiresAt !== null && this.appBundle.expiresAt > this.now() + 30_000) {
      return this.appBundle;
    }
    return this.refresh(signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    const { appToken, serviceAccountEmail, signer, kid } = this.opts.credential;
    if (appToken) {
      this.appBundle = {
        accessToken: appToken,
        tokenType: 'Bearer',
        refreshToken: null,
        expiresAt: null,
        scopes: [...this.scopes],
        obtainedAt: this.now(),
        accountId: serviceAccountEmail ?? null,
      };
      return this.appBundle;
    }
    if (signer && serviceAccountEmail) {
      const iat = Math.floor(this.now() / 1000);
      const assertion = buildAssertion(
        {
          iss: serviceAccountEmail,
          aud: this.opts.tokenEndpoint,
          scope: this.scopes.join(' '),
          iat,
          exp: iat + 3600,
        },
        signer,
        kid,
      );
      const raw = await this.opts.client.postToken(
        this.opts.tokenEndpoint,
        {
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        },
        signal,
      );
      this.appBundle = parseEnterpriseToken(raw, this.now(), this.scopes, this.platformId);
      return this.appBundle;
    }
    throw new ConnectorAuthFailedError(
      'enterprise provider has neither appToken nor (serviceAccountEmail + signer)',
      this.platformId,
      'missing_credential',
    );
  }

  async invalidate(): Promise<void> {
    this.appBundle = null;
    this.userCache.clear();
  }

  /** OBO: exchange the app token for a user-scoped token. */
  async onBehalfOf(user: OnBehalfOfUser, signal?: AbortSignal): Promise<TokenBundle> {
    if (this.kind !== 'obo') {
      throw new ConnectorAuthFailedError(`provider kind '${this.kind}' cannot act on behalf of users`, this.platformId, 'obo_unsupported');
    }
    if (!this.opts.obo) {
      throw new ConnectorAuthFailedError('no OBO exchange port configured', this.platformId, 'obo_missing');
    }
    const cached = this.userCache.get(user.platformUserId);
    if (cached && cached.expiresAt !== null && cached.expiresAt > this.now() + 30_000) {
      return cached;
    }
    const app = await this.acquire(signal);
    const scopes = user.scopes ?? this.scopes;
    const bundle = await this.opts.obo.exchange({
      appToken: app.accessToken,
      userAssertion: user.platformUserId,
      scopes,
      signal,
    });
    this.userCache.set(user.platformUserId, bundle);
    return bundle;
  }

  /** Domain-wide delegation: impersonate a workspace user. */
  async delegate(userEmail: string, scopes?: readonly string[], signal?: AbortSignal): Promise<TokenBundle> {
    if (this.kind !== 'domain-delegation') {
      throw new ConnectorAuthFailedError(`provider kind '${this.kind}' cannot delegate`, this.platformId, 'dwd_unsupported');
    }
    if (!this.opts.dwd) {
      throw new ConnectorAuthFailedError('no domain-wide delegation port configured', this.platformId, 'dwd_missing');
    }
    const { serviceAccountEmail, signer, kid } = this.opts.credential;
    if (!signer || !serviceAccountEmail) {
      throw new ConnectorAuthFailedError('domain-wide delegation needs a service account + signer', this.platformId, 'missing_credential');
    }
    const iat = Math.floor(this.now() / 1000);
    const baseAssertion = buildAssertion(
      { iss: serviceAccountEmail, aud: this.opts.tokenEndpoint, scope: (scopes ?? this.scopes).join(' '), sub: userEmail, iat, exp: iat + 3600 },
      signer,
      kid,
    );
    const bundle = await this.opts.dwd.delegate({
      serviceAccountAssertion: baseAssertion,
      userEmail,
      scopes: scopes ?? this.scopes,
      signal,
    });
    this.userCache.set(userEmail, bundle);
    return bundle;
  }
}

/** Parse a token-endpoint payload for enterprise grants (shared helper). */
export function parseEnterpriseToken(raw: unknown, now: number, scopes: readonly string[], platformId: string): TokenBundle {
  if (raw === null || typeof raw !== 'object') {
    throw new ConnectorAuthFailedError('token endpoint returned a non-object payload', platformId, 'malformed_token_response');
  }
  const obj = raw as Record<string, unknown>;
  const accessToken = obj['access_token'];
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new ConnectorAuthFailedError('token response missing access_token', platformId, 'malformed_token_response');
  }
  const expiresIn = typeof obj['expires_in'] === 'number' ? (obj['expires_in'] as number) : null;
  return {
    accessToken,
    tokenType: typeof obj['token_type'] === 'string' ? (obj['token_type'] as string) : 'Bearer',
    refreshToken: typeof obj['refresh_token'] === 'string' ? (obj['refresh_token'] as string) : null,
    expiresAt: expiresIn !== null && expiresIn > 0 ? now + expiresIn * 1000 : null,
    scopes: typeof obj['scope'] === 'string' && obj['scope'].length > 0 ? (obj['scope'] as string).split(/[\s+]/).filter(Boolean) : [...scopes],
    obtainedAt: now,
    accountId: typeof obj['account_id'] === 'string' ? (obj['account_id'] as string) : typeof obj['sub'] === 'string' ? (obj['sub'] as string) : null,
  };
}
