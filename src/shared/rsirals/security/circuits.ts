/**
 * src/security/circuits.ts — Per model/tool circuit breakers (§13 row 8, §14).
 *
 * Threat (§13 row 8): runaway cost or recursion against one failing
 * dependency. Defence: a circuit breaker PER KEY (every model id and
 * every tool id gets its own breaker), plus approved fallbacks so a
 * tripped breaker degrades to a pre-approved alternate instead of
 * hammering a dying dependency.
 *
 * ── The state machine ───────────────────────────────────────────────────
 *
 *   closed ──N failures in the window──▶ open
 *   open ──cooldown elapsed──▶ half_open (ONE probe allowed)
 *   half_open ──probe succeeds──▶ closed
 *   half_open ──probe fails──▶ open (fresh cooldown, failure window reset)
 *
 *   * N (failureThreshold) defaults to 5; the window defaults to 60s;
 *     the cooldown defaults to 30s. All three are configurable.
 *   * `tripCircuit` force-opens a breaker immediately (the kill-switch
 *     path — e.g. an operator or the budget monitor trips it by hand).
 *   * Failures older than the window expire: five failures spread over
 *     an hour with the default window do NOT trip anything.
 *   * Successes do not erase failures inside the window (counters count
 *     failures, not attempts) — but a successful HALF-OPEN probe closes
 *     the breaker and clears the window.
 *   * While half-open, exactly ONE probe may run; further callers get
 *     `false` from `tryProbe` and must wait for the probe to settle.
 *
 * All time comes from the injected `RsClock` — never `Date.now()`.
 */

import type { RsClock } from '../types';

/** Circuit breaker states (the SecurityService surface). */
export type CircuitStatus = 'closed' | 'open' | 'half_open';

/** Tunables; every field optional, defaults are the spec's starting points. */
export interface CircuitBreakerOptions {
  /** Failures inside the window before the breaker opens. Default 5. */
  readonly failureThreshold?: number;
  /** The failure-counting window. Default 60_000 ms. */
  readonly windowMs?: number;
  /** How long an open breaker cools before the single probe. Default 30_000 ms. */
  readonly cooldownMs?: number;
}

/** Resolved configuration. */
export interface CircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly windowMs: number;
  readonly cooldownMs: number;
}

/** The defaults (§14 starting points). */
export const DEFAULT_CIRCUIT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  windowMs: 60_000,
  cooldownMs: 30_000,
};

/** Live facts about one breaker (for metrics and operator screens). */
export interface CircuitStats {
  readonly key: string;
  readonly state: CircuitStatus;
  readonly failures_in_window: number;
  readonly opened_at: string | null;
  readonly last_reason: string | null;
  readonly probe_in_flight: boolean;
}

/** One breaker for one key (model id or tool id). */
export class CircuitBreaker {
  private readonly clock: RsClock;
  private readonly config: CircuitBreakerConfig;
  private status: CircuitStatus = 'closed';
  private failureTimes: number[] = [];
  private openedAt: number | null = null;
  private lastReason: string | null = null;
  private probeInFlight = false;

  constructor(clock: RsClock, options?: CircuitBreakerOptions) {
    this.clock = clock;
    this.config = {
      failureThreshold: options?.failureThreshold ?? DEFAULT_CIRCUIT_CONFIG.failureThreshold,
      windowMs: options?.windowMs ?? DEFAULT_CIRCUIT_CONFIG.windowMs,
      cooldownMs: options?.cooldownMs ?? DEFAULT_CIRCUIT_CONFIG.cooldownMs,
    };
  }

  /** Effective state, computing the half-open transition lazily. */
  state(): CircuitStatus {
    if (this.status === 'open' && this.openedAt !== null) {
      const elapsed = this.clock.rawMs() - this.openedAt;
      if (elapsed >= this.config.cooldownMs) {
        return 'half_open';
      }
    }
    return this.status;
  }

  /** Drop failures older than the window. */
  private prune(now: number): void {
    this.failureTimes = this.failureTimes.filter((t) => now - t < this.config.windowMs);
  }

  /** Force the breaker open immediately (the kill-switch path). */
  trip(reason: string): void {
    const now = this.clock.rawMs();
    this.status = 'open';
    this.openedAt = now;
    this.lastReason = reason;
    this.failureTimes = [];
    this.probeInFlight = false;
  }

  /**
   * Record one failure. In closed state it counts toward the window and
   * trips at the threshold; in half-open state it re-trips (the probe
   * failed); in open state (still cooling) it is a no-op.
   */
  recordFailure(reason: string): void {
    const state = this.state();
    if (state === 'half_open') {
      this.trip(`half-open probe failed: ${reason}`);
      return;
    }
    if (state === 'open') {
      return;
    }
    const now = this.clock.rawMs();
    this.prune(now);
    this.failureTimes.push(now);
    this.lastReason = reason;
    if (this.failureTimes.length >= this.config.failureThreshold) {
      this.trip(reason);
    }
  }

  /**
   * Record one success. A successful half-open probe closes the breaker
   * and clears the window; in closed state successes do not erase
   * in-window failures (the breaker counts failures, not attempts).
   */
  recordSuccess(): void {
    const state = this.state();
    if (state === 'half_open') {
      this.status = 'closed';
      this.openedAt = null;
      this.failureTimes = [];
      this.probeInFlight = false;
    }
  }

  /**
   * May this caller run a request against the dependency right now?
   * closed → yes; half-open → yes for the FIRST caller only (the one
   * probe); open → no.
   */
  tryProbe(): boolean {
    const state = this.state();
    if (state === 'closed') {
      return true;
    }
    if (state === 'half_open') {
      if (this.probeInFlight) {
        return false;
      }
      this.probeInFlight = true;
      return true;
    }
    return false;
  }

  /** Live facts (metrics + operator screens). */
  stats(key: string): CircuitStats {
    const now = this.clock.rawMs();
    this.prune(now);
    return {
      key,
      state: this.state(),
      failures_in_window: this.failureTimes.length,
      opened_at: this.openedAt === null ? null : new Date(this.openedAt).toISOString(),
      last_reason: this.lastReason,
      probe_in_flight: this.probeInFlight,
    };
  }
}

/** Where a call should be routed given breaker states + approved fallbacks. */
export interface CircuitRouting {
  /** The key to actually call. */
  readonly target: string;
  /** The originally requested key, when a fallback is being used. */
  readonly fallback_for: string | null;
  /** True when the original key is open with no approved fallback. */
  readonly blocked: boolean;
}

/**
 * The per-key breaker registry: one breaker per model id / tool id,
 * with operator-approved fallback routing (§14: "circuit breakers per
 * model and tool, with approved fallbacks").
 */
export class CircuitBreakerRegistry {
  private readonly clock: RsClock;
  private readonly config: CircuitBreakerConfig;
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly fallbacks = new Map<string, string>();

  constructor(deps: { readonly clock: RsClock } & CircuitBreakerOptions) {
    this.clock = deps.clock;
    this.config = {
      failureThreshold: deps.failureThreshold ?? DEFAULT_CIRCUIT_CONFIG.failureThreshold,
      windowMs: deps.windowMs ?? DEFAULT_CIRCUIT_CONFIG.windowMs,
      cooldownMs: deps.cooldownMs ?? DEFAULT_CIRCUIT_CONFIG.cooldownMs,
    };
  }

  /** The (lazily created) breaker for one key. */
  breaker(key: string): CircuitBreaker {
    let breaker = this.breakers.get(key);
    if (breaker === undefined) {
      breaker = new CircuitBreaker(this.clock, this.config);
      this.breakers.set(key, breaker);
    }
    return breaker;
  }

  /** Register an APPROVED fallback for a key (container wiring, reviewed). */
  registerFallback(key: string, fallbackKey: string): void {
    if (key === fallbackKey) {
      throw new Error(`circuits: fallback for "${key}" must differ from the key`);
    }
    this.fallbacks.set(key, fallbackKey);
  }

  /** The approved fallback for a key, if any. */
  fallbackFor(key: string): string | null {
    return this.fallbacks.get(key) ?? null;
  }

  /** Record a successful call against a key. */
  recordSuccess(key: string): void {
    this.breaker(key).recordSuccess();
  }

  /** Record a failed call against a key (counts toward tripping). */
  recordFailure(key: string, reason: string): void {
    this.breaker(key).recordFailure(reason);
  }

  /** Force a key's breaker open (kill-switch path). */
  tripCircuit(key: string, reason: string): void {
    this.breaker(key).trip(reason);
  }

  /** The key's effective state. */
  circuitState(key: string): CircuitStatus {
    return this.breaker(key).state();
  }

  /** May a call run against the key right now (probe semantics)? */
  tryProbe(key: string): boolean {
    return this.breaker(key).tryProbe();
  }

  /**
   * Route a call: closed → the key itself; half-open → the key (the
   * probe); open → the APPROVED fallback if one is registered, else
   * blocked. Fallbacks are never used silently: `fallback_for` says
   * which key degraded.
   */
  resolveTarget(key: string): CircuitRouting {
    const state = this.circuitState(key);
    if (state === 'open') {
      const fallback = this.fallbackFor(key);
      if (fallback !== null) {
        return { target: fallback, fallback_for: key, blocked: false };
      }
      return { target: key, fallback_for: null, blocked: true };
    }
    return { target: key, fallback_for: null, blocked: false };
  }

  /** Stats for one key. */
  stats(key: string): CircuitStats {
    return this.breaker(key).stats(key);
  }

  /** All keys with live breakers, in creation order (deterministic). */
  keys(): readonly string[] {
    return [...this.breakers.keys()];
  }
}

/** Create a registry (the container and the tests use this). */
export function createCircuitRegistry(deps: { readonly clock: RsClock } & CircuitBreakerOptions): CircuitBreakerRegistry {
  return new CircuitBreakerRegistry(deps);
}
