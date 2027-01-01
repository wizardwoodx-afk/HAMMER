import { describe, expect, it } from "vitest";
import { ISLAND_COLLAPSE, ISLAND_EXPAND, SpringAxis } from "./island-spring";

/* ============================================================================
   ISLAND SPRING (round eighteen) — the capsule's physics, pinned:
   expand overshoots like Apple's (~2.8% at ζ=0.75), collapse barely does,
   both settle, and a mid-flight retarget keeps position AND velocity so
   an interrupted morph redirects instead of restarting.
   ========================================================================= */

function run(axis: SpringAxis, seconds: number, dt = 1 / 60): number {
  let peak = axis.value;
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    axis.step(dt);
    peak = Math.max(peak, axis.value);
  }
  return peak;
}

describe("SpringAxis", () => {
  it("expand token overshoots between 1% and 5% of travel, then settles", () => {
    const axis = new SpringAxis(128);
    axis.setTarget(400, ISLAND_EXPAND);
    const peak = run(axis, 2);
    const overshoot = (peak - 400) / (400 - 128);
    expect(overshoot).toBeGreaterThan(0.01);
    expect(overshoot).toBeLessThan(0.05);
    expect(axis.value).toBe(400);
    expect(axis.settled).toBe(true);
  });

  it("collapse token barely passes its target", () => {
    const axis = new SpringAxis(400);
    axis.setTarget(128, ISLAND_COLLAPSE);
    let trough = axis.value;
    for (let i = 0; i < 120; i++) {
      axis.step(1 / 60);
      trough = Math.min(trough, axis.value);
    }
    const overshoot = (128 - trough) / (400 - 128);
    expect(overshoot).toBeLessThan(0.01);
    expect(axis.value).toBe(128);
  });

  it("retargeting mid-flight keeps momentum (no jump, no restart)", () => {
    const axis = new SpringAxis(128);
    axis.setTarget(400, ISLAND_EXPAND);
    run(axis, 0.12);
    const before = axis.value;
    const velBefore = axis.velocity;
    expect(velBefore).toBeGreaterThan(0);
    axis.setTarget(180, ISLAND_COLLAPSE);
    expect(axis.value).toBe(before);
    expect(axis.velocity).toBe(velBefore);
    // momentum carries it past the retarget point briefly before turning
    const afterBoost = run(axis, 0.05);
    expect(afterBoost).toBeGreaterThan(before);
    run(axis, 2);
    expect(axis.value).toBe(180);
  });

  it("is frame-rate independent enough: same settle at 30fps and 120fps", () => {
    const a = new SpringAxis(0);
    const b = new SpringAxis(0);
    a.setTarget(300, ISLAND_EXPAND);
    b.setTarget(300, ISLAND_EXPAND);
    run(a, 0.25, 1 / 30);
    run(b, 0.25, 1 / 120);
    expect(Math.abs(a.value - b.value)).toBeLessThan(6);
  });
});
