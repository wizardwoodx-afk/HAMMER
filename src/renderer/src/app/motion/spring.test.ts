/* SelfImpulse motion system. All rights reserved. */

import { describe, expect, it } from "vitest";
import { Spring } from "./spring";

describe("Spring", () => {
  it("settles to the exact target, retaining velocity on interruption", () => {
    const spring = new Spring(0).set(200);
    spring.step(0.1);
    const velocity = spring.velocity;
    spring.set(-40);
    expect(spring.velocity).toBe(velocity);

    for (let i = 0; i < 240; i++) spring.step(1 / 60);
    expect(spring.value).toBe(-40);
    expect(spring.velocity).toBe(0);
    expect(spring.resting).toBe(true);
  });

  it("does not overshoot at bounce zero", () => {
    const spring = Spring.fromDuration(0, { duration: 0.42, bounce: 0 }).set(1);

    for (let i = 0; i < 240; i++) {
      expect(spring.step(1 / 120)).toBeLessThanOrEqual(1);
      expect(spring.value).toBeGreaterThanOrEqual(0);
    }

    expect(spring.value).toBe(1);
  });

  it("bounce .3 produces the harmonic oscillator overshoot (~4.6%)", () => {
    const spring = Spring.fromDuration(0, { duration: 0.42, bounce: 0.3 }).set(1);
    let peak = 0;

    for (let i = 0; i < 480; i++) peak = Math.max(peak, spring.step(1 / 480));
    const expected = Math.exp((-Math.PI * 0.7) / Math.sqrt(1 - 0.7 ** 2));
    expect(peak - 1).toBeCloseTo(expected, 2);
  });

  it.each([0.2, 0.42, 0.8])("has perceptual 2%% settle time near duration %s (not a hard timeout)", (duration) => {
    const spring = Spring.fromDuration(0, { duration, bounce: 0 }).set(1);
    let t = 0;

    while (spring.value < 0.98) {
      spring.step(1 / 480);
      t += 1 / 480;
    }

    expect(t / duration).toBeGreaterThan(0.9);
    expect(t / duration).toBeLessThan(1.1);
  });

  it("matches 60 and 120 Hz frame partitioning", () => {
    const a = new Spring(0).set(100);
    const b = new Spring(0).set(100);

    for (let i = 0; i < 12; i++) {
      a.step(1 / 60);
      b.step(1 / 120);
      b.step(1 / 120);
    }

    expect(a.value).toBeCloseTo(b.value, 10);
    expect(a.velocity).toBeCloseTo(b.velocity, 10);
  });

  it("clamps suspension dt and rejects invalid parameters", () => {
    const a = new Spring(0).set(100);
    const b = new Spring(0).set(100);
    expect(a.step(30)).toBe(b.step(0.1));
    expect(a.step(-1)).toBe(a.value);
    expect(() => a.set(NaN)).toThrow(RangeError);
    expect(() => new Spring(0, { omega: 0 })).toThrow(RangeError);
    expect(() => Spring.fromDuration(0, { duration: 0, bounce: 0 })).toThrow(RangeError);
    expect(() => Spring.fromDuration(0, { duration: 0.42, bounce: 1 })).toThrow(RangeError);
    expect(() => Spring.fromDuration(0, { duration: 0.42, bounce: -0.3 })).toThrow(RangeError);
    expect(() => new Spring(0, { omega: 240, zeta: 2 })).toThrow(RangeError);
  });

  it("matches native SwiftUI stiffness and damping", () => {
    const spring = Spring.fromDuration(0, { duration: 0.42, bounce: 0.18 });
    expect(spring.omega ** 2).toBeCloseTo(223.80055331268386, 10);
    expect(2 * spring.zeta * spring.omega).toBeCloseTo(24.534342628034576, 10);
  });

  it("tracks the 480 Hz reference integrator across underdamped, critical, and overdamped regimes", () => {
    const regimes = [
      { omega: 26, zeta: 0.7 },
      { omega: 26, zeta: 1 },
      { omega: 26, zeta: 1 + 1e-9 },
      { omega: 20, zeta: 1.4 },
    ];

    for (const cfg of regimes) {
      const spring = new Spring(0, cfg).set(100);
      let refValue = 0;
      let refVelocity = 0;
      const stiffness = cfg.omega * cfg.omega;
      const damping = 2 * cfg.zeta * cfg.omega;
      let maxDiff = 0;

      for (let frame = 0; frame < 180; frame++) {
        if (frame === 15) {
          spring.set(-50);
        }

        const target = frame < 15 ? 100 : -50;

        for (let i = 0; i < 8; i++) {
          const h = 1 / 480;
          refVelocity += (-stiffness * (refValue - target) - damping * refVelocity) * h;
          refValue += refVelocity * h;
        }

        spring.step(1 / 60);
        maxDiff = Math.max(maxDiff, Math.abs(spring.value - refValue));
      }

      // First-order 480 Hz Euler lag over a 150-unit sweep is within ~2% of travel, and both settle to target.
      expect(maxDiff).toBeLessThan(3.5);
      expect(spring.value).toBe(-50);
      expect(spring.velocity).toBe(0);
      expect(spring.resting).toBe(true);
    }
  });
});
