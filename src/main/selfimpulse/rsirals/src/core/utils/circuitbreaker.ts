/**
 * Circuit breaker for flaky dependencies (model clients, MCP servers).
 * CLOSED → OPEN after `failureThreshold` consecutive failures; half-open
 * probes recover after `resetTimeoutMs`. Standard breaker state machine.
 */
import { getClock, type Clock } from './clock.js';

/** Breaker states. */
export type BreakerState = 'closed' | 'open' | 'half-open';

/** Breaker options. */
export interface BreakerOptions {
  /** Consecutive failures before opening (default 5). */
  failureThreshold?: number;
  /** Open duration before allowing a probe (default 10_000 ms). */
  resetTimeoutMs?: number;
  /** Consecutive successes in half-open to close (default 2). */
  halfOpenSuccesses?: number;
  /** Injectable clock. */
  clock?: Clock;
  /** Called on every state transition. */
  onStateChange?: (from: BreakerState, to: BreakerState) => void;
}

/** Record of one probe outcome (for telemetry). */
export interface BreakerAttempt {
  state: BreakerState;
  ok: boolean;
  durationMs: number;
  at: number;
}

/**
 * Typed circuit breaker wrapping async callables.
 */
export class CircuitBreaker {
  private state: BreakerState = 'closed';
  private consecutiveFailures = 0;
  private halfOpenSuccesses = 0;
  private openedAt = 0;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly halfOpenTarget: number;
  private readonly clock: Clock;
  private readonly history: BreakerAttempt[] = [];

  constructor(private readonly name: string, opts: BreakerOptions = {}) {
    this.failureThreshold = opts.failureThreshold ?? 5;
    this.resetTimeoutMs = opts.resetTimeoutMs ?? 10_000;
    this.halfOpenTarget = opts.halfOpenSuccesses ?? 2;
    this.clock = opts.clock ?? getClock();
    if (opts.onStateChange) this.onStateChange = opts.onStateChange;
  }

  private onStateChange?: (from: BreakerState, to: BreakerState) => void;

  /** Current breaker state. */
  get currentState(): BreakerState {
    return this.state;
  }

  /** Consecutive failures recorded. */
  get failures(): number {
    return this.consecutiveFailures;
  }

  /** True when calls would be rejected immediately. */
  get isOpen(): boolean {
    return this.state === 'open' && !this.probeDue();
  }

  /** Recent attempts (bounded, oldest dropped at 100). */
  attempts(): readonly BreakerAttempt[] {
    return this.history;
  }

  private probeDue(): boolean {
    return this.clock.now() - this.openedAt >= this.resetTimeoutMs;
  }

  private transition(to: BreakerState): void {
    if (this.state === to) return;
    const from = this.state;
    this.state = to;
    this.onStateChange?.(from, to);
  }

  /**
   * Run `fn` under breaker control. Throws the original error after recording
   * a failure; when open, throws immediately with a descriptive Error.
   */
  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.state === 'open') {
      if (!this.probeDue()) {
        throw new Error(`circuit breaker '${this.name}' is open (retry in ${Math.max(0, this.resetTimeoutMs - (this.clock.now() - this.openedAt))}ms)`);
      }
      this.transition('half-open');
      this.halfOpenSuccesses = 0;
    }
    const startedAt = this.clock.monotonic();
    const now = this.clock.now();
    try {
      const value = await fn();
      this.record({ state: this.state, ok: true, durationMs: this.clock.monotonic() - startedAt, at: now });
      this.onSuccess();
      return value;
    } catch (e) {
      this.record({ state: this.state, ok: false, durationMs: this.clock.monotonic() - startedAt, at: now });
      this.onFailure();
      throw e;
    }
  }

  private record(a: BreakerAttempt): void {
    this.history.push(a);
    if (this.history.length > 100) this.history.splice(0, this.history.length - 100);
  }

  private onSuccess(): void {
    if (this.state === 'half-open') {
      this.halfOpenSuccesses++;
      if (this.halfOpenSuccesses >= this.halfOpenTarget) {
        this.consecutiveFailures = 0;
        this.transition('closed');
      }
      return;
    }
    this.consecutiveFailures = 0;
  }

  private onFailure(): void {
    if (this.state === 'half-open') {
      this.openedAt = this.clock.now();
      this.transition('open');
      return;
    }
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openedAt = this.clock.now();
      this.transition('open');
    }
  }

  /** Manually reset to closed (e.g. operator override). */
  reset(): void {
    this.consecutiveFailures = 0;
    this.halfOpenSuccesses = 0;
    this.transition('closed');
  }
}
