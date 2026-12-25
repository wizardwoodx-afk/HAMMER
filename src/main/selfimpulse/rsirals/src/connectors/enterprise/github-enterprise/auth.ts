/**
 * GitHub App auth (enterprise connector): the two-hop credential —
 * (1) an RS256 App JWT (iss = appId, iat/exp ≤ 10 min) signed via the core
 * JwtSigner port, then (2) per-installation access tokens minted from
 * POST /app/installations/{id}/access_tokens and refreshed before expiry.
 * Multi-installation supported: tokens are cached per installation id and
 * refreshed 5 minutes before their expires_at.
 */
import { buildAssertion, type JwtSigner } from '../../core/auth/enterprise.js';
import type { AuthProvider } from '../../core/ports.js';
import { ConnectorAuthFailedError } from '../../core/errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../../core/schemas/auth.js';
import { summarizeToken } from '../../core/schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';
import { GitHubInstallationTokenSchema, parseGitHubPayload, type GitHubInstallationToken } from './schemas.js';

/** Injectable token-endpoint adapter (fetch in prod, scripted fake in tests). */
export interface GitHubTokenClient {
  /** POST an App-JWT-authenticated call (mint installation tokens). */
  post(url: string, appJwt: string, body: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<unknown>;
}

/** Options for the provider. */
export interface GitHubAppAuthOptions {
  appId: number;
  /** RS256 signer over the app's private key (core JwtSigner port). */
  signer: JwtSigner;
  apiBase: string;
  client: GitHubTokenClient;
  clock?: () => number;
}

/** App JWT lifetime (GitHub caps at 10 minutes). */
export const GITHUB_APP_JWT_TTL_SECONDS = 540;

/**
 * GitHubAppAuthProvider — AuthProvider over the App + installations
 * credential chain. `acquire()` mints the default installation's token;
 * `tokenFor(installationId)` serves multi-installation setups; every
 * installation token refreshes 5 minutes before expiry.
 */
export class GitHubAppAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId = 'github-enterprise';
  readonly kind: AuthKind = 'service-account';
  readonly scopes: readonly string[] = [];
  private readonly installationTokens = new Map<number, TokenBundle>();
  private readonly opts: GitHubAppAuthOptions;
  private readonly now: () => number;
  private defaultInstallationId: number | null;

  constructor(opts: GitHubAppAuthOptions & { defaultInstallationId?: number | null }) {
    this.id = `github-app:${opts.appId}`;
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
    this.defaultInstallationId = opts.defaultInstallationId ?? null;
  }

  get expiresAt(): number | null {
    if (this.defaultInstallationId === null) return null;
    return this.installationTokens.get(this.defaultInstallationId)?.expiresAt ?? null;
  }

  summary(): TokenSummary {
    const bundle =
      this.defaultInstallationId !== null
        ? (this.installationTokens.get(this.defaultInstallationId) ?? null)
        : null;
    const fallback = {
      accessToken: 'unacquired',
      tokenType: 'Bearer',
      refreshToken: null,
      expiresAt: null,
      scopes: [] as string[],
      obtainedAt: 0,
      accountId: String(this.opts.appId),
    };
    return summarizeToken(bundle ?? fallback, { fingerprintOf: (t) => sha256(t) });
  }

  /** The App JWT (RS256, iss = appId, exp ≤ 10 min) — the bootstrap credential. */
  buildAppJwt(iatSeconds?: number): string {
    const iat = iatSeconds ?? Math.floor(this.now() / 1000);
    return buildAssertion(
      { iss: String(this.opts.appId), aud: this.opts.apiBase, scope: '', iat, exp: iat + GITHUB_APP_JWT_TTL_SECONDS },
      this.opts.signer,
    );
  }

  /** Set (or change) the default installation id. */
  setDefaultInstallation(id: number | null): void {
    this.defaultInstallationId = id;
  }

  /** Installation token for the default installation (AuthProvider contract). */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.defaultInstallationId === null) {
      throw new ConnectorAuthFailedError('github app provider has no default installation configured', 'github-enterprise', 'missing_installation');
    }
    return this.tokenFor(this.defaultInstallationId, signal);
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.defaultInstallationId === null) {
      throw new ConnectorAuthFailedError('github app provider has no default installation configured', 'github-enterprise', 'missing_installation');
    }
    this.installationTokens.delete(this.defaultInstallationId);
    return this.tokenFor(this.defaultInstallationId, signal);
  }

  async invalidate(): Promise<void> {
    this.installationTokens.clear();
  }

  /** Mint/refresh the installation token (cached 5 min before expiry). */
  async tokenFor(installationId: number, signal?: AbortSignal): Promise<TokenBundle> {
    const cached = this.installationTokens.get(installationId);
    if (cached && cached.expiresAt !== null && cached.expiresAt > this.now() + 5 * 60_000) {
      return cached;
    }
    const appJwt = this.buildAppJwt();
    const raw = await this.opts.client.post(
      `${this.opts.apiBase}/app/installations/${installationId}/access_tokens`,
      appJwt,
      {},
      signal,
    );
    const token = parseGitHubPayload(GitHubInstallationTokenSchema, raw, 'installation token');
    const bundle: TokenBundle = {
      accessToken: token.token,
      tokenType: 'Bearer',
      refreshToken: null,
      expiresAt: Date.parse(token.expires_at) || this.now() + 3_600_000,
      scopes: Object.keys(token.permissions),
      obtainedAt: this.now(),
      accountId: String(installationId),
    };
    this.installationTokens.set(installationId, bundle);
    return bundle;
  }

  /** Drop one installation's cached token (app uninstall/suspend path). */
  dropInstallation(installationId: number): boolean {
    return this.installationTokens.delete(installationId);
  }

  /** Count of cached installation tokens (telemetry). */
  get installationCount(): number {
    return this.installationTokens.size;
  }

  /** Parse an installation-token payload without caching (tests). */
  static parseInstallationToken(raw: unknown): GitHubInstallationToken {
    return parseGitHubPayload(GitHubInstallationTokenSchema, raw, 'installation token');
  }
}

/** Fetch-backed token client (production; tests inject the fake). */
export function fetchGitHubTokenClient(fetchFn: typeof fetch = fetch): GitHubTokenClient {
  return {
    async post(url, appJwt, body, signal) {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${appJwt}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body ?? {}),
        signal,
      });
      const json = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        throw new ConnectorAuthFailedError(
          `github token endpoint returned ${res.status}${json?.message !== undefined ? `: ${json.message}` : ''}`,
          'github-enterprise',
          'http_error',
          { status: res.status },
        );
      }
      return json;
    },
  };
}
