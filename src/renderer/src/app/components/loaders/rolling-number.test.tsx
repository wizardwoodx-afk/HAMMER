/* SelfImpulse motion system. All rights reserved. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { RollingNumber, rollDirection, rollingText } from "./rolling-number";

let queue: FrameRequestCallback[];

beforeEach(() => {
  queue = [];
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    queue.push(cb);

    return queue.length;
  });
  vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.motionMode;
  vi.restoreAllMocks();
});

function drainFrames(limit = 400): void {
  let now = 0;
  for (let i = 0; i < limit && queue.length > 0; i++) {
    const next = queue.shift()!;
    now += 1000 / 60;
    next(now);
  }
}

describe("rolling number helpers", () => {
  it("shows a finite, non-negative whole number", () => {
    expect(rollingText(42)).toBe("42");
    expect(rollingText(3.6)).toBe("4");
    expect(rollingText(-5)).toBe("0");
    expect(rollingText(Number.NaN)).toBe("0");
    expect(rollingText(Number.POSITIVE_INFINITY)).toBe("0");
  });

  it("rolls down when the value shrinks and up otherwise", () => {
    expect(rollDirection("42", "41")).toBe(-1);
    expect(rollDirection("9", "10")).toBe(1);
    expect(rollDirection("10", "9")).toBe(-1);
    expect(rollDirection("7", "7")).toBe(1);
  });
});

describe("RollingNumber", () => {
  it("swaps digits at once under reduced motion, without requesting frames", () => {
    document.documentElement.dataset.motionMode = "reduced";
    const { container, rerender } = render(<RollingNumber value={42} />);
    drainFrames();
    const glyphs = () =>
      [...container.querySelectorAll<HTMLElement>("[data-slot='rolling-number-glyph']:not([data-leaving])")].map(
        (el) => el.textContent,
      );
    expect(glyphs()).toEqual(["4", "2"]);

    rerender(<RollingNumber value={38} />);
    expect(glyphs()).toEqual(["3", "8"]);
    expect(queue).toHaveLength(0);
  });

  it("rolls the leaving digit on the shared frame loop when motion runs", () => {
    const { container, rerender } = render(<RollingNumber value={42} />);
    drainFrames();
    rerender(<RollingNumber value={41} />);
    expect(queue.length).toBeGreaterThan(0);

    drainFrames(1);
    const leaving = [...container.querySelectorAll<HTMLElement>("[data-slot='rolling-number-glyph'][data-leaving]")].find(
      (el) => el.dataset.leaving,
    );
    expect(leaving?.dataset.leaving).toBe("2");
    expect(leaving?.style.transform).toContain("translate3d");
    drainFrames();
  });
});
