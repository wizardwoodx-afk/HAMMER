// Deterministic rate-limit primitives with an injected clock.
//
// The token bucket allows bounded bursts with fractional refill; the sliding
// window counter enforces an exact "N per window" limit. Both are pure state
// machines and own no timers or network calls.

import type { Millis } from './types';

export class TokenBucket {
  private tokens: number;
  private lastRefill: Millis;

  constructor(
    readonly capacity: number,
    readonly refillPerSec: number,
    private readonly clock: () => Millis = Date.now,
  ) {
    if (!Number.isFinite(capacity) || capacity < 1) {
      throw new Error('capacity must be >= 1');
    }
    if (!Number.isFinite(refillPerSec) || refillPerSec <= 0) {
      throw new Error('refillPerSec must be > 0');
    }
    this.tokens = capacity;
    this.lastRefill = clock();
  }

  private refill(now: Millis): void {
    const elapsed = Math.max(0, now - this.lastRefill);
    if (elapsed === 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + (elapsed / 1_000) * this.refillPerSec);
    this.lastRefill = now;
  }

  available(): number {
    this.refill(this.clock());
    return this.tokens;
  }

  tryTake(n = 1): boolean {
    if (!Number.isFinite(n) || n < 1) throw new Error('n must be >= 1');
    this.refill(this.clock());
    if (this.tokens >= n) {
      this.tokens -= n;
      return true;
    }
    return false;
  }

  peek(): { readonly tokens: number; readonly msUntilFull: number } {
    this.refill(this.clock());
    const deficit = Math.max(0, this.capacity - this.tokens);
    return {
      tokens: this.tokens,
      msUntilFull: Math.ceil((deficit / this.refillPerSec) * 1_000),
    };
  }

  /** Milliseconds until one whole token exists (0 when one is available). */
  msUntilNextToken(): number {
    const available = this.available();
    if (available >= 1) return 0;
    return Math.ceil(((1 - available) / this.refillPerSec) * 1_000);
  }

  reset(): void {
    this.tokens = this.capacity;
    this.lastRefill = this.clock();
  }
}

/** Exact sliding-window counter: each hit keeps its own timestamp. */
export class SlidingWindowCounter {
  private hits: Millis[] = [];

  constructor(
    readonly windowMs: number,
    readonly max: number,
    private readonly clock: () => Millis = Date.now,
  ) {
    if (!Number.isFinite(windowMs) || windowMs <= 0) throw new Error('windowMs must be > 0');
    if (!Number.isFinite(max) || max < 1) throw new Error('max must be >= 1');
  }

  private prune(now: Millis): void {
    const cutoff = now - this.windowMs;
    while (this.hits.length > 0 && (this.hits[0] as Millis) <= cutoff) this.hits.shift();
  }

  /** Register a hit when allowed; rejected hits are not counted. */
  hit(now: Millis = this.clock()): boolean {
    this.prune(now);
    if (this.hits.length >= this.max) return false;
    this.hits.push(now);
    return true;
  }

  currentCount(now: Millis = this.clock()): number {
    this.prune(now);
    return this.hits.length;
  }

  /** When the next hit will be allowed, or null when not blocked. */
  resetUntil(now: Millis = this.clock()): Millis | null {
    this.prune(now);
    if (this.hits.length < this.max) return null;
    const oldest = this.hits[0];
    return oldest === undefined ? null : oldest + this.windowMs;
  }

  reset(): void {
    this.hits = [];
  }
}
