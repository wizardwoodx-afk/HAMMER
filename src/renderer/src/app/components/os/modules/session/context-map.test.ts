import { describe, expect, it } from "vitest";
import { layoutMap, timeBars } from "./context-map";

const size = (n: number) => n;

describe("the context map", () => {
  it("gives every tile an area equal to its share and never leaves the frame", () => {
    for (const sizes of [[889, 60, 30, 15, 5, 1], [10], [5, 5, 5, 5], [1000, 1]]) {
      const total = sizes.reduce((a, b) => a + b, 0);
      const tiles = layoutMap(sizes, size, 2.4);
      expect(tiles).toHaveLength(sizes.length);
      for (const tile of tiles) {
        expect(tile.width * tile.height).toBeCloseTo((tile.item / total) * 10_000, 4);
        expect(tile.left + tile.width).toBeLessThanOrEqual(100.0001);
        expect(tile.top + tile.height).toBeLessThanOrEqual(100.0001);
      }
    }
  });

  it("draws nothing for an empty chat", () => {
    expect(layoutMap([], size, 2)).toEqual([]);
    expect(layoutMap([0, 0], size, 2)).toEqual([]);
  });

  it("folds a long run into the bars it has room for without losing tokens", () => {
    const series = Array.from({ length: 200 }, (_, index) => ({ index, tokens: (index + 1) * 10 }));
    const bars = timeBars(series as unknown as Parameters<typeof timeBars>[0], 56);
    expect(bars.length).toBeLessThanOrEqual(56);
    expect(bars.reduce((sum, bar) => sum + bar.added, 0)).toBe(2000);
    expect(bars.at(-1)?.total).toBe(2000);
  });
});
