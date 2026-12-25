import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_EFFORT,
  RECENT_LIMIT,
  clearRecentModels,
  effortLevel,
  readModelPreferences,
  recordRecentModel,
  setModelEffort,
} from "./model-preferences";

/* Recent + effort vocabulary law: the picker's Recent section is fed by the
   one preference store, newest first, deduped and capped; the six-rung view
   of a stored effort keeps every rung and the legacy spellings readable. */
describe("model preferences · recent and effort rungs", () => {
  afterEach(() => {
    clearRecentModels();
    setModelEffort("r::one", null);
  });

  it("records picks newest first, deduped, capped", () => {
    clearRecentModels();
    recordRecentModel("a::one");
    recordRecentModel("b::two");
    recordRecentModel("a::one");
    expect(readModelPreferences().recent).toEqual(["a::one", "b::two"]);
    for (let i = 0; i < RECENT_LIMIT + 2; i += 1) recordRecentModel(`c::${i}`);
    const recent = readModelPreferences().recent;
    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(recent[0]).toBe(`c::${RECENT_LIMIT + 1}`);
    expect(recent).not.toContain("b::two");
  });

  it("an empty key never enters Recents", () => {
    clearRecentModels();
    recordRecentModel("");
    expect(readModelPreferences().recent).toEqual([]);
  });

  it("clears the Recent list", () => {
    recordRecentModel("a::one");
    clearRecentModels();
    expect(readModelPreferences().recent).toEqual([]);
  });

  it("maps the stored effort onto the six rungs", () => {
    expect(effortLevel(DEFAULT_EFFORT)).toBe("default");
    expect(effortLevel("low")).toBe("low");
    expect(effortLevel("medium")).toBe("medium");
    expect(effortLevel("high")).toBe("high");
    expect(effortLevel("xhigh")).toBe("xhigh");
    expect(effortLevel("max")).toBe("max");
  });

  it("writes the six-rung vocabulary directly; Default clears the override", () => {
    setModelEffort("r::one", "max");
    expect(readModelPreferences().effort["r::one"]).toBe("max");
    setModelEffort("r::one", "default");
    expect(readModelPreferences().effort["r::one"]).toBeUndefined();
  });
});
