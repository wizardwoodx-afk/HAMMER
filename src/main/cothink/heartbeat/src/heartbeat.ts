/**
 * Self-rescheduling tick engine.
 *
 * The engine owns cadence only: consumers are registered by a host and fanned
 * out within a per-tick budget. Intervals stretch in quiet hours, breathe
 * slower after idle ticks, and carry bounded jitter so many devices do not
 * tick in lockstep. A long pause produces exactly one catch-up tick.
 */

import {
  type ClockTimer,
  type EpochMs,
  type HeartbeatClock,
  type HeartbeatConsumer,
  type HeartbeatConsumerReport,
  type HeartbeatEvent,
  type HeartbeatOptions,
  type HeartbeatState,
  type HeartbeatTickBudget,
  type HeartbeatTickResult,
  type QuietHours,
  type TickReason,
} from "./types.js";

const DEFAULT_QUIET_HOURS: QuietHours = { enabled: true, startMinute: 22 * 60, endMinute: 8 * 60 };
const MIN_INTERVAL_MS = 1_000;

/**
 * Minute-based quiet window check, matching the attention governor's rule:
 * a disabled window or equal endpoints never match, and a window that crosses
 * midnight matches on either side.
 */
export function isQuietHour(at: EpochMs, quietHours: QuietHours, minuteOfDay: (at: EpochMs) => number): boolean {
  if (!quietHours.enabled) return false;
  const { startMinute, endMinute } = quietHours;
  if (startMinute === endMinute) return false;
  const minute = minuteOfDay(at);
  if (startMinute < endMinute) {
    return minute >= startMinute && minute < endMinute;
  }
  return minute >= startMinute || minute < endMinute;
}

/** Bounded ±10% jitter with a one-second floor. */
export function applyJitter(interval: number, jitterSource: () => number): number {
  const raw = jitterSource();
  const sample = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.5;
  return Math.max(MIN_INTERVAL_MS, interval * (1 + (sample - 0.5) * 0.2));
}

export class Heartbeat {
  private readonly clock: HeartbeatClock;
  private readonly baseMs: number;
  private readonly quietHours: QuietHours;
  private readonly maxConsumersPerTick: number;
  private readonly jitterSource: () => number;
  private readonly maxIntervalMs: number;
  private readonly minuteOfDay: (at: EpochMs) => number;
  private readonly onEvent: (event: HeartbeatEvent) => void;

  private readonly consumers = new Map<string, HeartbeatConsumer>();
  private timer: ClockTimer | null = null;
  private tickCount = 0;
  private lastTickAt = 0;
  private state: HeartbeatState = "stopped";
  private spoonPenalty = 0;
  private consecutiveIdleTicks = 0;

  constructor(clock: HeartbeatClock, options: HeartbeatOptions) {
    this.clock = clock;
    this.baseMs = options.baseMs;
    this.quietHours = options.quietHours ?? DEFAULT_QUIET_HOURS;
    this.maxConsumersPerTick = options.maxConsumersPerTick ?? 6;
    this.jitterSource = options.jitter ?? Math.random;
    this.maxIntervalMs = options.maxIntervalMs ?? 45 * 60_000;
    this.minuteOfDay = options.minuteOfDay ?? ((at) => {
      const date = new Date(at);
      return date.getHours() * 60 + date.getMinutes();
    });
    this.onEvent = options.onEvent ?? (() => undefined);
  }

  /** Register or replace a named consumer. */
  register(name: string, consumer: HeartbeatConsumer): void {
    this.consumers.set(name, consumer);
  }

  /** Remove a consumer; true when one was present. */
  unregister(name: string): boolean {
    return this.consumers.delete(name);
  }

  /** Explicitly start the cadence. Idempotent while running. */
  start(): void {
    if (this.state === "running") return;
    this.state = "running";
    this.scheduleNext(this.currentInterval());
    this.emit({ kind: "started", baseMs: this.baseMs, consumers: this.consumers.size });
  }

  /** Explicitly stop and cancel the pending tick. */
  stop(): void {
    if (this.state === "stopped") return;
    this.cancelTimer();
    this.state = "stopped";
    this.emit({ kind: "stopped", ticks: this.tickCount });
  }

  /** Silence the cadence without discarding bookkeeping. */
  pause(): void {
    if (this.state !== "running") return;
    this.cancelTimer();
    this.state = "paused";
    this.emit({ kind: "paused", ticks: this.tickCount });
  }

  /** Resume; a long pause runs one catch-up tick instead of a burst. */
  resume(): void {
    if (this.state !== "paused") return;
    this.state = "running";
    const pausedMs = this.lastTickAt === 0 ? 0 : this.clock.now() - this.lastTickAt;
    const catchup = pausedMs > this.currentInterval() * 2;
    this.emit({ kind: "resumed", catchup });
    if (catchup) {
      this.fire("resume-catchup");
      return;
    }
    this.scheduleNext(this.currentInterval());
  }

  /** Run one tick now without disturbing the cadence. */
  force(reason: TickReason = "forced"): HeartbeatTickResult | null {
    if (this.state === "stopped") return null;
    return this.fire(reason);
  }

  get currentState(): HeartbeatState {
    return this.state;
  }

  get ticks(): number {
    return this.tickCount;
  }

  get lastTick(): EpochMs {
    return this.lastTickAt;
  }

  consumerNames(): readonly string[] {
    return [...this.consumers.keys()].sort();
  }

  /** Interval the next scheduled tick will use. */
  currentInterval(): number {
    const quiet = isQuietHour(this.clock.now(), this.quietHours, this.minuteOfDay);
    let interval = quiet ? this.baseMs * 3 : this.baseMs;
    if (this.consecutiveIdleTicks >= 4) interval *= 1.5;
    if (this.spoonPenalty > 0) interval *= 1 + Math.min(1, this.spoonPenalty / 4);
    const jittered = applyJitter(interval, this.jitterSource);
    return Math.round(Math.min(this.maxIntervalMs, jittered));
  }

  private fire(reason: TickReason): HeartbeatTickResult {
    const at = this.clock.now();
    this.tickCount += 1;
    const quiet = isQuietHour(at, this.quietHours, this.minuteOfDay);
    const allowance = Math.max(0.5, 3 - this.spoonPenalty) * (quiet ? 0.5 : 1);
    const budget: HeartbeatTickBudget = {
      tick: this.tickCount,
      spoonAllowance: Math.round(allowance * 100) / 100,
      quiet,
      reason,
    };

    const reports: HeartbeatConsumerReport[] = [];
    const selected = [...this.consumers.entries()].slice(0, this.maxConsumersPerTick);
    let spoonsSpent = 0;
    let anyActions = false;
    for (const [name, consumer] of selected) {
      try {
        const report = consumer(at, budget);
        reports.push(report);
        spoonsSpent += report.spoonsSpent;
        if (report.actions > 0) anyActions = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        reports.push({ consumer: name, actions: 0, spoonsSpent: 0, note: `error: ${message}` });
      }
    }

    this.consecutiveIdleTicks = anyActions ? 0 : Math.min(8, this.consecutiveIdleTicks + 1);
    this.spoonPenalty = Math.max(0, spoonsSpent - allowance);
    this.lastTickAt = at;

    const intervalMs = this.currentInterval();
    const result: HeartbeatTickResult = { tick: this.tickCount, at, quiet, intervalMs, reports };
    this.emit({
      kind: "tick",
      tick: this.tickCount,
      quiet,
      consumers: reports.length,
      actions: reports.reduce((sum, report) => sum + report.actions, 0),
      spoonsSpent,
    });

    if (this.state === "running") this.scheduleNext(intervalMs);
    return result;
  }

  private scheduleNext(intervalMs: number): void {
    this.cancelTimer();
    const at = this.clock.now() + intervalMs;
    this.timer = this.clock.schedule(at, () => {
      if (this.state === "running") this.fire("scheduled");
    });
  }

  private cancelTimer(): void {
    this.timer?.cancel();
    this.timer = null;
  }

  private emit(event: HeartbeatEvent): void {
    this.onEvent(event);
  }
}
