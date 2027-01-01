import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FieldSaveQueue,
  type FieldSaveResult,
} from "./field-save-queue";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("FieldSaveQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces a burst to the latest value", async () => {
    const save = vi.fn(async () => undefined);
    const queue = new FieldSaveQueue<string>({ delayMs: 100, save });

    queue.schedule("a");
    queue.schedule("ab");
    queue.schedule("abc");
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("abc");
  });

  it("serializes writes: a value scheduled mid-flight runs after it", async () => {
    const first = deferred<void>();
    const calls: string[] = [];
    const save = vi.fn(async (value: string) => {
      calls.push(value);
      if (value === "one") await first.promise;
    });
    const queue = new FieldSaveQueue<string>({ delayMs: 10, save });

    queue.schedule("one");
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual(["one"]);

    queue.schedule("two");
    queue.schedule("three");
    await vi.advanceTimersByTimeAsync(10);
    // still one write in flight; two/three coalesced behind it
    expect(calls).toEqual(["one"]);

    first.resolve();
    await vi.runAllTimersAsync();
    expect(calls).toEqual(["one", "three"]);
  });

  it("flush saves immediately and resolves when idle", async () => {
    const save = vi.fn(async () => undefined);
    const onIdle = vi.fn();
    const queue = new FieldSaveQueue<string>({ delayMs: 10_000, save, onIdle });

    queue.schedule("now");
    await queue.flush();
    expect(save).toHaveBeenCalledWith("now");
    expect(onIdle).toHaveBeenCalled();
  });

  it("cancel drops the pending value and stops the timer", async () => {
    const save = vi.fn(async () => undefined);
    const queue = new FieldSaveQueue<string>({ delayMs: 10, save });

    queue.schedule("drop me");
    queue.cancel();
    await vi.advanceTimersByTimeAsync(100);
    expect(save).not.toHaveBeenCalled();
    expect(queue.hasPendingWork()).toBe(false);
  });

  it("reports a refused write and still saves the next value", async () => {
    const results: FieldSaveResult<string>[] = [];
    const save = vi.fn(async (value: string) => {
      if (value === "bad") throw new Error("refused");
    });
    const queue = new FieldSaveQueue<string>({
      delayMs: 5,
      save,
      onResult: (result) => results.push(result),
    });

    queue.schedule("bad");
    await vi.advanceTimersByTimeAsync(5);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ ok: false, value: "bad" });

    queue.schedule("good");
    await vi.advanceTimersByTimeAsync(5);
    expect(results[1]).toMatchObject({ ok: true, value: "good" });
    expect(save).toHaveBeenLastCalledWith("good");
  });

  it("stops accepting work after dispose", async () => {
    const save = vi.fn(async () => undefined);
    const queue = new FieldSaveQueue<string>({ delayMs: 5, save });

    queue.dispose();
    queue.schedule("late");
    await vi.advanceTimersByTimeAsync(50);
    expect(save).not.toHaveBeenCalled();
  });
});
