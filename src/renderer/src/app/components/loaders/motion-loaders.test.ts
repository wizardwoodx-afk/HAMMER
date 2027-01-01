import { describe, expect, it } from "vitest";
import {
  MOTION_DUR_MS,
  STAGGER_CAP_MS,
  STAGGER_STEP_MS,
  clampProgress,
  staggerDelayMs,
} from "../transitions/transition-tokens";

describe("staggerDelayMs", () => {
  it("starts at the base delay for index 0", () => {
    expect(staggerDelayMs(0)).toBe(0);
    expect(staggerDelayMs(0, { baseMs: 120 })).toBe(120);
  });

  it("steps by STAGGER_STEP_MS per index", () => {
    expect(staggerDelayMs(1)).toBe(STAGGER_STEP_MS);
    expect(staggerDelayMs(3)).toBe(3 * STAGGER_STEP_MS);
  });

  it("caps long lists at STAGGER_CAP_MS", () => {
    expect(staggerDelayMs(6)).toBe(STAGGER_CAP_MS);
    expect(staggerDelayMs(100)).toBe(STAGGER_CAP_MS);
  });

  it("honours custom step, cap and base", () => {
    expect(staggerDelayMs(4, { stepMs: 14, capMs: 42, baseMs: 10 })).toBe(52);
    expect(staggerDelayMs(2, { stepMs: 14, capMs: 42, baseMs: 10 })).toBe(38);
  });

  it("resolves negative, fractional and NaN indices safely", () => {
    expect(staggerDelayMs(-3)).toBe(0);
    expect(staggerDelayMs(2.9)).toBe(2 * STAGGER_STEP_MS);
    expect(staggerDelayMs(Number.NaN, { baseMs: 30 })).toBe(30);
  });
});

describe("clampProgress", () => {
  it("clamps to 0..1", () => {
    expect(clampProgress(-0.5)).toBe(0);
    expect(clampProgress(0)).toBe(0);
    expect(clampProgress(0.42)).toBe(0.42);
    expect(clampProgress(1)).toBe(1);
    expect(clampProgress(7)).toBe(1);
  });

  it("resolves non-finite values to 0", () => {
    expect(clampProgress(Number.NaN)).toBe(0);
    expect(clampProgress(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("MOTION_DUR_MS", () => {
  it("is strictly increasing by intent", () => {
    const steps = [
      MOTION_DUR_MS.instant,
      MOTION_DUR_MS.fast,
      MOTION_DUR_MS.normal,
      MOTION_DUR_MS.slow,
      MOTION_DUR_MS.cinema,
    ];
    for (let i = 1; i < steps.length; i += 1) {
      expect(steps[i]).toBeGreaterThan(steps[i - 1]!);
    }
  });
});
