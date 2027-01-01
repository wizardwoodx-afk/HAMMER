import { describe, expect, it } from "vitest";
import * as Catalog from "./index";

describe("SelfImpulse 200-component catalog", () => {
  it("exports all core component families without undefined symbols", () => {
    const names = Object.keys(Catalog);
    expect(names.length).toBeGreaterThanOrEqual(190);
    for (const name of names) {
      expect(typeof (Catalog as Record<string, unknown>)[name]).toBe("function");
    }
  });
});
