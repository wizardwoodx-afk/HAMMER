import { describe, expect, it } from "vitest";
import { CAST_FACES } from "./cast";
import { drawFace } from "./draw";
import { faceForName, followsName, readFace, writeFace } from "./spec";

const RECORDED = [
  "heart.glaze.stern.tooth.cat.bow.sky",
  "squircle.glossy.slit.none.none.cap.persimmon",
  "round.fleece.bead.smile.cat.tie.cobalt",
  "hex.glass.wink.smirk.none.none.iris",
];

describe("the built-in cast", () => {
  it("is large and never repeats a face, even in another colour", () => {
    expect(CAST_FACES.length).toBeGreaterThanOrEqual(440);
    const looks = CAST_FACES.map(({ spec }) => [spec.body, spec.coat, spec.eyes, spec.ears, spec.wear].join());
    expect(new Set(looks).size).toBe(looks.length);
    expect(new Set(CAST_FACES.map((face) => face.name)).size).toBe(CAST_FACES.length);
  });

  it("draws every one, at every cut", () => {
    for (const { spec } of CAST_FACES) {
      for (const cut of ["full", "short"] as const) {
        const svg = drawFace(spec, "x", { cut });
        expect(svg).toContain("data-eyes");
        expect(svg).not.toMatch(/NaN|undefined|Infinity/);
      }
    }
  });
});

describe("a face from a name", () => {
  it("changes when one letter changes, and only then", () => {
    const names = ["m", "ma", "mar", "marl", "marlo", "marlow", "marlowe"];
    const faces = names.map((name) => writeFace(faceForName(name)));
    expect(new Set(faces).size).toBe(names.length);
    expect(writeFace(faceForName("Marlow "))).toBe(writeFace(faceForName("marlow")));
  });

  it("never changes when parts are added", () => {
    /* recorded before the trades were added: agents keep the face they have */
    expect(["Marlow", "Ledger", "Odette", "Pip"].map((name) => writeFace(faceForName(name)))).toEqual(RECORDED);
  });

  it("spreads over a crowd without repeats", () => {
    const crowd = Array.from({ length: 2000 }, (_, index) => writeFace(faceForName(`agent ${index}`)));
    expect(new Set(crowd).size).toBeGreaterThan(1990);
    expect(new Set(crowd.map((face) => face.split(".")[0])).size).toBe(18);
  });

  it("round-trips, and refuses what it does not know", () => {
    const spec = faceForName("ledger");
    expect(readFace(writeFace(spec, true))).toEqual(spec);
    expect(followsName(writeFace(spec, true))).toBe(true);
    expect(readFace("round.plush.slit")).toBeNull();
    expect(readFace("round.plush.slit.none.none.none.<svg>")).toBeNull();
  });
});
