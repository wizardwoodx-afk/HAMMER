/**
 * Bot-token auth (personal + enterprise): long-lived static bot/app tokens
 * (Slack `xoxb-…`, Discord bot token) with optional platform introspection
 * to detect early revocation, plus the `AuthProvider` adapter. Refresh is
 * re-authentication behind the `BotLoginPort` (login endpoints).
 */
import { ConnectorAuthExpiredError, ConnectorAuthFailedError } from '../errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../schemas/auth.js';
import { summarizeToken } from '../schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';
import type { AuthProvider, OnBehalfOfUser } from '../ports.js';

/** Introspection port: is the bot token still valid? (Injected HTTP/SDK.) */
export interface BotTokenIntrospector {
  /** Returns a short platform reason when the token is dead, else null. */
  check(token: string, signal?: AbortSignal): Promise<{ valid: boolean; reason?: string; accountId?: string | null }>;
}

/** Re-login port for refreshed bot credentials (platform-specific login). */
export interface BotLoginPort {
  login(credentials: Record<string, string>, signal?: AbortSignal): Promise<{ token: string; accountId?: string | null }>;
}

/** Bot-token provider options. */
export interface BotTokenProviderOptions {
  providerId: string;
  platformId: string;
  /** The static token (kept in memory only; never logged). */
  token: string;
  tokenType?: string;
  scopes?: readonly string[];
  accountId?: string | null;
  introspector?: BotTokenIntrospector;
  login?: BotLoginPort;
  loginCredentials?: Record<string, string>;
  clock?: () => number;
}

/**
 * AuthProvider over a static bot token. `acquire` validates via the
 * introspector (when present) and throws AuthExpiredError on revocation;
 * `refresh` re-logs-in when a login port is configured.
 */
export class BotTokenProvider implements AuthProvider {
  readonly id: string;
  readonly platformId: string;
  readonly kind: AuthKind = 'bot-token';
  readonly scopes: readonly string[];
  private token: string;
  private accountId: string | null;
  private readonly opts: BotTokenProviderOptions;
  private readonly now: () => number;

  constructor(opts: BotTokenProviderOptions) {
    if (opts.token.length === 0) throw new ConnectorAuthFailedError('bot token must not be empty', opts.platformId, 'empty_token');
    this.id = opts.providerId;
    this.platformId = opts.platformId;
    this.scopes = opts.scopes ?? [];
    this.token = opts.token;
    this.accountId = opts.accountId ?? null;
    this.opts = opts;
    this.now = opts.clock ?? Date.now;
  }

  get expiresAt(): number | null {
    return null; // bot tokens do not expire on a schedule
  }

  summary(): TokenSummary {
    return summarizeToken(this.bundle(), { fingerprintOf: (t) => sha256(t) });
  }

  /** Introspect the token (lightweight validity check). */
  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.opts.introspector) {
      const { valid, reason, accountId } = await this.opts.introspector.check(this.token, signal);
      if (!valid) {
        throw new ConnectorAuthExpiredError(`bot token invalid: ${reason ?? 'revoked'}`, this.platformId);
      }
      if (accountId) this.accountId = accountId;
    }
    return this.bundle();
  }

  /** Re-login via the platform's bot login endpoint when configured. */
  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    if (!this.opts.login) {
      // Static tokens cannot be refreshed in place — surface as expired so
      // the operator re-provisions the credential.
      throw new ConnectorAuthExpiredError('bot token cannot be refreshed without a login port', this.platformId);
    }
    const creds = this.opts.loginCredentials ?? {};
    const { token, accountId } = await this.opts.login.login(creds, signal);
    this.token = token;
    if (accountId) this.accountId = accountId;
    return this.bundle();
  }

  /** Forget the token (`reason` lands in connector events only — never logs). */
  async invalidate(_reason?: string): Promise<void> {
    this.token = '';
  }

  private bundle(): TokenBundle {
    if (this.token.length === 0) {
      throw new ConnectorAuthExpiredError('bot token was invalidated', this.platformId);
    }
    return {
      accessToken: this.token,
      tokenType: this.opts.tokenType ?? 'Bot',
      refreshToken: null,
      expiresAt: null,
      scopes: [...this.scopes],
      obtainedAt: this.now(),
      accountId: this.accountId,
    };
  }

  /** Bot tokens are app-level: OBO is not available (enterprise suites use OboAuthProvider). */
  onBehalfOf?(user: OnBehalfOfUser): Promise<TokenBundle> {
    return Promise.reject(
      new ConnectorAuthFailedError(`bot-token auth cannot act on behalf of ${user.platformUserId}`, this.platformId, 'obo_unsupported'),
    );
  }
}
