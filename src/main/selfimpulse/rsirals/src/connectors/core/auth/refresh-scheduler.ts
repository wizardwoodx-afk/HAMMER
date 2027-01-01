/**
 * Token refresh scheduler: proactive refresh before expiry with jittered
 * lead time, single-flight refreshes, retry with capped backoff, and
 * lifecycle events for the safety bridge / audit. Clock + sleeper are
 * injectable (FakeClock in tests) so scheduling is fully deterministic.
 */
import { Rng } from '../../../core/utils/rng.js';
import { ConnectorAuthExpiredError } from '../errors/index.js';
import type { TokenBundle, TokenSummary } from '../schemas/auth.js';
import { summarizeToken } from '../schemas/auth.js';
import { sha256 } from '../../../core/utils/index.js';
import type { AuthEvent } from '../schemas/events.js';

/** Clock port (core Clock satisfies this). */
export interface SchedulerClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Refresh executor port (the owning AuthProvider supplies this). */
export type RefreshExecutor = (signal?: AbortSignal) => Promise<TokenBundle>;

/** Refresh lifecycle events. */
export interface RefreshSchedulerEvents {
  /** Emitted after a successful refresh (token-free). */
  onRefreshed?: (info: { providerId: string; expiresAt: number | null; at: number }) => void;
  /** Emitted on refresh failure; `fatal` = scheduler gave up. */
  onRefreshFailed?: (info: { providerId: string; attempt: number; fatal: boolean; error: string }) => void;
  /** AuthEvent projection for the safety bridge. */
  onAuthEvent?: (event: AuthEvent) => void;
}

/** Scheduler options. */
export interface RefreshSchedulerOptions {
  providerId: string;
  platformId: string;
  refresh: RefreshExecutor;
  clock: SchedulerClock;
  events?: RefreshSchedulerEvents;
  /** Refresh this long before expiry (ms) before jitter (default 5 min). */
  leadMs?: number;
  /** Jitter window subtracted from the lead (default 60s). */
  jitterMs?: number;
  /** Retry attempts on refresh failure (default 3). */
  maxAttempts?: number;
  /** Backoff base for refresh retries (default 1000 ms). */
  retryBaseMs?: number;
  /** Max backoff for refresh retries (default 30s). */
  retryMaxMs?: number;
  /** Deterministic RNG (default: seeded from providerId). */
  rng?: Rng;
  /** When true, expired-token acquisition throws immediately (default false). */
  failFastOnExpiry?: boolean;
}

/** Snapshot of the scheduler's view of the current bundle. */
export interface SchedulerState {
  providerId: string;
  expiresAt: number | null;
  refreshing: boolean;
  lastRefreshAt: number | null;
  failures: number;
  stopped: boolean;
}

/**
 * TokenRefreshScheduler — keeps a TokenBundle fresh.
 *
 * Behavior:
 * - `updated(bundle)` records a fresh bundle and computes the next refresh
 *   time = expiresAt - lead + uniform jitter.
 * - `run(signal)` is a supervision loop: sleeps until the deadline (or the
 *   retry deadline after failures), then single-flight refreshes.
 * - `ensureFresh()` is the synchronous gate: returns the cached token when
 *   valid, refreshes when within the lead window (awaited inline).
 */
export class TokenRefreshScheduler {
  private bundle: TokenBundle | null = null;
  private refreshInFlight: Promise<TokenBundle> | null = null;
  private nextRefreshAt: number | null = null;
  private failures = 0;
  private stopped = false;
  private lastRefreshAt: number | null = null;
  private readonly opts: Required<Pick<RefreshSchedulerOptions, 'leadMs' | 'jitterMs' | 'maxAttempts' | 'retryBaseMs' | 'retryMaxMs'>> &
    Omit<RefreshSchedulerOptions, 'leadMs' | 'jitterMs' | 'maxAttempts' | 'retryBaseMs' | 'retryMaxMs' | 'rng'> & { rng: Rng };

  constructor(opts: RefreshSchedulerOptions) {
    this.opts = {
      ...opts,
      leadMs: opts.leadMs ?? 5 * 60 * 1000,
      jitterMs: opts.jitterMs ?? 60 * 1000,
      maxAttempts: opts.maxAttempts ?? 3,
      retryBaseMs: opts.retryBaseMs ?? 1000,
      retryMaxMs: opts.retryMaxMs ?? 30 * 1000,
      rng: opts.rng ?? new Rng(`refresh:${opts.providerId}`),
    };
  }

  /** Record a bundle obtained elsewhere (initial auth, manual refresh). */
  updated(bundle: TokenBundle): void {
    this.bundle = bundle;
    this.failures = 0;
    this.scheduleNext(bundle);
  }

  /** Current cached bundle (may be expired). */
  current(): TokenBundle | null {
    return this.bundle;
  }

  /** Redacted summary of the current bundle. */
  summary(): TokenSummary | null {
    return this.bundle ? summarizeToken(this.bundle, { fingerprintOf: (t) => sha256(t) }) : null;
  }

  /** Expiry of the current bundle. */
  get expiresAt(): number | null {
    return this.bundle?.expiresAt ?? null;
  }

  /** Compute the next refresh deadline (lead minus uniform jitter). */
  private scheduleNext(bundle: TokenBundle): void {
    if (bundle.expiresAt === null) {
      this.nextRefreshAt = null; // no expiry known: no proactive refresh
      return;
    }
    const jitter = this.opts.rng.next() * this.opts.jitterMs;
    this.nextRefreshAt = Math.max(this.opts.clock.now() + 1000, bundle.expiresAt - this.opts.leadMs - jitter);
  }

  /** True when the bundle is missing, expired, or inside the refresh window. */
  needsRefresh(now = this.opts.clock.now()): boolean {
    if (this.refreshInFlight !== null) return false;
    if (!this.bundle) return true;
    if (this.bundle.expiresAt === null) return false;
    return now >= this.bundle.expiresAt - this.opts.leadMs;
  }

  /** Wait until the deadline (or forever when none, polling stop/abort). */
  private async waitUntil(deadline: number | null, signal?: AbortSignal): Promise<void> {
    if (deadline === null) {
      // park until stopped, aborted, OR a bundle arrives with a deadline
      // (run() then re-reads nextRefreshAt on its next iteration).
      // Short ticks keep stop() responsive (≤1s) instead of a 60s stall.
      while (!this.stopped && !signal?.aborted && this.nextRefreshAt === null) {
        await this.opts.clock.sleep(1_000, signal).catch(() => undefined);
      }
      return;
    }
    const delay = Math.max(0, deadline - this.opts.clock.now());
    await this.opts.clock.sleep(delay, signal);
  }

  /**
   * Supervision loop: refresh proactively before expiry. Resolves when the
   * scheduler is stopped or aborted; throws only on fatal refresh failure.
   */
  async run(signal?: AbortSignal): Promise<void> {
    while (!this.stopped && !signal?.aborted) {
      const deadline = this.nextRefreshAt;
      try {
        await this.waitUntil(deadline, signal);
      } catch {
        return; // aborted sleep
      }
      if (this.stopped || signal?.aborted) return;
      try {
        await this.refreshNow(signal);
      } catch (e) {
        if (e instanceof ConnectorAuthExpiredError && this.opts.failFastOnExpiry) throw e;
        // refreshNow already retried; reschedule with backoff
        const backoff = Math.min(this.opts.retryMaxMs, this.opts.retryBaseMs * Math.pow(2, Math.min(this.failures, 6)));
        this.nextRefreshAt = this.opts.clock.now() + backoff;
      }
    }
  }

  /** Single-flight refresh; retries with backoff up to maxAttempts. */
  async refreshNow(signal?: AbortSignal): Promise<TokenBundle> {
    if (this.refreshInFlight !== null) return this.refreshInFlight;
    this.refreshInFlight = this.doRefresh(signal);
    try {
      return await this.refreshInFlight;
    } finally {
      this.refreshInFlight = null;
    }
  }

  private async doRefresh(signal?: AbortSignal): Promise<TokenBundle> {
    let attempt = 0;
    for (;;) {
      attempt++;
      try {
        const bundle = await this.opts.refresh(signal);
        this.updated(bundle);
        this.lastRefreshAt = this.opts.clock.now();
        this.opts.events?.onRefreshed?.({ providerId: this.opts.providerId, expiresAt: bundle.expiresAt, at: this.lastRefreshAt });
        this.opts.events?.onAuthEvent?.({ type: 'auth.refreshed', platform: this.opts.platformId, providerId: this.opts.providerId, outcome: 'success', at: this.lastRefreshAt });
        return bundle;
      } catch (e) {
        this.failures = attempt;
        const fatal = attempt >= this.opts.maxAttempts;
        const message = e instanceof Error ? e.message : String(e);
        this.opts.events?.onRefreshFailed?.({ providerId: this.opts.providerId, attempt, fatal, error: message });
        this.opts.events?.onAuthEvent?.({ type: 'auth.refreshed', platform: this.opts.platformId, providerId: this.opts.providerId, outcome: 'failure', at: this.opts.clock.now() });
        if (fatal || e instanceof ConnectorAuthExpiredError) throw e;
        await this.opts.clock.sleep(Math.min(this.opts.retryMaxMs, this.opts.retryBaseMs * Math.pow(2, attempt - 1)), signal);
      }
    }
  }

  /**
   * Get a usable token NOW: refresh inline when inside the window or when
   * the cached bundle is gone/expired.
   */
  async ensureFresh(signal?: AbortSignal): Promise<TokenBundle> {
    if (!this.needsRefresh()) return this.bundle!;
    return this.refreshNow(signal);
  }

  /** Stop the supervision loop (idempotent). */
  stop(): void {
    this.stopped = true;
  }

  /** Scheduler state snapshot (telemetry / tests). */
  state(): SchedulerState {
    return {
      providerId: this.opts.providerId,
      expiresAt: this.expiresAt,
      refreshing: this.refreshInFlight !== null,
      lastRefreshAt: this.lastRefreshAt,
      failures: this.failures,
      stopped: this.stopped,
    };
  }
}
