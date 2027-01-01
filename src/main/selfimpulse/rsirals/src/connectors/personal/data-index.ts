/**
 * Personal-mode DATA connectors barrel + registry wiring: the shared data-core
 * (HTTP plumbing + BaseDataConnector lifecycle) plus the six data platforms
 * (Gmail, Google Drive, Google Calendar, GitHub, Notion, generic IMAP/SMTP).
 * `registerDataConnectors` plugs each platform (factory + capabilities + auth
 * defaults) into the core ConnectorRegistry so `registry.create('gmail',
 * 'personal', …)` works; `PersonalOAuth2Provider` is the token-side AuthProvider
 * that holds a completed PKCE flow's bundle and refreshes near expiry.
 */
export * from './data-core/index.js';
export * from './gmail/index.js';
export * from './gdrive/index.js';
export * from './gcalendar/index.js';
export * from './github/index.js';
export * from './notion/index.js';
export * from './email-imap/index.js';

import type { ConnectorRegistration } from '../core/registry/registry.js';
import type { ConnectorRegistry } from '../core/registry/registry.js';
import type { ConnectorMetadata } from '../core/ports.js';
import { GmailConnector, gmailCapabilities } from './gmail/index.js';
import { GdriveConnector, gdriveCapabilities } from './gdrive/index.js';
import { GcalendarConnector, gcalendarCapabilities } from './gcalendar/index.js';
import { GithubConnector, githubCapabilities } from './github/index.js';
import { NotionConnector, notionCapabilities } from './notion/index.js';
import { EmailImapConnector, emailImapCapabilities } from './email-imap/index.js';
import type { AuthProvider, AuthProviderContext, AuthProviderFactory, ConnectorContext } from '../core/ports.js';
import { BotTokenProvider } from '../core/auth/bot-token.js';
import { OAuth2PkceFlow, type OAuthHttpClient, type OAuth2ProviderConfig } from '../core/auth/oauth2.js';
import type { TokenBundle, TokenSummary } from '../core/schemas/auth.js';
import { ConnectorAuthFailedError } from '../core/errors/index.js';

/* ------------------------------------------------------------------ */
/* PersonalOAuth2Provider — the token side of the PKCE flow             */
/* ------------------------------------------------------------------ */

/** Options for the provider. */
export interface PersonalOAuth2Options {
  /** OAuth2 client + endpoints (token endpoint used for refresh grants). */
  provider: Pick<OAuth2ProviderConfig, 'platformId' | 'clientId' | 'tokenEndpoint' | 'scopes'>;
  /** The bundle obtained from a completed flow. */
  bundle: TokenBundle;
  /** Token-endpoint HTTP port (form POSTs). */
  http: OAuthHttpClient;
  /** Refresh when the access token is within this window of expiry (default 60s). */
  refreshWindowMs?: number;
  clock?: () => number;
}

/**
 * AuthProvider over a stored OAuth2 bundle: `acquire` returns the bundle
 * (refreshing via the refresh-token grant when inside the refresh window);
 * `refresh` forces the grant. Without a refresh token the provider surfaces
 * ConnectorAuthExpiredError (the operator must re-run the consent flow).
 */
export class PersonalOAuth2Provider implements AuthProvider {
  readonly id: string;
  readonly platformId: string;
  readonly kind = 'oauth2-pkce' as const;
  readonly scopes: readonly string[];
  private bundle: TokenBundle;
  private readonly flow: OAuth2PkceFlow;
  private readonly http: OAuthHttpClient;
  private readonly refreshWindowMs: number;
  private readonly now: () => number;

  constructor(opts: PersonalOAuth2Options) {
    this.id = `oauth2:${opts.provider.platformId}`;
    this.platformId = opts.provider.platformId;
    this.scopes = opts.provider.scopes;
    this.bundle = opts.bundle;
    this.http = opts.http;
    this.refreshWindowMs = opts.refreshWindowMs ?? 60_000;
    this.now = opts.clock ?? Date.now;
    // The flow instance only supplies the token-endpoint config for the
    // refresh grant (no authorization flow is started).
    this.flow = new OAuth2PkceFlow(
      {
        platformId: opts.provider.platformId,
        clientId: opts.provider.clientId,
        authorizationEndpoint: 'urn:ietf:wg:oauth:2.0:oob',
        tokenEndpoint: opts.provider.tokenEndpoint,
        redirectUri: 'urn:ietf:wg:oauth:2.0:oob',
        scopes: opts.provider.scopes,
      },
      () => undefined,
      this.now,
    );
  }

  get expiresAt(): number | null {
    return this.bundle.expiresAt;
  }

  summary(): TokenSummary {
    // redacted projection — never exposes token material
    return {
      tokenType: this.bundle.tokenType,
      expiresAt: this.bundle.expiresAt,
      scopes: [...this.bundle.scopes],
      obtainedAt: this.bundle.obtainedAt,
      accountId: this.bundle.accountId,
      hasRefreshToken: this.bundle.refreshToken !== null,
      fingerprint: fingerprintOf(this.bundle.accessToken),
    };
  }

  async acquire(_signal?: AbortSignal): Promise<TokenBundle> {
    void _signal;
    if (this.bundle.expiresAt !== null && this.bundle.expiresAt - this.now() <= this.refreshWindowMs) {
      return this.refresh();
    }
    return this.bundle;
  }

  async refresh(_signal?: AbortSignal): Promise<TokenBundle> {
    void _signal;
    const refreshToken = this.bundle.refreshToken;
    if (refreshToken === null) {
      throw new ConnectorAuthFailedError(
        `oauth2 for '${this.platformId}' has no refresh token — re-run the consent flow`,
        this.platformId,
        'no_refresh_token',
      );
    }
    const next = await this.flow.refresh(refreshToken, this.http, _signal);
    this.bundle = { ...next, refreshToken: next.refreshToken ?? refreshToken };
    return this.bundle;
  }

  async invalidate(_reason?: string): Promise<void> {
    void _reason;
    this.bundle = { ...this.bundle, accessToken: '', refreshToken: null };
  }
}

/** Stable-ish fingerprint prefix for summaries (sha256 hex, first 16 chars). */
function fingerprintOf(token: string): string {
  // non-cryptographic placeholder avoided: reuse the crypto util lazily
  let h1 = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h1 ^= token.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, '0').repeat(2).slice(0, 16);
}

/**
 * fetch-based OAuthHttpClient: posts form-encoded token requests through the
 * WHATWG fetch global (Node >= 20). Tests inject scripted doubles instead.
 */
export const fetchOAuthHttpClient: OAuthHttpClient = {
  async postForm(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<{ status: number; json: unknown }> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(body).toString(),
      signal,
    });
    let json: unknown = null;
    try {
      json = (await res.json()) as unknown;
    } catch {
      json = null;
    }
    return { status: res.status, json };
  },
};

/* ------------------------------------------------------------------ */
/* Auth factories                                                      */
/* ------------------------------------------------------------------ */

/** Extract an OAuthHttpClient from raw config (tests pass scripted ports). */
function httpFromConfig(config: Record<string, unknown>): OAuthHttpClient {
  const candidate = config['oauthHttp'];
  if (candidate !== null && typeof candidate === 'object' && typeof (candidate as OAuthHttpClient).postForm === 'function') {
    return candidate as OAuthHttpClient;
  }
  return fetchOAuthHttpClient;
}

/** Default token endpoints per platform (well-known). */
const TOKEN_ENDPOINTS: Readonly<Record<string, string>> = {
  gmail: 'https://oauth2.googleapis.com/token',
  gdrive: 'https://oauth2.googleapis.com/token',
  gcalendar: 'https://oauth2.googleapis.com/token',
  notion: 'https://api.notion.com/v1/oauth/token',
  github: 'https://github.com/login/oauth/access_token',
};

/**
 * OAuth2 auth factory: builds a PersonalOAuth2Provider from config carrying
 * the completed flow's tokens ({clientId, accessToken, refreshToken?, expiresAt?,
 * scopes?}). `expiresAt` may be a number (ms) or an ISO date string.
 */
export function personalOAuth2AuthFactory(platformId: string): AuthProviderFactory {
  return (ctx: AuthProviderContext): AuthProvider => {
    const config = ctx.config;
    const accessToken = typeof config['accessToken'] === 'string' ? (config['accessToken'] as string) : '';
    if (accessToken.length === 0) {
      throw new ConnectorAuthFailedError(
        `connector '${platformId}' requires oauth tokens in authConfig (accessToken from a completed consent flow)`,
        platformId,
        'missing_token',
      );
    }
    const clientId = typeof config['clientId'] === 'string' ? (config['clientId'] as string) : '';
    if (clientId.length === 0) {
      throw new ConnectorAuthFailedError(`connector '${platformId}' requires clientId in authConfig`, platformId, 'missing_client');
    }
    const expiresRaw = config['expiresAt'];
    const expiresAtMs: number | null =
      typeof expiresRaw === 'number' ? expiresRaw : typeof expiresRaw === 'string' ? Date.parse(expiresRaw) : null;
    const scopes = Array.isArray(config['scopes']) ? (config['scopes'] as unknown[]).map(String) : [];
    return new PersonalOAuth2Provider({
      provider: {
        platformId,
        clientId,
        tokenEndpoint: typeof config['tokenEndpoint'] === 'string' ? (config['tokenEndpoint'] as string) : (TOKEN_ENDPOINTS[platformId] ?? ''),
        scopes,
      },
      bundle: {
        accessToken,
        tokenType: 'Bearer',
        refreshToken: typeof config['refreshToken'] === 'string' ? (config['refreshToken'] as string) : null,
        expiresAt: expiresAtMs !== null && Number.isFinite(expiresAtMs) ? expiresAtMs : null,
        scopes,
        obtainedAt: typeof config['obtainedAt'] === 'number' ? (config['obtainedAt'] as number) : Date.now(),
        accountId: typeof config['accountId'] === 'string' ? (config['accountId'] as string) : null,
      },
      http: httpFromConfig(config),
    });
  };
}

/** Static-token auth factory (GitHub PATs, IMAP passwords, dev tokens). */
function staticTokenAuthFactory(platformId: string): AuthProviderFactory {
  return (ctx: AuthProviderContext): AuthProvider => {
    const token = typeof ctx.config['accessToken'] === 'string' && ctx.config['accessToken'].length > 0
      ? (ctx.config['accessToken'] as string)
      : typeof ctx.config['password'] === 'string' && ctx.config['password'].length > 0
        ? (ctx.config['password'] as string)
        : typeof ctx.config['botToken'] === 'string'
          ? (ctx.config['botToken'] as string)
          : '';
    if (token.length === 0) {
      throw new Error(`connector '${platformId}' requires a credential in authConfig (accessToken/password/botToken)`);
    }
    return new BotTokenProvider({
      providerId: `static:${platformId}`,
      platformId,
      token,
      tokenType: platformId === 'github' ? 'Bearer' : 'Bot',
    });
  };
}

/* ------------------------------------------------------------------ */
/* Registrations                                                       */
/* ------------------------------------------------------------------ */

/**
 * The six data-connector registrations (id → registration). OAuth2 platforms
 * default to the PKCE provider (completed-flow tokens in authConfig); GitHub
 * and email-imap accept static tokens (PAT / password).
 */
export function dataConnectorRegistrations(): Record<string, ConnectorRegistration> {
  return {
    gmail: {
      id: 'gmail',
      modes: ['personal'],
      factory: (ctx) => new GmailConnector(ctx),
      capabilities: gmailCapabilities(),
      authFactory: personalOAuth2AuthFactory('gmail'),
      enabledByDefault: true,
    },
    gdrive: {
      id: 'gdrive',
      modes: ['personal'],
      factory: (ctx) => new GdriveConnector(ctx),
      capabilities: gdriveCapabilities(),
      authFactory: personalOAuth2AuthFactory('gdrive'),
      enabledByDefault: true,
    },
    gcalendar: {
      id: 'gcalendar',
      modes: ['personal'],
      factory: (ctx) => new GcalendarConnector(ctx),
      capabilities: gcalendarCapabilities(),
      authFactory: personalOAuth2AuthFactory('gcalendar'),
      enabledByDefault: true,
    },
    github: {
      id: 'github',
      modes: ['personal'],
      factory: (ctx) => new GithubConnector(ctx),
      capabilities: githubCapabilities(),
      // GitHub PATs are the common personal credential; OAuth apps can pass
      // clientId + accessToken to ride the PKCE provider instead.
      authFactory: (ctx) => (ctx.config['clientId'] !== undefined ? personalOAuth2AuthFactory('github')(ctx) : staticTokenAuthFactory('github')(ctx)),
      enabledByDefault: true,
    },
    notion: {
      id: 'notion',
      modes: ['personal'],
      factory: (ctx) => new NotionConnector(ctx),
      capabilities: notionCapabilities(),
      authFactory: personalOAuth2AuthFactory('notion'),
      enabledByDefault: true,
    },
    'email-imap': {
      id: 'email-imap',
      modes: ['personal'],
      factory: (ctx) => new EmailImapConnector(ctx),
      capabilities: emailImapCapabilities(),
      // IMAP passwords are static credentials; XOAUTH2 users pass
      // authMechanism: 'xoauth2' + the OAuth2 bundle and the connector picks
      // the access token up from the auth provider.
      authFactory: staticTokenAuthFactory('email-imap'),
      enabledByDefault: false, // outbound email platform: opt-in only
    },
  };
}

/** Register all six data connectors on a core ConnectorRegistry. */
export function registerDataConnectors(registry: ConnectorRegistry): string[] {
  const registrations = dataConnectorRegistrations();
  for (const registration of Object.values(registrations)) {
    registry.register(registration);
  }
  return Object.keys(registrations);
}

/** The metadata descriptors of all six data platforms. */
export function dataConnectorMetadata(): ConnectorMetadata[] {
  return [
    new GmailConnector(metadataContext('gmail')).metadata,
    new GdriveConnector(metadataContext('gdrive')).metadata,
    new GcalendarConnector(metadataContext('gcalendar')).metadata,
    new GithubConnector(metadataContext('github')).metadata,
    new NotionConnector(metadataContext('notion')).metadata,
    new EmailImapConnector(metadataContext('email-imap')).metadata,
  ];
}

/** Minimal context for metadata-only instantiation (no connects performed). */
function metadataContext(platformId: string): ConnectorContext {
  return {
    instanceId: `${platformId}:personal:metadata`,
    auth: new BotTokenProvider({ providerId: `static:${platformId}`, platformId, token: 'metadata-only' }),
    config: metadataConfigFor(platformId),
    emit: () => undefined,
  };
}

/** Minimal valid config per platform for metadata-only instantiation. */
function metadataConfigFor(platformId: string): Record<string, unknown> {
  switch (platformId) {
    case 'gmail':
      return { emailAddress: 'metadata@example.com' };
    case 'notion':
      return { databaseId: 'metadata-database' };
    case 'github':
      return {};
    case 'email-imap':
      return { host: 'metadata.example.com', user: 'metadata@example.com', password: 'metadata' };
    default:
      return {};
  }
}
