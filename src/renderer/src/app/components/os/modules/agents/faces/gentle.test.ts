import { describe, expect, it } from "vitest";
import { CAST_FACES } from "./cast";
import { HOME_COMPANIONS, WORK_SPECIALISTS, faceForMode, gentleSetForMode } from "./gentle";
import { faceForName, isGentleFace, readFace, uniqueRandomFace } from "./spec";

describe("the gentle sets (round twenty-five)", () => {
  it("every curated face parses and carries no harsh part", () => {
    for (const entry of [...HOME_COMPANIONS, ...WORK_SPECIALISTS]) {
      const spec = readFace(entry.face);
      expect(spec, entry.face).not.toBeNull();
      expect(isGentleFace(spec!), entry.face).toBe(true);
    }
  });

  it("the two sets never share a look or a name", () => {
    const homeLooks = HOME_COMPANIONS.map((f) => f.face.split(".").filter((_, i) => [0, 1, 2, 4, 5].includes(i)).join(","));
    const workLooks = WORK_SPECIALISTS.map((f) => f.face.split(".").filter((_, i) => [0, 1, 2, 4, 5].includes(i)).join(","));
    expect(new Set(homeLooks).size).toBe(homeLooks.length);
    expect(new Set(workLooks).size).toBe(workLooks.length);
    expect(homeLooks.some((look) => workLooks.includes(look))).toBe(false);
    const names = [...HOME_COMPANIONS, ...WORK_SPECIALISTS].map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("faceForMode deals deterministically from the right set", () => {
    expect(faceForMode("Marlow", "home")).toEqual(faceForMode("marlow ", "home"));
    expect(HOME_COMPANIONS).toContainEqual(faceForMode("Marlow", "home"));
    expect(WORK_SPECIALISTS).toContainEqual(faceForMode("Marlow", "work"));
    expect(gentleSetForMode("home")).toBe(HOME_COMPANIONS);
    expect(gentleSetForMode("work")).toBe(WORK_SPECIALISTS);
  });

  it("every face the app grows or deals is gentle", () => {
    for (let i = 0; i < 300; i++) {
      expect(isGentleFace(faceForName(`agent ${i}`))).toBe(true);
      expect(isGentleFace(uniqueRandomFace(undefined, `deal-${i}`))).toBe(true);
    }
  });

  it("the whole cast carries no harsh part", () => {
    for (const { name, spec } of CAST_FACES) {
      expect(isGentleFace(spec), name).toBe(true);
    }
  });
});
