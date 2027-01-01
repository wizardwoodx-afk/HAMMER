import { describe, expect, it } from "vitest";
import {
  faceSizeFor,
  moveByKey,
  moveId,
  orderAgents,
  toggleWideId,
  type MatrixColumns,
} from "./agent-matrix";

const people = (...ids: string[]) => ids.map((id) => ({ id }));

describe("orderAgents", () => {
  it("puts placed tiles first in the owner's order, newcomers after in arrival order", () => {
    expect(orderAgents(people("a", "b", "c", "d"), ["c", "a"]).map((p) => p.id)).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
  });

  it("drops ids nobody has and keeps the roster order when nothing is placed", () => {
    expect(orderAgents(people("a", "b"), ["ghost"]).map((p) => p.id)).toEqual(["a", "b"]);
    expect(orderAgents(people("a", "b"), []).map((p) => p.id)).toEqual(["a", "b"]);
  });
});

describe("moveId and moveByKey", () => {
  const order = ["a", "b", "c", "d", "e", "f", "g", "h"];

  it("moves one tile to a clamped position", () => {
    expect(moveId(order, "a", 2)).toEqual(["b", "c", "a", "d", "e", "f", "g", "h"]);
    expect(moveId(order, "a", 99).at(-1)).toBe("a");
    expect(moveId(order, "h", -3).at(0)).toBe("h");
  });

  it("walks left/right by one and up/down by a row", () => {
    expect(moveByKey(order, "c", "ArrowRight", 3)).toEqual(moveId(order, "c", 3));
    expect(moveByKey(order, "c", "ArrowDown", 3)).toEqual(moveId(order, "c", 5));
    expect(moveByKey(order, "c", "ArrowUp", 3)).toEqual(moveId(order, "c", 0).length ? ["c", "a", "b", "d", "e", "f", "g", "h"] : []);
    expect(moveByKey(order, "c", "Home", 3)?.at(0)).toBe("c");
    expect(moveByKey(order, "c", "End", 3)?.at(-1)).toBe("c");
  });

  it("leaves other keys and unknown tiles alone", () => {
    expect(moveByKey(order, "c", "Enter", 3)).toBeNull();
    expect(moveByKey(order, "ghost", "ArrowRight", 3)).toBeNull();
    expect(moveId(order, "ghost", 0)).toEqual(order);
  });
});

describe("wide tiles and faces", () => {
  it("toggles wide on and off without duplicates", () => {
    expect(toggleWideId([], "a")).toEqual(["a"]);
    expect(toggleWideId(["a"], "a")).toEqual([]);
    expect(toggleWideId(["a"], "b")).toEqual(["a", "b"]);
  });

  it("shrinks faces as columns grow, and keeps wide tiles large", () => {
    const sizes: Record<MatrixColumns, number> = { 3: 50, 4: 44, 5: 38, 6: 34 };
    for (const cols of [3, 4, 5, 6] as MatrixColumns[]) {
      expect(faceSizeFor(cols, false)).toBe(sizes[cols]);
      expect(faceSizeFor(cols, true)).toBe(48);
    }
  });
});
