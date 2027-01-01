/**
 * Rate-limited outbound queue: 429 handling with bucket-aware pausing,
 * priority scheduling (outbound user messages > background sync), burst
 * smoothing via a local token bucket (core utils) so we never hammer a
 * platform even when it would allow it, and single-flight 429 recovery.
 */
import { TokenBucket } from '../../../core/utils/rateLimit.js';
import { CancelledError } from '../../../core/errors/index.js';
import { ConnectorRateLimitError } from '../errors/index.js';
import type { RateLimitEvent } from '../schemas/events.js';
import { RateLimitModel } from './model.js';

/** Queue priorities: lower numbers run first. */
export type QueuePriority = 0 | 1 | 2;
export const PRIORITY = {
  /** User-visible outbound messages (chat replies) — highest. */
  userMessage: 0 as QueuePriority,
  /** Interactive reads triggered by the agent. */
  interactive: 1 as QueuePriority,
  /** Background sync / history backfill — lowest. */
  background: 2 as QueuePriority,
} as const;

/** A queued outbound call. */
export interface QueuedCall<T> {
  fn: () => Promise<T>;
  priority: QueuePriority;
  bucket: string;
  signal?: AbortSignal;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  enqueuedAt: number;
}

/** Limiter options. */
export interface RateLimitQueueOptions {
  platform: string;
  clock: { now(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> };
  /** Sustained calls/second allowed locally (burst smoothing; default 10). */
  callsPerSecond?: number;
  /** Burst capacity above the sustained rate (default 2× rate). */
  burst?: number;
  /** Callback for rate-limit events (audit/telemetry). */
  onRateLimit?: (event: RateLimitEvent) => void;
}

/** Queue stats for health. */
export interface QueueStats {
  queued: number;
  inflight: number;
  completed: number;
  failed: number;
  rateLimitedCount: number;
  blockedForMs: number;
}

/**
 * RateLimitQueue — serializes outbound calls with:
 * 1. local token-bucket smoothing (bursts allowed, sustained rate capped),
 * 2. bucket-aware admission from the RateLimitModel (no call when the
 *    platform told us the bucket is empty),
 * 3. priority ordering (user messages first),
 * 4. 429 handling: the failing call is retried (with its queue position
 *    preserved for priority-0) after the server-provided wait.
 */
export class RateLimitQueue {
  private readonly model: RateLimitModel;
  private readonly bucket: TokenBucket;
  private readonly queue: QueuedCall<never>[] = [];
  private inflight = 0;
  private completed = 0;
  private failed = 0;
  private rateLimitedCount = 0;
  private draining = false;
  private readonly platform: string;
  private readonly clock: RateLimitQueueOptions['clock'];
  private readonly onRateLimit?: (event: RateLimitEvent) => void;

  constructor(opts: RateLimitQueueOptions) {
    this.platform = opts.platform;
    this.clock = opts.clock;
    this.onRateLimit = opts.onRateLimit;
    const rate = opts.callsPerSecond ?? 10;
    this.bucket = new TokenBucket({ ratePerSecond: rate, burst: opts.burst ?? rate * 2, now: () => this.clock.now() });
    // wrap the clock method (passing it detached would lose its receiver)
    this.model = new RateLimitModel(opts.platform, () => this.clock.now());
  }

  /** The underlying model (callers fold response headers into it). */
  get limits(): RateLimitModel {
    return this.model;
  }

  /** Enqueue a call; resolves with its result (respects priority order). */
  submit<T>(fn: () => Promise<T>, opts: { priority?: QueuePriority; bucket?: string; signal?: AbortSignal } = {}): Promise<T> {
    const priority = opts.priority ?? PRIORITY.interactive;
    const bucket = opts.bucket ?? 'default';
    const signal = opts.signal;
    return new Promise<T>((resolve, reject) => {
      const entry: QueuedCall<never> = {
        fn: fn as () => Promise<never>,
        priority,
        bucket,
        signal,
        resolve: resolve as (value: never) => void,
        reject: reject as (err: unknown) => void,
        enqueuedAt: this.clock.now(),
      };
      this.insertByPriority(entry);
      void this.drain();
    });
  }

  /** Insert keeping the queue priority-sorted (stable within a priority). */
  private insertByPriority(entry: QueuedCall<never>): void {
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1]!.priority > entry.priority) {
      i--;
    }
    this.queue.splice(i, 0, entry);
  }

  /** Drain loop: admit → throttle → execute (serialized); stops on empty queue. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const entry = this.nextAdmissible();
        if (!entry) {
          // nothing runnable now: wait for a bucket reset or a new token
          const blockMs = this.model.blockedForMs();
          const waitMs = blockMs > 0 ? Math.min(blockMs, 250) : 5;
          await this.clock.sleep(waitMs);
          continue;
        }
        if (entry.signal?.aborted) {
          this.remove(entry);
          entry.reject(new CancelledError('queued call cancelled'));
          continue;
        }
        this.remove(entry);
        this.inflight++;
        this.bucket.tryTake(1);
        this.model.registerHit(entry.bucket);
        try {
          const result = await entry.fn();
          this.completed++;
          entry.resolve(result as never);
        } catch (e) {
          if (e instanceof ConnectorRateLimitError) {
            this.rateLimitedCount++;
            this.onRateLimit?.({
              type: 'ratelimit.hit',
              platform: this.platform,
              bucket: e.bucket ?? null,
              global: e.global,
              retryAfterMs: e.retryAfterMs > 0 ? e.retryAfterMs : null,
              at: this.clock.now(),
            });
            const waitMs = Math.max(1, e.retryAfterMs);
            await this.clock.sleep(waitMs);
            // priority-0 (user) calls are retried in place; others requeue at the back of their tier
            if (entry.priority === PRIORITY.userMessage) {
              this.insertByPriority({ ...entry, enqueuedAt: this.clock.now() });
            } else {
              this.queue.push(entry);
            }
          } else {
            this.failed++;
            entry.reject(e);
          }
        } finally {
          this.inflight--;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  /** Next entry admissible right now (top of queue not blocked by buckets/tokens). */
  private nextAdmissible(): QueuedCall<never> | null {
    for (const entry of this.queue) {
      if (entry.signal?.aborted) return entry; // let the loop reject it
      const admission = this.model.check(entry.bucket, this.clock.now());
      if (admission.allowed && this.bucket.available() >= 1) {
        return entry;
      }
      // keep scanning: a lower-priority bucket may be free while the top one is blocked
    }
    return null;
  }

  private remove(entry: QueuedCall<never>): void {
    const i = this.queue.indexOf(entry);
    if (i >= 0) this.queue.splice(i, 1);
  }

  /** Stats snapshot. */
  stats(): QueueStats {
    return {
      queued: this.queue.length,
      inflight: this.inflight,
      completed: this.completed,
      failed: this.failed,
      rateLimitedCount: this.rateLimitedCount,
      blockedForMs: this.model.blockedForMs(),
    };
  }
}
