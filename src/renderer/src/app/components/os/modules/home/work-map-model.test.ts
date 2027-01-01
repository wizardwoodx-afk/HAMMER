import { describe, expect, it } from "vitest";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";
import { squarify, workByAgent } from "./work-map-model";

/* The work map's pure math: squarified tiles fill the box with areas
   proportional to value; per-agent totals count only the recent window. */

const NOW = new Date("2026-12-23T12:00:00");

function session(agentId: string, turns: number, startedAt: string): OsSessionSummary {
  return { agentId, turns, startedAt } as unknown as OsSessionSummary;
}

describe("squarify", () => {
  it("fills the box exactly, areas proportional to value", () => {
    const rects = squarify(
      [
        { id: "a", v: 60 },
        { id: "b", v: 30 },
        { id: "c", v: 10 },
      ],
      (item) => item.v,
      200,
      100,
    );
    expect(rects).toHaveLength(3);
    const totalArea = rects.reduce((sum, r) => sum + r.w * r.h, 0);
    expect(totalArea).toBeCloseTo(200 * 100, 6);
    const byId = new Map(rects.map((r) => [r.item.id, r.w * r.h]));
    expect(byId.get("a")!).toBeCloseTo(12000, 4);
    expect(byId.get("b")!).toBeCloseTo(6000, 4);
    expect(byId.get("c")!).toBeCloseTo(2000, 4);
  });

  it("keeps every tile inside the box with positive size", () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ id: String(i), v: 12 - i }));
    const rects = squarify(items, (item) => item.v, 960, 340);
    expect(rects).toHaveLength(12);
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.w).toBeGreaterThan(0);
      expect(r.h).toBeGreaterThan(0);
      expect(r.x + r.w).toBeLessThanOrEqual(960 + 0.001);
      expect(r.y + r.h).toBeLessThanOrEqual(340 + 0.001);
    }
  });

  it("drops empty boxes and zero values instead of drawing phantom tiles", () => {
    expect(squarify([{ v: 0 }], (i) => i.v, 100, 100)).toEqual([]);
    expect(squarify([{ v: 5 }], (i) => i.v, 0, 100)).toEqual([]);
    expect(squarify([], (i: { v: number }) => i.v, 100, 100)).toEqual([]);
  });
});

describe("workByAgent", () => {
  it("totals turns per agent inside the window, busiest first", () => {
    const sessions = [
      session("vela", 10, "2026-12-20T09:00:00"),
      session("vela", 5, "2026-12-22T09:00:00"),
      session("atlas", 40, "2026-12-01T09:00:00"),
      session("atlas", 99, "2026-11-01T09:00:00"), // outside the 30-day window
      session("ghost", 0, "2026-12-20T09:00:00"), // sessions but no reported turns
    ];
    /* ghost stays in the result (sessions counted); the component drops
       zero-value tiles per metric and falls back to sessions when no
       engine reports any turns at all */
    expect(workByAgent(sessions, 30, NOW)).toEqual([
      { agentId: "atlas", turns: 40, sessions: 1 },
      { agentId: "vela", turns: 15, sessions: 2 },
      { agentId: "ghost", turns: 0, sessions: 1 },
    ]);
  });

  it("skips unparsable stamps and future sessions", () => {
    const sessions = [
      session("vela", 7, "not-a-date"),
      session("vela", 7, "2027-01-01T09:00:00"),
    ];
    expect(workByAgent(sessions, 30, NOW)).toEqual([]);
  });
});
