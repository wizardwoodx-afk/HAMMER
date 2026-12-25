/**
 * Fake auth providers (mock-kit): deterministic OAuth2/device-code/bot-token
 * providers with scriptable expiry, refresh results and failure injection so
 * every connector's auth lifecycle runs offline. Recorded calls (acquire/
 * refresh/invalidate) make assertions possible without touching tokens.
 */
import { sha256 } from '../../../core/utils/index.js';
import { ConnectorAuthExpiredError, ConnectorAuthFailedError } from '../errors/index.js';
import type { AuthKind, TokenBundle, TokenSummary } from '../schemas/auth.js';
import { summarizeToken } from '../schemas/auth.js';
import type { AuthProvider, OnBehalfOfUser } from '../ports.js';
import type { OAuthHttpClient, OAuth2ProviderConfig } from '../auth/oauth2.js';
import type { DeviceCodeClient } from '../auth/device-code.js';

/** Call log entry for the fake provider. */
export interface AuthCallLog {
  op: 'acquire' | 'refresh' | 'invalidate' | 'onBehalfOf';
  at: number;
  detail?: string;
}

/** Scriptable behavior knobs. */
export interface FakeAuthScript {
  /** Token payload the fake returns. */
  nextBundle?: Partial<TokenBundle>;
  /** Fail the next refresh with this message (one-shot). */
  failRefreshOnce?: string;
  /** Fail ALL refreshes (downgrade path). */
  refreshAlwaysFails?: string;
  /** Expiry offset applied to generated tokens (ms from now). */
  ttlMs?: number;
  /** Grant scopes (default: requested scopes). */
  scopes?: readonly string[];
  /** OBO user tokens map (user → override payload). */
  oboOverrides?: ReadonlyMap<string, Partial<TokenBundle>>;
}

/**
 * FakeAuthProvider — a fully scriptable AuthProvider.
 * Deterministic tokens: `fake-<platform>-<n>`; expiry from `ttlMs` (default
 * 1h). Refresh always rotates the token unless scripted to fail.
 */
export class FakeAuthProvider implements AuthProvider {
  readonly id: string;
  readonly platformId: string;
  readonly kind: AuthKind;
  readonly scopes: readonly string[];
  readonly calls: AuthCallLog[] = [];

  private bundle: TokenBundle | null = null;
  private counter = 0;
  private script: FakeAuthScript;
  private readonly now: () => number;
  private readonly requestedScopes: readonly string[];

  constructor(opts: {
    providerId?: string;
    platformId: string;
    kind?: AuthKind;
    scopes?: readonly string[];
    initialBundle?: TokenBundle | null;
    script?: FakeAuthScript;
    now?: () => number;
  }) {
    this.id = opts.providerId ?? `fake-auth:${opts.platformId}`;
    this.platformId = opts.platformId;
    this.kind = opts.kind ?? 'oauth2-pkce';
    this.requestedScopes = opts.scopes ?? ['chat:write'];
    this.scopes = this.requestedScopes;
    this.script = opts.script ?? {};
    this.bundle = opts.initialBundle ?? null;
    this.now = opts.now ?? Date.now;
  }

  /** Update the script mid-test (e.g. force expiry soon). */
  setScript(patch: FakeAuthScript): void {
    this.script = { ...this.script, ...patch };
  }

  get expiresAt(): number | null {
    return this.bundle?.expiresAt ?? null;
  }

  summary(): TokenSummary {
    const b = this.bundle ?? this.makeBundle();
    return summarizeToken(b, { fingerprintOf: (t) => sha256(t) });
  }

  /** Current token without acquiring (null before first acquire). */
  peek(): TokenBundle | null {
    return this.bundle;
  }

  async acquire(signal?: AbortSignal): Promise<TokenBundle> {
    if (signal?.aborted) throw new ConnectorAuthExpiredError('aborted', this.platformId);
    this.calls.push({ op: 'acquire', at: this.now() });
    if (!this.bundle || this.isExpired(this.bundle)) {
      this.bundle = this.makeBundle();
    }
    return this.bundle;
  }

  async refresh(signal?: AbortSignal): Promise<TokenBundle> {
    if (signal?.aborted) throw new ConnectorAuthExpiredError('aborted', this.platformId);
    this.calls.push({ op: 'refresh', at: this.now() });
    if (this.script.failRefreshOnce) {
      const msg = this.script.failRefreshOnce;
      this.script.failRefreshOnce = undefined;
      throw new ConnectorAuthFailedError(msg, this.platformId, 'scripted_failure');
    }
    if (this.script.refreshAlwaysFails) {
      throw new ConnectorAuthFailedError(this.script.refreshAlwaysFails, this.platformId, 'scripted_failure');
    }
    this.bundle = this.makeBundle();
    return this.bundle;
  }

  async invalidate(reason?: string): Promise<void> {
    this.calls.push({ op: 'invalidate', at: this.now(), detail: reason });
    this.bundle = null;
  }

  async onBehalfOf(user: OnBehalfOfUser, signal?: AbortSignal): Promise<TokenBundle> {
    if (signal?.aborted) throw new ConnectorAuthExpiredError('aborted', this.platformId);
    this.calls.push({ op: 'onBehalfOf', at: this.now(), detail: user.platformUserId });
    const override = this.script.oboOverrides?.get(user.platformUserId);
    if (override) {
      return { ...this.makeBundle(), ...override } as TokenBundle;
    }
    return { ...this.makeBundle(), accountId: user.platformUserId };
  }

  private isExpired(bundle: TokenBundle): boolean {
    return bundle.expiresAt !== null && bundle.expiresAt <= this.now();
  }

  private makeBundle(): TokenBundle {
    const n = ++this.counter;
    const now = this.now();
    const ttl = this.script.ttlMs ?? 3_600_000;
    return {
      accessToken: `fake-${this.platformId}-${n}`,
      tokenType: 'Bearer',
      refreshToken: `fake-refresh-${this.platformId}-${n}`,
      expiresAt: now + ttl,
      scopes: [...(this.script.scopes ?? this.requestedScopes)],
      obtainedAt: now,
      accountId: `acct-${this.platformId}`,
      ...this.script.nextBundle,
    };
  }
}

/* ------------------------------------------------------------------ */
/* Scripted OAuth2 + device-code HTTP doubles                         */
/* ------------------------------------------------------------------ */

/** Recorded token-endpoint request. */
export interface RecordedTokenRequest {
  url: string;
  body: Record<string, string>;
  at: number;
}

/**
 * ScriptedOAuthHttpClient — an OAuthHttpClient that plays a queue of
 * responses (each `{status, json}`); records every request for assertions.
 */
export class ScriptedOAuthHttpClient implements OAuthHttpClient {
  readonly requests: RecordedTokenRequest[] = [];
  private responses: Array<{ status: number; json: unknown }>;
  private idx = 0;
  private readonly now: () => number;

  constructor(responses: Array<{ status: number; json: unknown }> = [], now: () => number = Date.now) {
    this.responses = [...responses];
    this.now = now;
  }

  /** Queue one more response. */
  enqueue(response: { status: number; json: unknown }): void {
    this.responses.push(response);
  }

  async postForm(url: string, body: Record<string, string>, signal?: AbortSignal): Promise<{ status: number; json: unknown }> {
    if (signal?.aborted) throw new Error('aborted');
    this.requests.push({ url, body, at: this.now() });
    const response = this.responses[this.idx];
    this.idx++;
    if (response === undefined) {
      return { status: 500, json: { error: 'server_error', error_description: 'no scripted response' } };
    }
    return response;
  }
}

/** Success token response payload builder. */
export function tokenResponsePayload(input: { accessToken: string; expiresInS?: number; refreshToken?: string | null; scope?: string; accountId?: string }): Record<string, unknown> {
  return {
    access_token: input.accessToken,
    token_type: 'Bearer',
    expires_in: input.expiresInS ?? 3600,
    refresh_token: input.refreshToken ?? null,
    scope: input.scope ?? 'chat:write',
    account_id: input.accountId ?? null,
  };
}

/** A standard OAuth2 config for tests (endpoints point at the fake client). */
export function fakeOAuthConfig(platformId: string): OAuth2ProviderConfig {
  return {
    platformId,
    clientId: `client-${platformId}`,
    authorizationEndpoint: `https://auth.example.com/${platformId}/authorize`,
    tokenEndpoint: `https://auth.example.com/${platformId}/token`,
    redirectUri: 'http://localhost:7777/callback',
    scopes: ['chat:write', 'channels:read'],
  };
}

/**
 * ScriptedDeviceCodeClient — a DeviceCodeClient that immediately approves
 * (token on first poll) or plays a sequence of pending/slow_down errors.
 */
export class ScriptedDeviceCodeClient implements DeviceCodeClient {
  startCalls = 0;
  readonly pollCalls: number[] = [];
  private readonly polls: Array<{ error?: string; payload?: Record<string, unknown> }>;
  private pollIdx = 0;

  constructor(polls: Array<{ error?: string; payload?: Record<string, unknown> }> = [{ payload: {} }]) {
    this.polls = polls;
  }

  async start(): Promise<unknown> {
    this.startCalls++;
    return {
      device_code: 'dev-123',
      user_code: 'ABCD-EFGH',
      verification_uri: 'https://example.com/device',
      verification_uri_complete: 'https://example.com/device?code=ABCD-EFGH',
      expires_in: 600,
      interval: 1,
    };
  }

  async poll(): Promise<unknown> {
    this.pollCalls.push(this.pollIdx);
    const round = this.polls[Math.min(this.pollIdx, this.polls.length - 1)]!;
    this.pollIdx++;
    if (round.error) return { error: round.error, error_description: 'scripted' };
    return tokenResponsePayload({ accessToken: 'fake-device-token', expiresInS: 3600 });
  }
}

/** Type re-exports so suite tests can import from the mock kit barrel only. */
export type { OAuth2ProviderConfig, OAuthHttpClient } from '../auth/oauth2.js';
export type { DeviceCodeClient } from '../auth/device-code.js';
