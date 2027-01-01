/**
 * shared/core/clock.ts — The platform clock.
 *
 * Sim time by default: the promotion gate and holdout epochs need
 * controlled, advanceable time. Wall clock variant for production.
 */

import type { Iso8601, RsClock } from '../types';

/** Deterministic sim clock. */
export class RsSimClock implements RsClock {
  private currentMs: number;

  constructor(options?: { readonly startAt?: Iso8601 }) {
    const start = options?.startAt ? new Date(options.startAt).getTime() : Date.UTC(2026, 0, 5, 8, 0, 0);
    this.currentMs = start;
  }

  now(): Iso8601 {
    return new Date(this.currentMs).toISOString();
  }

  rawMs(): number {
    return this.currentMs;
  }

  advanceMs(ms: number): void {
    this.currentMs += ms;
  }

  minutesSince(iso: Iso8601): number {
    return Math.max(0, Math.round((this.currentMs - new Date(iso).getTime()) / 60_000));
  }
}

/** Wall clock (production). */
export class RsWallClock implements RsClock {
  now(): Iso8601 {
    return new Date().toISOString();
  }

  rawMs(): number {
    return Date.now();
  }

  advanceMs(): void {
    // Wall clocks cannot be advanced.
  }

  minutesSince(iso: Iso8601): number {
    return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  }
}
