import { describe, expect, it } from "vitest";
import {
  Heartbeat,
  applyJitter,
  isQuietHour,
  type ClockTimer,
  type EpochMs,
  type HeartbeatClock,
  type HeartbeatConsumerReport,
  type HeartbeatOptions,
} from "../src/index.js";

interface Scheduled {
  id: number;
  at: EpochMs;
  cb: () => void;
  cancelled: boolean;
}

class FakeClock implements HeartbeatClock {
  time = 0;
  private seq = 0;
  private readonly timers = new Map<number, Scheduled>();

  now(): EpochMs {
    return this.time;
  }

  schedule(at: EpochMs, cb: () => void): ClockTimer {
    const id = ++this.seq;
    this.timers.set(id, { id, at, cb, cancelled: false });
    return {
      cancel: () => {
        const timer = this.timers.get(id);
        if (timer) timer.cancelled = true;
      },
    };
  }

  advanceTo(at: EpochMs): void {
    this.time = at;
    this.fireDue();
  }

  advanceBy(ms: number): void {
    this.advanceTo(this.time + ms);
  }

  pending(): number {
    return [...this.timers.values()].filter((timer) => !timer.cancelled).length;
  }

  private fireDue(): void {
    const due = [...this.timers.values()]
      .filter((timer) => !timer.cancelled && timer.at <= this.time)
      .sort((a, b) => a.at - b.at);
    for (const timer of due) {
      if (timer.cancelled) continue;
      this.timers.delete(timer.id);
      timer.cb();
    }
  }
}

function makeHeartbeat(clock: FakeClock, overrides: Partial<HeartbeatOptions> = {}): Heartbeat {
  return new Heartbeat(clock, {
    baseMs: 10_000,
    quietHours: { enabled: false, startMinute: 0, endMinute: 0 },
    jitter: () => 0.5,
    maxIntervalMs: 1_000_000,
    ...overrides,
  });
}

function report(consumer: string, actions = 0, spoonsSpent = 0): HeartbeatConsumerReport {
  return { consumer, actions, spoonsSpent };
}

describe("heartbeat lifecycle", () => {
  it("creates no timer on construction and only ticks after an explicit start", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    expect(heartbeat.currentState).toBe("stopped");
    expect(clock.pending()).toBe(0);

    heartbeat.start();
    heartbeat.start();
    expect(heartbeat.currentState).toBe("running");
    expect(clock.pending()).toBe(1);

    heartbeat.stop();
    expect(heartbeat.currentState).toBe("stopped");
    expect(clock.pending()).toBe(0);
    expect(heartbeat.force()).toBeNull();
  });

  it("fires a scheduled tick when the clock reaches the deadline", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    heartbeat.start();
    expect(heartbeat.ticks).toBe(0);
    clock.advanceBy(9_999);
    expect(heartbeat.ticks).toBe(0);
    clock.advanceBy(1);
    expect(heartbeat.ticks).toBe(1);
    expect(clock.pending()).toBe(1);
  });

  it("keeps a forced tick out of the scheduled cadence", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    let reason = "";
    heartbeat.register("observer", (_at, budget) => {
      reason = budget.reason;
      return report("observer");
    });
    heartbeat.start();
    expect(clock.pending()).toBe(1);
    const result = heartbeat.force();
    expect(result?.tick).toBe(1);
    expect(reason).toBe("forced");
    expect(clock.pending()).toBe(1);
  });
});

describe("interval adaptation", () => {
  it("bounds jitter to ten percent of the base interval", () => {
    const clock = new FakeClock();
    expect(makeHeartbeat(clock, { jitter: () => 0 }).currentInterval()).toBe(9_000);
    expect(makeHeartbeat(clock, { jitter: () => 1 }).currentInterval()).toBe(11_000);
    expect(applyJitter(10_000, () => 0.5)).toBe(10_000);
    expect(applyJitter(10_000, () => 5)).toBe(11_000);
  });

  it("stretches the interval by three inside quiet hours", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock, {
      quietHours: { enabled: true, startMinute: 22 * 60, endMinute: 8 * 60 },
      minuteOfDay: () => 23 * 60,
    });
    expect(heartbeat.currentInterval()).toBe(30_000);
    heartbeat.start();
    const result = heartbeat.force();
    expect(result?.quiet).toBe(true);
    expect(result?.intervalMs).toBe(30_000);
  });

  it("uses the minute-based quiet rule including midnight crossings", () => {
    const window = { enabled: true, startMinute: 22 * 60, endMinute: 8 * 60 };
    expect(isQuietHour(0, window, () => 3 * 60)).toBe(true);
    expect(isQuietHour(0, window, () => 23 * 60)).toBe(true);
    expect(isQuietHour(0, window, () => 12 * 60)).toBe(false);
    expect(isQuietHour(0, { enabled: false, startMinute: 22 * 60, endMinute: 8 * 60 }, () => 23 * 60)).toBe(false);
    expect(isQuietHour(0, { enabled: true, startMinute: 60, endMinute: 60 }, () => 60)).toBe(false);
  });

  it("breathes slower by half again after four idle ticks and resets on work", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    heartbeat.register("idle", () => report("idle"));
    heartbeat.start();
    for (let i = 0; i < 3; i += 1) heartbeat.force();
    expect(heartbeat.currentInterval()).toBe(10_000);
    heartbeat.force();
    expect(heartbeat.currentInterval()).toBe(15_000);

    heartbeat.unregister("idle");
    heartbeat.register("busy", () => report("busy", 1, 0));
    heartbeat.force();
    expect(heartbeat.currentInterval()).toBe(10_000);
  });

  it("shrinks the spoon allowance in quiet hours and after over-spend", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    const allowances: number[] = [];
    heartbeat.register("spender", (_at, budget) => {
      allowances.push(budget.spoonAllowance);
      return report("spender", 1, 5);
    });
    heartbeat.start();
    heartbeat.force();
    heartbeat.force();
    heartbeat.force();
    expect(allowances).toEqual([3, 1, 0.5]);

    const quietClock = new FakeClock();
    const quietHeartbeat = makeHeartbeat(quietClock, {
      quietHours: { enabled: true, startMinute: 0, endMinute: 1439 },
      minuteOfDay: () => 720,
    });
    let quietAllowance = 0;
    quietHeartbeat.register("observer", (_at, budget) => {
      quietAllowance = budget.spoonAllowance;
      return report("observer");
    });
    quietHeartbeat.start();
    quietHeartbeat.force();
    expect(quietAllowance).toBe(1.5);
  });
});

describe("pause and resume", () => {
  it("runs at most one catch-up tick after a long pause", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    const reasons: string[] = [];
    heartbeat.register("observer", (_at, budget) => {
      reasons.push(budget.reason);
      return report("observer", 1, 0);
    });

    heartbeat.start();
    clock.advanceBy(10_000);
    expect(heartbeat.ticks).toBe(1);
    heartbeat.pause();
    expect(clock.pending()).toBe(0);

    clock.advanceBy(200_000);
    heartbeat.resume();
    expect(heartbeat.ticks).toBe(2);
    expect(reasons[1]).toBe("resume-catchup");
    expect(reasons.filter((reason) => reason === "resume-catchup")).toHaveLength(1);
    expect(clock.pending()).toBe(1);

    clock.advanceBy(1);
    expect(heartbeat.ticks).toBe(2);
  });

  it("schedules a normal tick after a short pause without catch-up", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    const reasons: string[] = [];
    heartbeat.register("observer", (_at, budget) => {
      reasons.push(budget.reason);
      return report("observer");
    });

    heartbeat.start();
    clock.advanceBy(10_000);
    heartbeat.pause();
    clock.advanceBy(5_000);
    heartbeat.resume();
    expect(heartbeat.ticks).toBe(1);
    expect(reasons).toEqual(["scheduled"]);
    expect(clock.pending()).toBe(1);

    clock.advanceBy(10_000);
    expect(heartbeat.ticks).toBe(2);
    expect(reasons[1]).toBe("scheduled");
  });
});

describe("consumer fan-out", () => {
  it("invokes at most the configured number of consumers per tick", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock, { maxConsumersPerTick: 3 });
    const called: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const name = `consumer-${i}`;
      heartbeat.register(name, () => {
        called.push(name);
        return report(name, 1, 0);
      });
    }
    heartbeat.start();
    const result = heartbeat.force();
    expect(result?.reports.map((entry) => entry.consumer)).toEqual(["consumer-0", "consumer-1", "consumer-2"]);
    expect(called).toEqual(["consumer-0", "consumer-1", "consumer-2"]);
    expect(heartbeat.consumerNames()).toHaveLength(8);
  });

  it("isolates a throwing consumer and keeps the rest of the fan-out", () => {
    const clock = new FakeClock();
    const heartbeat = makeHeartbeat(clock);
    heartbeat.register("broken", () => {
      throw new Error("consumer failed");
    });
    heartbeat.register("healthy", () => report("healthy", 1, 0));
    heartbeat.start();
    const result = heartbeat.force();
    expect(result?.reports).toHaveLength(2);
    expect(result?.reports[0].note).toContain("consumer failed");
    expect(result?.reports[1].actions).toBe(1);
    expect(heartbeat.unregister("broken")).toBe(true);
    expect(heartbeat.unregister("broken")).toBe(false);
  });
});
