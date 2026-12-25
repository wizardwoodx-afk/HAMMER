import { describe, expect, it } from "vitest";
import { AVATAR_COLOURS } from "../agent-avatar-data";
import { AVATAR_EXPRESSIONS, expressionForSeed } from "./expression-layer";
import { layeredLook } from "./layered-look";
import { coatCutAt, flattenPath, plushSvg } from "./plush-layer";
import { layerHash, layerIndex, layerPick } from "./seed";

const SEEDS = Array.from({ length: 200 }, (_, index) => `agent-${index}`);

describe("the layered seeds", () => {
  it("salts one seed per layer, stably", () => {
    expect(layerHash("vela", "expression")).toBe(layerHash("vela", "expression"));
    expect(layerHash("vela", "expression")).not.toBe(layerHash("vela", "crown"));
    expect(layerHash("vela", "expression")).not.toBe(layerHash("atlas", "expression"));
  });

  it("reads an empty table as index 0 and never leaves a table's range", () => {
    expect(layerIndex("x", "y", 0)).toBe(0);
    for (let index = 0; index < 200; index += 1) {
      expect(layerIndex(`s${index}`, "z", 7)).toBeLessThan(7);
      expect(layerIndex(`s${index}`, "z", 7)).toBeGreaterThanOrEqual(0);
    }
  });

  it("never picks a zero-weight entry and reaches every positive one", () => {
    const table = [
      { id: "never", weight: 0 },
      { id: "often", weight: 2 },
      { id: "sometimes", weight: 1 },
    ] as const;
    const seen = new Set<string>();
    for (const seed of SEEDS) seen.add(layerPick(seed, "slot", table).id);
    expect(seen.has("never")).toBe(false);
    expect(seen.has("often")).toBe(true);
    expect(seen.has("sometimes")).toBe(true);
  });
});

describe("the expression layer", () => {
  it("carries fourteen moods, each a distinct pose", () => {
    expect(AVATAR_EXPRESSIONS).toHaveLength(14);
    expect(new Set(AVATAR_EXPRESSIONS.map((entry) => entry.id)).size).toBe(14);
    expect(new Set(AVATAR_EXPRESSIONS.map((entry) => entry.label)).size).toBe(14);
    // One mood per pose: no two moods share an expression object.
    expect(new Set(AVATAR_EXPRESSIONS.map((entry) => entry.expression)).size).toBe(14);
  });

  it("holds one mood per seed, and reaches every mood", () => {
    expect(expressionForSeed("mate_vela")).toBe(expressionForSeed("mate_vela"));
    const seen = new Set(SEEDS.map((seed) => expressionForSeed(seed).id));
    expect(seen.size).toBe(14);
  });
});

describe("the layered look", () => {
  it("is the same look for the same seed and a different one across seeds", () => {
    expect(layeredLook("mate_vela")).toEqual(layeredLook("mate_vela"));
    expect(layeredLook("mate_vela")).not.toEqual(layeredLook("mate_atlas"));
  });

  it("lets a stored colour pin the palette while the rest still moves", () => {
    const mineral = AVATAR_COLOURS.find((entry) => entry.id === "mineral")!;
    const looks = Array.from({ length: 32 }, (_, index) => layeredLook(`pinned-${index}`, mineral));
    for (const look of looks) {
      expect(look.palette.id).toBe("mineral");
      expect(look.hue).toBe(mineral.hue);
    }
    expect(new Set(looks.map((look) => look.expression.id)).size).toBeGreaterThan(6);
  });
});

describe("the plush layer", () => {
  const flat =
    '<svg><g fill="url(#a)"><path d="M20 20H80V80H20Z"/><circle cx="50" cy="50" r="40"/></g><g fill="#000"/></svg>';
  const strands = (svg: string) => svg.match(/M[\d.]+ [\d.]+q/g)?.length ?? 0;

  it("reads every kind of outline the renderer draws", () => {
    expect(flattenPath("M0 0H10V10H0Z")).toEqual([[0, 0], [10, 0], [10, 10], [0, 10]]);
    expect(flattenPath("M0 0Q5 5 10 0").at(-1)).toEqual([10, 0]);
    expect(flattenPath("M0 0C0 5 10 5 10 0").at(-1)).toEqual([10, 0]);
  });

  it("combs the same coat for the same seed, thicker strands at small sizes", () => {
    const one = plushSvg(flat, "#7FA653", "vela", "id")!;
    expect(plushSvg(flat, "#7FA653", "vela", "id")).toBe(one);
    expect(plushSvg(flat, "#7FA653", "atlas", "id")).not.toBe(one);
    const short = plushSvg(flat, "#7FA653", "vela", "id", { cut: coatCutAt(18) })!;
    const full = plushSvg(flat, "#7FA653", "vela", "id", { cut: coatCutAt(148) })!;
    expect(strands(short)).toBeLessThan(strands(one));
    expect(strands(full)).toBeGreaterThan(strands(one));
  });

  it("looks two ways, and gives nothing for a drawing with no body", () => {
    expect(plushSvg(flat, "#7FA653", "vela", "id", { gaze: "ahead" })).not.toBe(
      plushSvg(flat, "#7FA653", "vela", "id", { gaze: "aside" }),
    );
    expect(plushSvg("<svg/>", "#7FA653", "vela", "id")).toBeNull();
  });
});
