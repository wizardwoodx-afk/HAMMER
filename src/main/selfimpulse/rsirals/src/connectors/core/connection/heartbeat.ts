/**
 * Heartbeat / keepalive: interval pings with jitter, pong tracking, staleness
 * detection, and recovery callbacks so the connection state machine can mark
 * the transport degraded when the server stops responding.
 */
import { Rng } from '../../../core/utils/rng.js';
import type { TransportClock } from './transports.js';

/** Heartbeat options. */
export interface HeartbeatOptions {
  platform: string;
  clock: TransportClock;
  /** Sends a ping (must not throw; return false to signal send failure). */
  ping: () => boolean;
  /** Base interval between pings (ms, default 30_000). */
  intervalMs?: number;
  /** Jitter fraction of the interval (default 0.1 → ±10%). */
  jitterFraction?: number;
  /** Mark stale after this long without a pong (ms, default 3× interval). */
  staleAfterMs?: number;
  /** Called when the connection becomes stale or recovers. */
  onStaleChange?: (stale: boolean, lastPongAt: number | null) => void;
  rng?: Rng;
  signal?: AbortSignal;
}

/**
 * HeartbeatKeeper — keeps a transport warm.
 * `start()` runs the loop; `recordPong()` is called on every pong-bearing
 * frame. Staleness flips at most once per state change.
 */
export class HeartbeatKeeper {
  private readonly opts: Required<Pick<HeartbeatOptions, 'intervalMs' | 'jitterFraction' | 'staleAfterMs'>> &
    Omit<HeartbeatOptions, 'intervalMs' | 'jitterFraction' | 'staleAfterMs'>;
  private stopped = false;
  private stale = false;
  private lastPongAt: number | null = null;
  private lastPingAt: number | null = null;
  private startedAt: number | null = null;
  private sentPings = 0;
  private missedPongs = 0;

  constructor(opts: HeartbeatOptions) {
    const intervalMs = opts.intervalMs ?? 30_000;
    this.opts = {
      ...opts,
      intervalMs,
      jitterFraction: opts.jitterFraction ?? 0.1,
      staleAfterMs: opts.staleAfterMs ?? intervalMs * 3,
    };
  }

  /** Next ping delay (interval ± jitter). */
  nextDelayMs(): number {
    const rng = this.opts.rng ?? null;
    const jitter = rng ? (rng.next() * 2 - 1) * this.opts.jitterFraction * this.opts.intervalMs : 0;
    return Math.max(1, Math.round(this.opts.intervalMs + jitter));
  }

  /** Run the keepalive loop until stopped/aborted. */
  async start(): Promise<void> {
    this.stopped = false;
    this.startedAt = this.opts.clock.now();
    const signal = this.opts.signal;
    while (!this.stopped && !signal?.aborted) {
      const delay = this.nextDelayMs();
      await this.opts.clock.sleep(delay, signal).catch(() => undefined);
      if (this.stopped || signal?.aborted) return;
      const now = this.opts.clock.now();
      this.lastPingAt = now;
      const ok = this.opts.ping();
      if (ok) {
        this.sentPings++;
        this.checkStaleness(now);
      } else {
        this.missedPongs++;
        this.setStale(true);
      }
    }
  }

  /** Record an inbound pong (or any activity proving liveness). */
  recordPong(at: number): void {
    this.lastPongAt = at;
    this.missedPongs = 0;
    this.setStale(false);
  }

  /** True when no pong arrived within the staleness window. */
  isStale(): boolean {
    // A failed ping marks the keeper stale immediately; elapsed time since the
    // last pong can also flip it without waiting for the next ping.
    if (this.stale) return true;
    if (this.lastPongAt === null) return false;
    return this.opts.clock.now() - this.lastPongAt > this.opts.staleAfterMs;
  }

  private checkStaleness(now: number): void {
    if (this.lastPongAt === null) {
      // no pong ever: stale once the whole staleness window elapsed since the
      // loop started (lastPingAt is the CURRENT ping — comparing against it
      // would never fire).
      if (now - (this.startedAt ?? now) >= this.opts.staleAfterMs && this.sentPings > 0) {
        this.setStale(true);
      }
      return;
    }
    this.setStale(now - this.lastPongAt > this.opts.staleAfterMs);
  }

  private setStale(stale: boolean): void {
    if (this.stale === stale) return;
    this.stale = stale;
    this.opts.onStaleChange?.(stale, this.lastPongAt);
  }

  /** Stop the loop (idempotent). */
  stop(): void {
    this.stopped = true;
  }

  /** Telemetry snapshot. */
  stats(): { sentPings: number; missedPongs: number; lastPingAt: number | null; lastPongAt: number | null; stale: boolean } {
    return { sentPings: this.sentPings, missedPongs: this.missedPongs, lastPingAt: this.lastPingAt, lastPongAt: this.lastPongAt, stale: this.stale };
  }
}
