// Local contracts for external integration abstractions.
//
// Only generic interfaces and records live here: no vendor SDK code, no
// transport, no credentials. Secrets are represented by vault references and
// resolved by the host at request time; plaintext never enters these types.

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';

export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';
export { domainError, Errors } from '../shared/wireErrors';
export type { DomainError, ErrorCode } from '../shared/wireErrors';

export type Millis = number;
export type JsonObject = Record<string, unknown>;

/* ------------------------------------------------------------------------- */
/* Generic connector vocabulary                                              */
/* ------------------------------------------------------------------------- */

export const AUTH_KINDS = Object.freeze(['oauth2', 'password', 'token', 'none'] as const);
export type AuthKind = (typeof AUTH_KINDS)[number];

export const CONNECTION_STATUSES = Object.freeze(['connected', 'disconnected', 'error'] as const);
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** Static metadata a host supplies for one connector. No vendors are built in. */
export interface ConnectorDescriptor {
  readonly id: string;
  readonly label: string;
  readonly auth: AuthKind;
  /** Capability tokens checked before an operation is dispatched. */
  readonly capabilities: readonly string[];
  /** Config keys accepted at connect time; secret keys stay vault-backed. */
  readonly configKeys: readonly string[];
  readonly secretKeys: readonly string[];
  readonly rateLimit: {
    readonly capacity: number;
    readonly refillPerSec: number;
  };
}

/** One operation a connector exposes. The handler is supplied by the host. */
export interface ConnectorOp {
  readonly name: string;
  readonly capability: string;
  readonly mutating: boolean;
  readonly handler: (params: JsonObject) => JsonObject | Promise<JsonObject>;
}

/** Generic connector surface; implementations never own a transport here. */
export interface Connector {
  readonly id: string;
  info(): { readonly connected: boolean; readonly detail: JsonObject };
  call(op: string, params: JsonObject): Promise<Result<JsonObject>>;
  health(): Promise<Result<{ readonly ok: boolean; readonly detail: string }>>;
  dispose(): Promise<void>;
}

/* ------------------------------------------------------------------------- */
/* Persisted record shapes                                                   */
/* ------------------------------------------------------------------------- */

export interface ConnectionRecord {
  readonly id: string;
  readonly connector: string;
  readonly status: ConnectionStatus;
  readonly authKind: AuthKind;
  readonly config: JsonObject;
  readonly displayName: string | null;
  readonly createdAt: Millis;
  readonly updatedAt: Millis;
  readonly lastSyncAt: Millis | null;
  readonly lastError: string | null;
}

export interface TokenRecord {
  readonly connector: string;
  readonly accessRef: string;
  readonly refreshRef: string | null;
  readonly scope: string | null;
  readonly tokenType: string | null;
  readonly expiresAt: Millis;
  readonly obtainedAt: Millis;
  readonly updatedAt: Millis;
}

/** Opaque incremental-sync cursor. */
export interface SyncCursor {
  readonly connector: string;
  readonly cursor: string | null;
  readonly updatedAt: Millis;
  readonly detail: JsonObject | null;
}

export interface WebhookEndpoint {
  readonly id: string;
  readonly name: string;
  readonly pathToken: string;
  readonly secretRef: string;
  readonly replayWindowMs: number;
  readonly maxBodyBytes: number;
  readonly enabled: boolean;
  readonly createdAt: Millis;
}

export type WebhookReceiptStatus = 'accepted' | 'rejected' | 'replayed';

export interface WebhookReceipt {
  readonly id: string;
  readonly endpointId: string;
  readonly receivedAt: Millis;
  readonly status: WebhookReceiptStatus;
  readonly signatureValid: boolean;
  readonly reason: string;
  readonly signatureFingerprint: string | null;
}

/** True when a token record has no known expiry or is still valid. */
export function tokenIsFresh(token: TokenRecord, now: Millis, skewMs: number = 0): boolean {
  return token.expiresAt === 0 || token.expiresAt > now + skewMs;
}

/** Normalize a scope list: trim, drop empties, dedupe, preserve order. */
export function normalizeScopes(
  scopes: readonly string[],
  aliases: Readonly<Record<string, string>> = {},
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of scopes) {
    const scope = raw.trim();
    if (scope.length === 0) continue;
    const normalized = aliases[scope] ?? scope;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}
