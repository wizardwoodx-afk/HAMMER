import { describe, expect, it } from "vitest";
import { edgeMidpoint, edgePath } from "./edges";

/** Every numeric token in a path, in order. */
function numbers(path: string): number[] {
  return (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}

describe("edgePath", () => {
  it("starts with M and contains exactly one cubic C segment", () => {
    const path = edgePath({ x: 100, y: 200 }, { x: 500, y: 260 });
    expect(path).toMatch(/^M /);
    expect(path.match(/C/g) ?? []).toHaveLength(1);
    expect(numbers(path)).toHaveLength(8);
  });

  it("emits only finite numbers", () => {
    const path = edgePath({ x: 0, y: 0 }, { x: 123.456, y: -78.9 });
    for (const value of numbers(path)) expect(Number.isFinite(value)).toBe(true);
    expect(path).not.toMatch(/NaN|Infinity/);
  });

  it("anchors the curve on both port centers", () => {
    const from = { x: 100, y: 200 };
    const to = { x: 500, y: 260 };
    const [moveX, moveY, , , , , endX, endY] = numbers(edgePath(from, to));
    expect([moveX, moveY]).toEqual([from.x, from.y]);
    expect([endX, endY]).toEqual([to.x, to.y]);
  });

  it("keeps control points horizontal with their endpoint", () => {
    const from = { x: 100, y: 200 };
    const to = { x: 500, y: 260 };
    const [, , , c1y, , c2y] = numbers(edgePath(from, to));
    expect(c1y).toBe(from.y);
    expect(c2y).toBe(to.y);
  });

  it("scales the control reach with distance, clamped at both ends", () => {
    const offset = (dx: number): number => {
      const [fx, , c1x] = numbers(edgePath({ x: 0, y: 0 }, { x: dx, y: 0 }));
      return c1x - fx;
    };
    expect(offset(10)).toBe(offset(5));
    expect(offset(2000)).toBe(offset(5000));
    expect(offset(2000)).toBeGreaterThan(offset(200));
    expect(offset(200)).toBeGreaterThan(offset(10));
    expect(offset(10)).toBeGreaterThan(0);
  });

  it("stays well-formed for a backward edge", () => {
    const path = edgePath({ x: 600, y: 0 }, { x: 100, y: 120 });
    const [fx, , c1x, c1y, c2x, c2y, tx] = numbers(path);
    expect(c1x).toBeGreaterThan(fx);
    expect(c2x).toBeLessThan(tx);
    expect(c1y).toBe(0);
    expect(c2y).toBe(120);
    for (const value of numbers(path)) expect(Number.isFinite(value)).toBe(true);
  });

  it("degrades non-finite input to zero instead of emitting NaN", () => {
    const path = edgePath({ x: Number.NaN, y: 0 }, { x: 10, y: Number.POSITIVE_INFINITY });
    expect(path).not.toMatch(/NaN|Infinity/);
    for (const value of numbers(path)) expect(Number.isFinite(value)).toBe(true);
  });
});

describe("edgeMidpoint", () => {
  it("is the midpoint between the endpoints", () => {
    expect(edgeMidpoint({ x: 0, y: 0 }, { x: 10, y: 20 })).toEqual({ x: 5, y: 10 });
    expect(edgeMidpoint({ x: -40, y: 12 }, { x: 60, y: -12 })).toEqual({ x: 10, y: 0 });
  });

  it("degrades non-finite input to a finite point", () => {
    const point = edgeMidpoint({ x: Number.NaN, y: 0 }, { x: 10, y: 10 });
    expect(point).toEqual({ x: 5, y: 5 });
    expect(Number.isFinite(point.x)).toBe(true);
    expect(Number.isFinite(point.y)).toBe(true);
  });
});
