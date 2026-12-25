import { describe, expect, it } from "vitest";
import {
  bucketByDay,
  buildHeatmapWeeks,
  creditsByDay,
  heatmapLevel,
  heatmapTooltip,
  localDayKey,
} from "./year-heatmap-model";
import type { TokenSeries } from "@/lib/types/selfimpulse";

/* Local midday stamps round-trip to the same local calendar day in every
   timezone, so these expectations hold wherever the suite runs. */
function isoAt(year: number, month: number, day: number): string {
  return new Date(year, month, day, 12).toISOString();
}

/* Friday, Jun 5 2026 — the fixed "today" for the grid windows below. */
const END = new Date(2026, 5, 5, 12);

describe("bucketByDay", () => {
  it("counts timestamps on their local calendar day", () => {
    const counts = bucketByDay([
      isoAt(2026, 5, 5),
      isoAt(2026, 5, 5),
      isoAt(2026, 5, 4),
    ]);
    expect(counts.get("2026-06-05")).toBe(2);
    expect(counts.get("2026-06-04")).toBe(1);
    expect(counts.size).toBe(2);
  });

  it("skips unparsable stamps and handles empty input", () => {
    expect(bucketByDay(["not-a-date", ""]).size).toBe(0);
    expect(bucketByDay([]).size).toBe(0);
  });
});

describe("creditsByDay", () => {
  it("sums input + output points per local day", () => {
    const series: TokenSeries = {
      input: [
        { t: isoAt(2026, 5, 5), v: 10 },
        { t: isoAt(2026, 5, 4), v: 5 },
      ],
      output: [{ t: isoAt(2026, 5, 5), v: 3 }],
      cost: [{ t: isoAt(2026, 5, 5), v: 0.42 }],
    };
    const counts = creditsByDay(series);
    expect(counts.get("2026-06-05")).toBe(13);
    expect(counts.get("2026-06-04")).toBe(5);
  });

  it("is empty when the profile reports no series", () => {
    expect(creditsByDay(null).size).toBe(0);
    expect(creditsByDay({ input: [], output: [], cost: [] }).size).toBe(0);
  });
});

describe("buildHeatmapWeeks", () => {
  it("builds a 52-week window ending today with future days nulled", () => {
    const grid = buildHeatmapWeeks(new Map(), { end: END });
    expect(grid).toHaveLength(52);
    for (const week of grid) expect(week).toHaveLength(7);

    const flat = grid.flat();
    /* Fri Jun 5 is today: only the trailing Saturday is in the future */
    expect(flat.filter((cell) => cell === null)).toHaveLength(1);
    expect(flat.filter((cell) => cell !== null)).toHaveLength(52 * 7 - 1);

    const lastWeek = grid[51];
    expect(lastWeek[5]?.dayKey).toBe("2026-06-05");
    expect(lastWeek[6]).toBeNull();
    /* weeks run Sunday-first: the last column opens on Sunday May 31 */
    expect(lastWeek[0]?.dayKey).toBe("2026-05-31");
  });

  it("lands counts on the right cells", () => {
    const counts = new Map([
      ["2026-06-05", 3],
      ["2026-06-04", 1],
      ["2025-01-01", 99],
    ]);
    const grid = buildHeatmapWeeks(counts, { end: END });
    const byKey = new Map(grid.flat().filter(Boolean).map((c) => [c!.dayKey, c!.count]));
    expect(byKey.get("2026-06-05")).toBe(3);
    expect(byKey.get("2026-06-04")).toBe(1);
    /* outside the 52-week window: no cell carries it */
    expect(byKey.has("2025-01-01")).toBe(false);
  });

  it("empty data renders an all-zero window", () => {
    const grid = buildHeatmapWeeks(bucketByDay([]), { end: END });
    const cells = grid.flat().filter((cell) => cell !== null);
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((cell) => cell!.count === 0)).toBe(true);
  });

  it("honors a custom week count anchored to the end week's Sunday", () => {
    const grid = buildHeatmapWeeks(new Map(), { weeks: 4, end: END });
    expect(grid).toHaveLength(4);
    /* 3 weeks before Sunday May 31, 2026 is Sunday May 10, 2026 */
    expect(grid[0][0]?.dayKey).toBe("2026-05-10");
    expect(grid[3][5]?.dayKey).toBe("2026-06-05");
    expect(grid[3][6]).toBeNull();
  });
});

describe("heatmapLevel + heatmapTooltip", () => {
  it("ramps intensity against the window maximum", () => {
    expect(heatmapLevel(0, 10)).toBe(0);
    expect(heatmapLevel(5, 0)).toBe(0);
    expect(heatmapLevel(1, 10)).toBe(1);
    expect(heatmapLevel(10, 10)).toBe(4);
    expect(heatmapLevel(99, 10)).toBe(4);
  });

  it("words cells as 'Fri, Jun 5 · N sessions'", () => {
    const friday = new Date(2026, 5, 5, 12);
    expect(heatmapTooltip(friday, 3, "session")).toBe("Fri, Jun 5 · 3 sessions");
    expect(heatmapTooltip(friday, 1, "session")).toBe("Fri, Jun 5 · 1 session");
    expect(heatmapTooltip(friday, 0, "credit")).toBe("Fri, Jun 5 · 0 credits");
    expect(localDayKey(friday)).toBe("2026-06-05");
  });
});
