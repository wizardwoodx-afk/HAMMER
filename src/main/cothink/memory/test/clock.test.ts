import { describe, expect, it } from "vitest";
import {
  MemoryError,
  ManualClock,
  fixedClock,
  isMemoryError,
  memoryErrorCodeOf,
  systemClock,
  toMemoryError,
} from "@co-think/memory";

describe("clocks", () => {
  it("freezes at a fixed instant", () => {
    expect(fixedClock(42).now()).toBe(42);
  });

  it("reads the system clock as a finite epoch", () => {
    const now = systemClock().now();
    expect(Number.isFinite(now)).toBe(true);
    expect(now).toBeGreaterThan(0);
  });

  it("advances and sets a manual clock forward only", () => {
    const clock = new ManualClock(1000);
    expect(clock.now()).toBe(1000);
    expect(clock.advance(500)).toBe(1500);
    expect(clock.set(2000)).toBe(2000);
    expect(() => clock.advance(-1)).toThrowError(MemoryError);
    expect(() => clock.set(10)).toThrowError(MemoryError);
    try {
      clock.set(10);
    } catch (error) {
      expect(isMemoryError(error)).toBe(true);
      expect(memoryErrorCodeOf(error)).toBe("memory/clock-backwards");
    }
    expect(clock.now()).toBe(2000);
  });
});

describe("typed errors", () => {
  it("carries a code, a user-safe message, and details", () => {
    const error = new MemoryError({
      code: "memory/not-found",
      message: "no memory record x",
      details: { id: "x" },
    });
    expect(error.name).toBe("MemoryError");
    expect(error.code).toBe("memory/not-found");
    expect(error.userSafeMessage).toBe("That memory record could not be found.");
    expect(error.details).toEqual({ id: "x" });
    expect(isMemoryError(error)).toBe(true);
  });

  it("normalizes untyped throws without leaking them", () => {
    const wrapped = toMemoryError(new Error("boom"), "memory/pipeline-failed");
    expect(wrapped.code).toBe("memory/pipeline-failed");
    expect(wrapped.message).toBe("boom");
    expect(wrapped.causedBy).toBeInstanceOf(Error);
    expect(toMemoryError(wrapped)).toBe(wrapped);
    expect(toMemoryError("plain", "memory/invalid-input").code).toBe("memory/invalid-input");
    expect(memoryErrorCodeOf(new Error("x"))).toBe("memory/pipeline-failed");
    expect(memoryErrorCodeOf("x", "memory/not-found")).toBe("memory/not-found");
  });
});
