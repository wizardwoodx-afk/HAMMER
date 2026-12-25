/**
 * Client-side rate limiting for rollout campaigns: token-bucket RPM (requests)
 * and TPM (tokens) buckets with AbortSignal-aware waiting. Keeps RolloutEngine
 * campaigns inside provider quotas without hard-failing on bursty group
 * sampling (GRPO issues G completions per prompt nearly simultaneously).
 */
import { RolloutError } from '../errors.js';

export interface RateLimiterConfig {
  /** Requests per minute; 0 disables the request bucket. */
  readonly requestsPerMinute: number;
  /** Tokens per minute; 0 disables the token bucket. */
  readonly tokensPerMinute: number;
  /** Bucket capacity in seconds (burst size = rate × window). Default 60s window. */
  readonly burstSeconds: number;
  /** Max time to wait for capacity before throwing (ms). */
  readonly maxWaitMs: number;
}

export const DEFAULT_RATE_LIMITER_CONFIG: RateLimiterConfig = {
  requestsPerMinute: 0,
  tokensPerMinute: 0,
  burstSeconds: 60,
  maxWaitMs: 120_000,
};

interface Bucket {
  /** Token capacity of the bucket. */
  readonly capacity: number;
  /** Refill rate in units per ms. */
  readonly refillPerMs: number;
  tokens: number;
  lastRefillAt: number;
}

export class RateLimiter {
  private readonly config: RateLimiterConfig;
  private readonly requestBucket?: Bucket;
  private readonly tokenBucket?: Bucket;

  constructor(config: Partial<RateLimiterConfig> = {}) {
    this.config = { ...DEFAULT_RATE_LIMITER_CONFIG, ...config };
    if (this.config.requestsPerMinute <= 0 && this.config.tokensPerMinute <= 0) {
      throw new RolloutError('RateLimiter requires a positive requestsPerMinute or tokensPerMinute');
    }
    if (this.config.requestsPerMinute > 0) {
      const capacity = (this.config.requestsPerMinute / 60) * this.config.burstSeconds;
      this.requestBucket = { capacity, refillPerMs: this.config.requestsPerMinute / 60_000, tokens: capacity, lastRefillAt: Date.now() };
    }
    if (this.config.tokensPerMinute > 0) {
      const capacity = (this.config.tokensPerMinute / 60) * this.config.burstSeconds;
      this.tokenBucket = { capacity, refillPerMs: this.config.tokensPerMinute / 60_000, tokens: capacity, lastRefillAt: Date.now() };
    }
  }

  private refill(bucket: Bucket, now: number): void {
    const elapsed = Math.max(0, now - bucket.lastRefillAt);
    bucket.tokens = Math.min(bucket.capacity, bucket.tokens + elapsed * bucket.refillPerMs);
    bucket.lastRefillAt = now;
  }

  /** Milliseconds until `units` fit in the bucket (0 = available now). */
  private waitMs(bucket: Bucket, units: number, now: number): number {
    if (bucket.tokens >= units) return 0;
    return Math.ceil((units - bucket.tokens) / bucket.refillPerMs);
  }

  /**
   * Acquires capacity for one model request of `estimatedTokens` tokens.
   * Resolves once both buckets admit the request; rejects with RolloutError
   * when the wait would exceed maxWaitMs or the signal aborts first.
   */
  async acquire(estimatedTokens: number, signal?: AbortSignal): Promise<void> {
    if (estimatedTokens < 0 || !Number.isFinite(estimatedTokens)) {
      throw new RolloutError(`invalid token estimate: ${estimatedTokens}`);
    }
    const deadline = Date.now() + this.config.maxWaitMs;
    // Loop: both buckets must admit simultaneously; recomputed each round to
    // account for concurrent acquirers refilling/stealing capacity.
    for (;;) {
      if (signal?.aborted) throw new RolloutError('rate-limiter acquire aborted');
      const now = Date.now();
      if (now > deadline) {
        throw new RolloutError(`rate limiter waited > ${this.config.maxWaitMs}ms without capacity`);
      }
      if (this.requestBucket) this.refill(this.requestBucket, now);
      if (this.tokenBucket) this.refill(this.tokenBucket, now);
      const requestWait = this.requestBucket ? this.waitMs(this.requestBucket, 1, now) : 0;
      const tokenWait = this.tokenBucket ? this.waitMs(this.tokenBucket, estimatedTokens, now) : 0;
      const need = Math.max(requestWait, tokenWait);
      if (need <= 0) {
        if (this.requestBucket) this.requestBucket.tokens -= 1;
        if (this.tokenBucket) this.tokenBucket.tokens -= estimatedTokens;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        // Clamp to the deadline: `need` can be astronomically large (tiny refill
        // rate × big request) and setTimeout overflows past 2^31−1 ms.
        const waitMs = Math.max(0, Math.min(need, deadline - now));
        const timer = setTimeout(resolve, waitMs);
        const onAbort = (): void => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(new RolloutError('rate-limiter acquire aborted'));
        };
        if (signal) {
          if (signal.aborted) return onAbort();
          signal.addEventListener('abort', onAbort, { once: true });
        }
        // Drop the abort listener once this bounded wait is over; same clamp.
        setTimeout(() => signal?.removeEventListener('abort', onAbort), Math.min(waitMs + 1, 2 ** 31 - 1));
      });
    }
  }

  /** Non-blocking probe: could a request of this size start immediately? */
  tryAcquire(estimatedTokens: number): boolean {
    const now = Date.now();
    if (this.requestBucket) this.refill(this.requestBucket, now);
    if (this.tokenBucket) this.refill(this.tokenBucket, now);
    const ok = (this.requestBucket === undefined || this.requestBucket.tokens >= 1)
      && (this.tokenBucket === undefined || this.tokenBucket.tokens >= estimatedTokens);
    if (ok) {
      if (this.requestBucket) this.requestBucket.tokens -= 1;
      if (this.tokenBucket) this.tokenBucket.tokens -= estimatedTokens;
    }
    return ok;
  }

  /** Current capacity snapshot (telemetry for the campaign report). */
  snapshot(): { requestTokens?: number; requestCapacity?: number; tokenUnits?: number; tokenCapacity?: number } {
    const now = Date.now();
    if (this.requestBucket) this.refill(this.requestBucket, now);
    if (this.tokenBucket) this.refill(this.tokenBucket, now);
    return {
      requestTokens: this.requestBucket?.tokens,
      requestCapacity: this.requestBucket?.capacity,
      tokenUnits: this.tokenBucket?.tokens,
      tokenCapacity: this.tokenBucket?.capacity,
    };
  }
}

/**
 * Wraps an async factory with the limiter: every invocation acquires
 * `estimateTokens` capacity first. The limiter sees the call as one request.
 */
export async function withRateLimit<T>(
  limiter: RateLimiter | undefined,
  estimatedTokens: number,
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (limiter === undefined) return fn();
  await limiter.acquire(estimatedTokens, signal);
  return fn();
}
