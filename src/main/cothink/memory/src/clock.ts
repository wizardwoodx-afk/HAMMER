/**
 * The clock port. Decay, reinforcement, and expiry all read time through an
 * injected Clock, so every mechanism is deterministic in tests and honest in
 * production. No wall clock is read at import time.
 */

import { MemoryError } from "./errors.js";
import type { EpochMs } from "./types.js";

/** Milliseconds in one day. */
export const DAY_MS = 86_400_000;

/** A source of the current time. */
export interface Clock {
  now(): EpochMs;
}

/** A clock frozen at one instant. */
export function fixedClock(at: EpochMs): Clock {
  return { now: () => at };
}

/** The system clock; the only place the core reads the wall clock. */
export function systemClock(): Clock {
  return { now: () => Date.now() };
}

/** A clock a test (or a replay) can move forward explicitly. */
export class ManualClock implements Clock {
  private current: EpochMs;

  constructor(start: EpochMs = 0) {
    this.current = start;
  }

  now(): EpochMs {
    return this.current;
  }

  /** Move forward; negative moves are a typed error, not silent time travel. */
  advance(ms: number): EpochMs {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new MemoryError({
        code: "memory/clock-backwards",
        message: `cannot advance the clock by ${ms}ms`,
        details: { ms },
      });
    }
    this.current += ms;
    return this.current;
  }

  /** Jump to an absolute time; only forward jumps are allowed. */
  set(at: EpochMs): EpochMs {
    if (!Number.isFinite(at) || at < this.current) {
      throw new MemoryError({
        code: "memory/clock-backwards",
        message: `cannot move the clock from ${this.current} back to ${at}`,
        details: { from: this.current, to: at },
      });
    }
    this.current = at;
    return this.current;
  }
}
