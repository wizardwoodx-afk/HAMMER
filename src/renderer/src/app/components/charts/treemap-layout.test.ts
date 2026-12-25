import { describe, expect, it } from "vitest";
import { squarify } from "./treemap-layout";

describe("treemap layout", () => {
  const items = [6, 6, 4, 3, 2, 2, 1].map((value, index) => ({ key: String(index), value }));

  it("gives every item its share of the area and fills the box", () => {
    const blocks = squarify(items, 600, 400);
    for (const block of blocks) {
      expect(block.w * block.h).toBeCloseTo((items[Number(block.key)]!.value / 24) * 240_000, 3);
      expect(block.x + block.w).toBeLessThanOrEqual(600.001);
      expect(block.y + block.h).toBeLessThanOrEqual(400.001);
    }
    expect(blocks).toHaveLength(7);
  });

  it("keeps blocks near square", () => {
    for (const block of squarify(items, 600, 400)) expect(Math.max(block.w / block.h, block.h / block.w)).toBeLessThan(3);
  });

  it("leaves out nothing-sized items and an empty box", () => {
    expect(squarify([{ key: "a", value: 0 }], 10, 10)).toEqual([]);
    expect(squarify(items, 0, 10)).toEqual([]);
  });
});
