/**
 * Exponential backoff with full/equal jitter and Retry-After override.
 * Pure policy functions + a stateful controller that drives the connection
 * state machine's `backoff` state. Follows the "Exponential Backoff and
 * Jitter" AWS architecture blog approach (full jitter default).
 */
import { Rng } from '../../../core/utils/rng.js';

/** Backoff policy parameters. */
export interface BackoffPolicy {
  /** Base delay (ms) for attempt 1. */
  baseMs: number;
  /** Multiplier per attempt (default 2). */
  factor?: number;
  /** Max delay cap (ms). */
  maxMs: number;
  /** Jitter strategy (default 'full'). */
  jitter?: 'full' | 'equal' | 'none';
}

/** Options that may override the computed delay. */
export interface BackoffOverride {
  /** Server-provided Retry-After (ms) — always wins when larger than computed. */
  retryAfterMs?: number;
}

/** Compute the raw (pre-jitter, pre-cap) delay for an attempt number. */
export function rawDelayMs(policy: BackoffPolicy, attempt: number): number {
  const factor = policy.factor ?? 2;
  const n = Math.max(1, Math.floor(attempt));
  return policy.baseMs * Math.pow(factor, n - 1);
}

/** Compute the jittered, capped delay for an attempt (0-based attempts OK). */
export function backoffDelayMs(policy: BackoffPolicy, attempt: number, rand: () => number = Math.random, override?: BackoffOverride): number {
  const capped = Math.min(policy.maxMs, rawDelayMs(policy, attempt));
  const jitter = policy.jitter ?? 'full';
  let delay: number;
  switch (jitter) {
    case 'full':
      delay = rand() * capped;
      break;
    case 'equal':
      delay = capped / 2 + (rand() * capped) / 2;
      break;
    case 'none':
      delay = capped;
      break;
  }
  if (override?.retryAfterMs !== undefined && override.retryAfterMs > delay) {
    // Servers that speak Retry-After know better; never go BELOW their ask,
    // even beyond our own cap (bounded callers can pre-clamp).
    delay = override.retryAfterMs;
  }
  return Math.max(0, Math.round(delay));
}

/**
 * BackoffController — tracks attempt count for one connector and computes
 * successive delays; `reset()` on successful connect.
 */
export class BackoffController {
  private attempt = 0;
  private readonly policy: BackoffPolicy;
  private readonly rand: () => number;

  constructor(policy: BackoffPolicy, rng?: Rng) {
    this.policy = policy;
    this.rand = rng ? () => rng.next() : Math.random;
  }

  /** Record a failed attempt; returns the delay to wait before retrying. */
  next(override?: BackoffOverride): number {
    this.attempt++;
    return backoffDelayMs(this.policy, this.attempt, this.rand, override);
  }

  /** Current attempt number (after failures). */
  attempts(): number {
    return this.attempt;
  }

  /** Reset after a successful connection. */
  reset(): void {
    this.attempt = 0;
  }

  /** The policy in use (for audit). */
  policySnapshot(): Required<BackoffPolicy> {
    return { baseMs: this.policy.baseMs, factor: this.policy.factor ?? 2, maxMs: this.policy.maxMs, jitter: this.policy.jitter ?? 'full' };
  }
}

/** Reference policies per transport type. */
export const DEFAULT_BACKOFF_POLICIES: Readonly<Record<'websocket' | 'long-poll' | 'webhook' | 'api', BackoffPolicy>> = {
  websocket: { baseMs: 500, maxMs: 60_000, jitter: 'full' },
  'long-poll': { baseMs: 1_000, maxMs: 120_000, jitter: 'equal' },
  webhook: { baseMs: 5_000, maxMs: 300_000, jitter: 'full' },
  api: { baseMs: 250, maxMs: 30_000, jitter: 'full' },
};
