/* SelfImpulse motion system. All rights reserved. */

import { describe, expect, it, vi } from "vitest";
import { createFrameLoop } from "./frame-loop";

function scheduler() {
  let id = 0;
  const pending = new Map<number, (time: number) => void>();

  return {
    pending,
    request: (fn: (time: number) => void) => {
      pending.set(++id, fn);

      return id;
    },
    cancel: (key: number) => {
      pending.delete(key);
    },
    frame: (time: number) => {
      const callbacks = [...pending.values()];
      pending.clear();

      for (const callback of callbacks) callback(time);
    },
  };
}

describe("frame loop", () => {
  it("sleeps, wakes once, and clamps suspension time", () => {
    const clock = scheduler();
    const loop = createFrameLoop(clock);
    const values: number[] = [];

    const remove = loop.add((dt) => {
      values.push(dt);

      return true;
    });

    loop.add(() => false);
    expect(clock.pending.size).toBe(1);
    clock.frame(1000);
    clock.frame(4000);
    expect(values).toEqual([1 / 60, 0.1]);
    remove();
    expect(clock.pending.size).toBe(0);
    loop.add((dt) => {
      expect(dt).toBe(1 / 60);

      return false;
    });
    clock.frame(9000);
    expect(clock.pending.size).toBe(0);
  });

  it("can remove the next job, add a job, and remove itself mid-frame", () => {
    const clock = scheduler();
    const loop = createFrameLoop(clock);
    const calls: string[] = [];

    const first = loop.add(() => {
      calls.push("a");
      second();
      first();
      loop.add(() => {
        calls.push("c");

        return false;
      });

      return true;
    });

    const second = loop.add(() => {
      calls.push("b");

      return false;
    });

    clock.frame(0);
    expect(calls).toEqual(["a"]);
    clock.frame(16);
    expect(calls).toEqual(["a", "c"]);
    expect(clock.pending.size).toBe(0);
  });

  it("batches every read before every write, and skips removed writes", () => {
    const clock = scheduler();
    const loop = createFrameLoop(clock);
    const calls: string[] = [];
    loop.addMeasured(
      () => {
        calls.push("read a");
      },
      () => {
        calls.push("write a");

        return false;
      },
    );
    loop.addMeasured(
      () => {
        calls.push("read b");
      },
      () => {
        calls.push("write b");

        return false;
      },
    );
    clock.frame(0);
    expect(calls).toEqual(["read a", "read b", "write a", "write b"]);
  });

  it("removes jobs during the read phase without breaking traversal", () => {
    const clock = scheduler(),
      loop = createFrameLoop(clock),
      calls: string[] = [];

    loop.addMeasured(
      () => {
        remove();
      },
      () => {
        calls.push("a");

        return false;
      },
    );

    const remove = loop.addMeasured(
      () => {
        calls.push("read b");
      },
      () => {
        calls.push("b");

        return false;
      },
    );

    loop.add(() => {
      calls.push("c");

      return false;
    });
    clock.frame(0);
    expect(calls).toEqual(["a", "c"]);
    expect(clock.pending.size).toBe(0);
  });

  it("removes a throwing job and lets other jobs complete next frame", () => {
    const clock = scheduler(),
      loop = createFrameLoop(clock),
      done = vi.fn(() => false);

    loop.add(() => {
      throw new Error("broken job");
    });
    loop.add(done);
    expect(() => clock.frame(0)).toThrow("broken job");
    clock.frame(16);
    expect(done).toHaveBeenCalledTimes(1);
    expect(clock.pending.size).toBe(0);
  });
});
