/**
 * Circuit breaker wrapper for ModelClients: stops hammering a failing
 * provider (closed → open → half-open probe). The router can subscribe to
 * `isOpen()` and drop the client from its chain while tripped.
 */
import type { CompletionOptions, CompletionResult, ModelClient, ModelMessage } from '../../core/agent/ports.js';
import { ModelClientError } from '../../core/errors/index.js';

export type BreakerState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  wrapped: ModelClient;
  /** Failures before opening (default 3). */
  threshold?: number;
  /** Open-state duration before a half-open probe (default 30s). */
  cooldownMs?: number;
  /** Successful half-open probes required to close (default 1). */
  probeSuccesses?: number;
  /** Clock injection for tests. */
  now?: () => number;
}

/**
 * CircuitBreakerClient implements ModelClient by delegating to `wrapped`
 * with failure counting. While open, calls fail fast with a typed
 * ModelClientError (retryable=false).
 */
export class CircuitBreakerClient implements ModelClient {
  readonly id: string;
  readonly model: string;
  readonly providerName: string;
  private state: BreakerState = 'closed';
  private failures = 0;
  private probeSuccesses = 0;
  private openedAt = 0;
  private readonly wrapped: ModelClient;
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly requiredProbes: number;
  private readonly now: () => number;

  constructor(opts: CircuitBreakerOptions) {
    this.wrapped = opts.wrapped;
    this.id = opts.wrapped.id;
    this.model = opts.wrapped.model;
    const withProvider = opts.wrapped as { providerName?: string };
    this.providerName = typeof withProvider.providerName === 'string' ? withProvider.providerName : 'unknown';
    this.threshold = opts.threshold ?? 3;
    this.cooldownMs = opts.cooldownMs ?? 30_000;
    this.requiredProbes = opts.probeSuccesses ?? 1;
    this.now = opts.now ?? Date.now;
  }

  /** Current breaker state. */
  getState(): BreakerState {
    return this.state;
  }

  /** Consecutive failure count since last close. */
  getFailureCount(): number {
    return this.failures;
  }

  /** True when the breaker is tripped open (router exclusion signal). */
  isOpen(): boolean {
    this.transitionOnStart();
    return this.state === 'open';
  }

  /** Force-reset the breaker (ops action after manual intervention). */
  reset(): void {
    this.state = 'closed';
    this.failures = 0;
    this.probeSuccesses = 0;
    this.openedAt = 0;
  }

  private transitionOnStart(): void {
    if (this.state === 'open' && this.now() - this.openedAt >= this.cooldownMs) {
      this.state = 'half-open';
    }
  }

  private recordFailure(): void {
    if (this.state === 'half-open') {
      this.state = 'open';
      this.openedAt = this.now();
      this.probeSuccesses = 0;
      return;
    }
    this.failures++;
    if (this.failures >= this.threshold) {
      this.state = 'open';
      this.openedAt = this.now();
    }
  }

  private recordSuccess(): void {
    if (this.state === 'half-open') {
      this.probeSuccesses++;
      if (this.probeSuccesses >= this.requiredProbes) {
        this.state = 'closed';
        this.failures = 0;
        this.probeSuccesses = 0;
      }
      return;
    }
    this.failures = 0;
  }

  async complete(messages: ModelMessage[], options?: CompletionOptions): Promise<CompletionResult> {
    this.transitionOnStart();
    if (this.state === 'open') {
      throw new ModelClientError(
        `circuit open for client '${this.id}' (cooling down)`,
        { details: { clientId: this.id, state: this.state }, retryable: false },
      );
    }
    try {
      const res = await this.wrapped.complete(messages, options);
      this.recordSuccess();
      return res;
    } catch (e) {
      // aborts are not provider failures
      const aborted = e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');
      if (!aborted) this.recordFailure();
      throw e;
    }
  }

  async countTokens(text: string): Promise<number> {
    return this.wrapped.countTokens(text);
  }

  async health(): Promise<{ ok: boolean; detail?: string }> {
    const base = await this.wrapped.health();
    if (this.state !== 'closed') {
      return { ok: false, detail: `circuit ${this.state}; upstream: ${base.detail ?? 'ok'}` };
    }
    return base;
  }
}
