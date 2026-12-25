/**
 * Rate limiters: token bucket (bursty, model-client friendly) and fixed
 * window counter (cheap, per-provider quota accounting).
 */

export interface TokenBucketOptions {
  /** Sustained rate in tokens/second. */
  ratePerSecond: number;
  /** Max burst size (default = ratePerSecond). */
  burst?: number;
  /** Clock injection for tests. */
  now?: () => number;
}

export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly rate: number;
  private readonly capacity: number;
  private readonly now: () => number;

  constructor(opts: TokenBucketOptions) {
    this.rate = opts.ratePerSecond;
    this.capacity = opts.burst ?? opts.ratePerSecond;
    if (this.capacity <= 0 || this.rate <= 0) throw new RangeError('rate and burst must be > 0');
    this.now = opts.now ?? Date.now;
    this.tokens = this.capacity;
    this.lastRefill = this.now();
  }

  /** Available tokens right now (refills lazily). */
  available(): number {
    this.refill();
    return this.tokens;
  }

  /** Try to take `n` tokens without waiting. */
  tryTake(n = 1): boolean {
    this.refill();
    if (this.tokens >= n) {
      this.tokens -= n;
      return true;
    }
    return false;
  }

  /** Wait until `n` tokens are available (poll-based, cancellable). */
  async take(n = 1, signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      if (this.tryTake(n)) return;
      const deficit = n - this.tokens;
      const waitMs = Math.max(1, Math.ceil((deficit / this.rate) * 1000));
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(waitMs, 250)));
    }
  }

  private refill(): void {
    const t = this.now();
    const elapsed = (t - this.lastRefill) / 1000;
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.rate);
      this.lastRefill = t;
    }
  }
}

export interface FixedWindowOptions {
  /** Requests allowed per window. */
  limit: number;
  /** Window length in ms (default 60_000). */
  windowMs?: number;
  now?: () => number;
}

export class FixedWindowLimiter {
  private count = 0;
  private windowStart: number;
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(opts: FixedWindowOptions) {
    this.limit = opts.limit;
    this.windowMs = opts.windowMs ?? 60_000;
    this.now = opts.now ?? Date.now;
    this.windowStart = this.now();
  }

  tryAcquire(): boolean {
    this.roll();
    if (this.count >= this.limit) return false;
    this.count++;
    return true;
  }

  /** ms until the next slot frees up (0 if immediately available). */
  retryAfterMs(): number {
    this.roll();
    return this.count >= this.limit ? Math.max(0, this.windowStart + this.windowMs - this.now()) : 0;
  }

  private roll(): void {
    const t = this.now();
    if (t - this.windowStart >= this.windowMs) {
      this.windowStart = t;
      this.count = 0;
    }
  }
}
