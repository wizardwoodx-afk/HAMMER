/**
 * Google Workspace auth (enterprise connector): service-account JWT
 * assertions with domain-wide delegation. App-identity tokens (no sub) use
 * the jwt-bearer grant directly; per-user tokens mint assertions with the
 * `sub` claim = the delegated user's email (the DWD console entry must
 * pre-authorize the client id + scopes). Built on the core enterprise auth
 * primitives (buildAssertion + EnterpriseAuthProvider) with the Google token
 * endpoint behind an injected client port.
 */
import {
  EnterpriseAuthProvider,
  buildAssertion,
  decodeJwtShape,
  parseEnterpriseToken,
  type AssertionClaims,
  type DomainWideDelegationPort,
  type EnterpriseTokenClient,
  type JwtSigner,
} from '../../core/auth/enterprise.js';
import type { AuthProvider, TokenBundle } from '../../core/ports.js';
import type { TenantContext } from '../tenant.js';
import { GOOGLE_TOKEN_ENDPOINT, validateScopes, type ScopeValidation } from './scopes.js';

/** Fetch-backed Google token client (production; tests inject the fake). */
export function fetchGoogleTokenClient(fetchFn: typeof fetch = fetch): EnterpriseTokenClient {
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
        throw new Error(`google token endpoint returned ${res.status}${json?.error ? `: ${json.error}` : ''}`);
      }
      return json;
    },
  };
}

/** Options for the provider. */
export interface GoogleWorkspaceAuthOptions {
  serviceAccountEmail: string;
  signer: JwtSigner;
  scopes: readonly string[];
  client: EnterpriseTokenClient;
  clock?: () => number;
}

/**
 * GoogleWorkspaceAuthProvider — wraps the core EnterpriseAuthProvider in
 * domain-delegation mode and adds: scope-registry validation on every
 * delegation, a `delegationToken(user, scopes)` helper (per-user tokens), and
 * audit-friendly delegation records.
 */
export class GoogleWorkspaceAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'google-workspace';
  readonly kind = 'domain-delegation' as const;
  readonly scopes: readonly string[];
  private readonly inner: EnterpriseAuthProvider;
  private readonly serviceAccountEmail: string;
  private readonly signer: JwtSigner;
  private readonly clock: () => number;
  private readonly scopeValidation: ScopeValidation;
  /** Delegation audit trail (email + scopes only — never tokens). */
  readonly delegations: Array<{ email: string; scopes: string[]; at: number }> = [];

  constructor(opts: GoogleWorkspaceAuthOptions) {
    this.scopeValidation = validateScopes(opts.scopes);
    this.id = `google-dwd:${opts.serviceAccountEmail}`;
    this.scopes = opts.scopes;
    this.serviceAccountEmail = opts.serviceAccountEmail;
    this.signer = opts.signer;
    this.clock = opts.clock ?? Date.now;
    this.inner = new EnterpriseAuthProvider({
      providerId: this.id,
      platformId: 'google-workspace',
      kind: 'domain-delegation',
      tokenEndpoint: GOOGLE_TOKEN_ENDPOINT,
      scopes: opts.scopes,
      credential: { serviceAccountEmail: opts.serviceAccountEmail, signer: opts.signer },
      client: opts.client,
      dwd: new GoogleDwdPort(opts.client, opts.clock ?? Date.now),
      clock: opts.clock,
    });
  }

  get expiresAt(): number | null {
    return this.inner.expiresAt;
  }

  summary(): ReturnType<AuthProvider['summary']> {
    return this.inner.summary();
  }

  /** App-identity token (service account itself, no sub claim). */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    return this.inner.acquire(signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    return this.inner.refresh(signal);
  }

  async invalidate(): Promise<void> {
    await this.inner.invalidate();
  }

  /**
   * Per-user delegated token (DWD): assertion carries sub = userEmail; the
   * Workspace admin must have pre-authorized exactly these scopes in the
   * DWD console. Scopes are re-validated against the registry on every call.
   */
  async delegationToken(userEmail: string, scopes?: readonly string[], signal?: AbortSignal): Promise<TokenBundle> {
    const effective = scopes ?? this.scopes;
    validateScopes(effective);
    const bundle = await this.inner.delegate(userEmail, effective, signal);
    this.delegations.push({ email: userEmail, scopes: [...effective], at: this.clock() });
    return bundle;
  }

  /** OBO contract: platformUserId = the delegated user's email. */
  async onBehalfOf(user: { platformUserId: string; scopes?: readonly string[] }, signal?: AbortSignal): Promise<TokenBundle> {
    return this.delegationToken(user.platformUserId, user.scopes, signal);
  }

  /** The registry validation computed at construction (admin-consent audit). */
  get scopeRegistryCheck(): ScopeValidation {
    return this.scopeValidation;
  }

  /** Build (without sending) the assertion for a delegation — tests assert
   * the sub claim + scope string exactly. */
  buildDelegationAssertion(userEmail: string, scopes: readonly string[], iat: number, ttlSeconds = 3600): string {
    const claims: AssertionClaims = {
      iss: this.serviceAccountEmail,
      aud: GOOGLE_TOKEN_ENDPOINT,
      scope: scopes.join(' '),
      sub: userEmail,
      iat,
      exp: iat + ttlSeconds,
    };
    return buildAssertion(claims, this.signer);
  }
}

/** DomainWideDelegationPort over the Google token endpoint. */
class GoogleDwdPort implements DomainWideDelegationPort {
  constructor(
    private readonly client: EnterpriseTokenClient,
    private readonly now: () => number,
  ) {}

  async delegate(input: { serviceAccountAssertion: string; userEmail: string; scopes: readonly string[]; signal?: AbortSignal }): Promise<TokenBundle> {
    const raw = await this.client.postToken(
      GOOGLE_TOKEN_ENDPOINT,
      { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: input.serviceAccountAssertion },
      input.signal,
    );
    return parseEnterpriseToken(raw, this.now(), [...input.scopes], 'google-workspace');
  }
}

/** Decode an assertion's claims (test helper — sub/scope/iss/aud checks). */
export function assertionClaims(jwt: string): AssertionClaims {
  return decodeJwtShape(jwt).claims;
}

/** The shared Google token endpoint. */
export { GOOGLE_TOKEN_ENDPOINT };

/** Tenant-aware provider factory hook (registry authFactory). */
export function googleWorkspaceAuthFromConfig(config: Record<string, unknown>, client?: EnterpriseTokenClient): GoogleWorkspaceAuthProvider {
  const serviceAccountEmail = typeof config['serviceAccountEmail'] === 'string' ? (config['serviceAccountEmail'] as string) : '';
  const signerKey = config['signer'];
  const scopes = Array.isArray(config['scopes']) ? (config['scopes'] as string[]) : [];
  if (serviceAccountEmail.length === 0 || signerKey === null || signerKey === undefined) {
    throw new Error('google-workspace auth config requires serviceAccountEmail + signer');
  }
  return new GoogleWorkspaceAuthProvider({
    serviceAccountEmail,
    signer: signerKey as JwtSigner,
    scopes,
    client: client ?? fetchGoogleTokenClient(),
  });
}

/** Stamp the tenant on delegation audit rows (connectors conventions). */
export function delegationAuditRow(tenant: TenantContext, email: string, scopes: readonly string[], at: number): Record<string, unknown> {
  return { tenantId: tenant.tenantId, workspaceId: tenant.workspaceId, delegatedUser: email, scopes: [...scopes], at };
}
