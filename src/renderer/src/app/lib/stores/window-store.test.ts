/**
 * Restored window geometry must never pile up or leave the canvas:
 * previous-session layouts were captured on other canvas sizes, and
 * near-identical cascade positions stack into an unreadable pile.
 */
import { describe, expect, it } from "vitest";
import {
  MIN_WINDOW_H,
  MIN_WINDOW_W,
  sanitizeWindowSpecs,
  type WindowSpec,
} from "./window-store";

function spec(partial: Partial<WindowSpec>): WindowSpec {
  return {
    id: "win-1",
    moduleId: "home",
    title: "Home",
    x: 100,
    y: 80,
    w: 600,
    h: 400,
    z: 1,
    kind: "normal",
    ...partial,
  };
}

describe("sanitizeWindowSpecs", () => {
  it("de-overlaps panes restored at identical positions with a cascade", () => {
    const out = sanitizeWindowSpecs(
      [
        spec({ id: "win-1", moduleId: "home", x: 200, y: 150 }),
        spec({ id: "win-2", moduleId: "apps", x: 200, y: 150 }),
        spec({ id: "win-3", moduleId: "people", x: 204, y: 148 }),
        spec({ id: "win-4", moduleId: "docs", x: 500, y: 300 }),
      ],
      { w: 1440, h: 800 },
    );
    expect(out.map((w) => [w.x, w.y])).toEqual([
      [200, 150],
      [228, 178],
      [260, 204],
      [500, 300],
    ]);
  });

  it("clamps off-screen panes back into the canvas", () => {
    const out = sanitizeWindowSpecs(
      [spec({ x: 5000, y: -400, w: 4000, h: 2000 })],
      { w: 1440, h: 800 },
    );
    expect(out[0].w).toBeLessThanOrEqual(1440);
    expect(out[0].h).toBeLessThanOrEqual(800);
    expect(out[0].x).toBeGreaterThanOrEqual(8);
    expect(out[0].x).toBeLessThanOrEqual(1440 - 72);
    expect(out[0].y).toBeGreaterThanOrEqual(8);
    expect(out[0].y).toBeLessThanOrEqual(800 - 96);
    /* and a normal pane's FAR edge stays inside too — a titlebar grip
       alone let wide panes slide their Send disc past the window edge */
    const wide = sanitizeWindowSpecs([spec({ x: 900, y: 700, w: 606, h: 670 })], {
      w: 1000,
      h: 788,
    });
    expect(wide[0].x + wide[0].w).toBeLessThanOrEqual(1000);
    expect(wide[0].y + wide[0].h).toBeLessThanOrEqual(788);
  });

  it("enforces minimum pane size", () => {
    const out = sanitizeWindowSpecs([spec({ w: 10, h: 10 })], { w: 1440, h: 800 });
    expect(out[0].w).toBe(MIN_WINDOW_W);
    expect(out[0].h).toBe(MIN_WINDOW_H);
  });

  it("keeps maximized panes filling the canvas wherever they were", () => {
    const out = sanitizeWindowSpecs(
      [spec({ x: 300, y: 200, w: 500, h: 400, kind: "maximized" })],
      { w: 1200, h: 700 },
    );
    expect(out[0]).toMatchObject({ x: 0, y: 0, w: 1200, h: 700 });
  });

  it("dedupes by module keeping the highest z, and drops later duplicate ids", () => {
    const out = sanitizeWindowSpecs(
      [
        spec({ id: "win-1", moduleId: "home", z: 3, title: "stale copy" }),
        spec({ id: "win-1", moduleId: "apps", z: 9, title: "same id" }),
        spec({ id: "win-2", moduleId: "home", z: 7, title: "fresh copy" }),
      ],
      { w: 1440, h: 800 },
    );
    /* win-1/apps is dropped (duplicate id — corrupt state), win-1/home is
     * dropped (module duplicate, lower z). Only the fresh home pane stays. */
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe("fresh copy");
  });

  it("drops malformed specs and repairs bad kinds/numbers", () => {
    const out = sanitizeWindowSpecs(
      [
        spec({ id: "win-1", x: Number.NaN, y: undefined as never, kind: "sideways" as never }),
        null as never,
        { id: "win-2" } as never,
        spec({ id: "win-3", moduleId: "docs" }),
      ],
      { w: 1440, h: 800 },
    );
    expect(out).toHaveLength(2);
    expect(out[0].kind).toBe("normal");
    expect(Number.isFinite(out[0].x)).toBe(true);
    expect(Number.isFinite(out[0].y)).toBe(true);
  });

  it("does not cascade when asked to only clamp (live resize path)", () => {
    const out = sanitizeWindowSpecs(
      [
        spec({ id: "win-1", moduleId: "home", x: 200, y: 150 }),
        spec({ id: "win-2", moduleId: "apps", x: 200, y: 150 }),
      ],
      { w: 1440, h: 800 },
      { cascade: false },
    );
    expect(out.map((w) => [w.x, w.y])).toEqual([
      [200, 150],
      [200, 150],
    ]);
  });
});
