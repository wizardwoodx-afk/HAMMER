import type { EpochMs, TimeInterval } from '../foundation.js';

/** A scheduled callback. */
export type ClockCallback = () => void;

/** Handle for a scheduled timer. */
export interface ClockTimer {
  cancel(): void;
  readonly scheduledFor: EpochMs;
  readonly cancelled: boolean;
}

/** A scripted time source for deterministic runs. */
export interface TimeSource {
  now(): EpochMs;
}

/** The real system clock. */
export const SystemTimeSource: TimeSource = {
  now: () => Date.now(),
};

/** A frozen time source that never advances. */
export function frozenTimeSource(at: EpochMs): TimeSource {
  return { now: () => at };
}

/** A scripted source that only advances when told to. */
export class ScriptedTimeSource implements TimeSource {
  private current: EpochMs;
  constructor(start: EpochMs) {
    this.current = start;
  }
  now(): EpochMs {
    return this.current;
  }
  advanceBy(ms: number): EpochMs {
    this.current += ms;
    return this.current;
  }
  setTo(ms: EpochMs): void {
    this.current = ms;
  }
}

/**
 * The engine clock: now, timers, and day/window helpers. All timers are
 * coarse (>= 1s); the engine is a planner, not a real-time system.
 */
export class EngineClock {
  private readonly source: TimeSource;
  private readonly timers: ScheduledTimer[] = [];
  private nextTimerId = 1;

  constructor(source: TimeSource = SystemTimeSource) {
    this.source = source;
  }

  /** Current engine time. */
  now(): EpochMs {
    return this.source.now();
  }

  /** Schedule a callback at a future engine time. */
  schedule(at: EpochMs, callback: ClockCallback): ClockTimer {
    const timer = new ScheduledTimer(this.nextTimerId++, at, callback, this.source);
    this.timers.push(timer);
    return timer;
  }

  /** Schedule a callback after a delay. */
  scheduleIn(delayMs: number, callback: ClockCallback): ClockTimer {
    return this.schedule(this.source.now() + delayMs, callback);
  }

  /** Run all due timers (called by the scheduler tick). */
  fireDue(): number {
    let fired = 0;
    const now = this.source.now();
    for (const timer of this.timers) {
      if (timer.cancelled) continue;
      if (timer.scheduledFor <= now) {
        timer.fire();
        fired++;
      }
    }
    this.sweep();
    return fired;
  }

  /** Remove cancelled and fired timers. */
  private sweep(): void {
    for (let i = this.timers.length - 1; i >= 0; i--) {
      const timer = this.timers[i];
      if (timer.cancelled || timer.fired) {
        this.timers.splice(i, 1);
      }
    }
  }

  /** Pending timer count. */
  pendingTimers(): number {
    this.sweep();
    return this.timers.length;
  }

  /** The interval covering today (local time) from midnight to midnight. */
  today(): TimeInterval {
    const now = new Date(this.source.now());
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return { start, end: start + 86_400_000 };
  }

  /** True if engine time is inside a window. */
  inWindow(window: TimeInterval): boolean {
    const t = this.source.now();
    return t >= window.start && t < window.end;
  }

  /** Window shifted by a number of days. */
  static dayWindow(dayStart: EpochMs, dayOffset = 0): TimeInterval {
    const start = dayStart + dayOffset * 86_400_000;
    return { start, end: start + 86_400_000 };
  }

  /** Hour-of-day (0..23) in local time. */
  hourOfDay(): number {
    return new Date(this.source.now()).getHours();
  }

  /** Minute-of-day (0..1439) in local time. */
  minuteOfDay(): number {
    const d = new Date(this.source.now());
    return d.getHours() * 60 + d.getMinutes();
  }
}

/** Internal timer implementation. */
class ScheduledTimer implements ClockTimer {
  public fired = false;
  public cancelled = false;
  private called = false;

  constructor(
    public readonly id: number,
    public readonly scheduledFor: EpochMs,
    private readonly callback: ClockCallback,
    private readonly source: TimeSource,
  ) {}

  fire(): void {
    if (this.cancelled || this.called) return;
    if (this.source.now() < this.scheduledFor) return;
    this.called = true;
    this.fired = true;
    try {
      this.callback();
    } finally {
      // Timer is one-shot; nothing to clean up here.
    }
  }

  cancel(): void {
    this.cancelled = true;
  }
}
