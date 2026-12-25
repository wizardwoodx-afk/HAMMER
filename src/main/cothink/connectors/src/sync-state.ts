/**
 * Synchronization state and backoff (blueprint §10.5).
 *
 * Every connection persists its own cursor, provider revision, last success,
 * and backoff. Polling backs off exponentially with jitter — desktop inbound
 * webhooks are not a shortcut the app takes — and the jitter is derived from
 * the account id and attempt count so tests are deterministic and repeated
 * runs behave identically.
 */

import type { ConnectorSyncState } from "@co-think/contracts";
import type { ConnectorSyncStateRepository } from "@co-think/storage";

export interface BackoffPolicy {
  /** Delay after the first failure. */
  readonly baseMs: number;
  /** Upper bound; a connection never waits longer than this. */
  readonly maxMs: number;
  /** Multiplier per consecutive failure. */
  readonly factor: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = {
  baseMs: 60_000,
  maxMs: 3_600_000,
  factor: 2,
};

export interface SyncStateOptions {
  readonly states: ConnectorSyncStateRepository;
  readonly backoff?: Partial<BackoffPolicy>;
}

export interface SyncOutcomeInput {
  readonly accountId: string;
  readonly now: string;
  readonly cursor?: string | null;
  readonly providerRevision?: string | null;
}

export class SyncStateManager {
  private readonly states: ConnectorSyncStateRepository;
  readonly backoff: BackoffPolicy;

  constructor(options: SyncStateOptions) {
    this.states = options.states;
    this.backoff = { ...DEFAULT_BACKOFF, ...options.backoff };
  }

  state(accountId: string, now: string): ConnectorSyncState {
    return this.states.ensure(accountId, now);
  }

  /** Whether a sync may start now; a backoff window blocks it. */
  canSync(accountId: string, now: string): { allowed: boolean; retryAfterMs: number } {
    const state = this.states.ensure(accountId, now);
    if (state.backoffUntil === null) return { allowed: true, retryAfterMs: 0 };
    const until = Date.parse(state.backoffUntil);
    const at = Date.parse(now);
    if (!Number.isFinite(until) || !Number.isFinite(at) || until <= at) {
      return { allowed: true, retryAfterMs: 0 };
    }
    return { allowed: false, retryAfterMs: until - at };
  }

  /** Record success: cursor advances, failures reset, backoff clears. */
  recordSuccess(input: SyncOutcomeInput): ConnectorSyncState {
    const state = this.states.ensure(input.accountId, input.now);
    const next: ConnectorSyncState = {
      accountId: state.accountId,
      cursor: input.cursor !== undefined ? input.cursor : state.cursor,
      providerRevision: input.providerRevision !== undefined ? input.providerRevision : state.providerRevision,
      lastSuccessAt: input.now,
      failureCount: 0,
      backoffUntil: null,
      updatedAt: input.now,
    };
    this.states.upsert(next);
    return next;
  }

  /**
   * Record failure: the failure count grows and the backoff window extends
   * exponentially with deterministic jitter (±20% from the attempt number).
   */
  recordFailure(accountId: string, now: string, reason: string): ConnectorSyncState {
    const state = this.states.ensure(accountId, now);
    const failureCount = state.failureCount + 1;
    // Jitter the uncapped value, then cap: capping first would let jitter
    // pull a maxed-out delay back below the ceiling.
    const uncapped = this.backoff.baseMs * Math.pow(this.backoff.factor, failureCount - 1);
    const jitter = 1 + ((hash(`${accountId}:${failureCount}`) % 41) - 20) / 100;
    const delay = Math.min(this.backoff.maxMs, Math.round(uncapped * jitter));
    const next: ConnectorSyncState = {
      accountId: state.accountId,
      cursor: state.cursor,
      providerRevision: state.providerRevision,
      lastSuccessAt: state.lastSuccessAt,
      failureCount,
      backoffUntil: new Date(Date.parse(now) + delay).toISOString(),
      updatedAt: now,
    };
    this.states.upsert(next);
    void reason;
    return next;
  }

  /** Forget a connection's sync memory entirely (used on disconnect+purge). */
  forget(accountId: string): void {
    this.states.delete(accountId);
  }
}

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}
