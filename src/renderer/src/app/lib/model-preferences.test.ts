import { describe, expect, it } from "vitest";
import {
  CONTEXT_CAP_STOPS,
  DEFAULT_EFFORT,
  contextCapFor,
  effectiveWindow,
  effortFor,
  isFavorite,
  isModelHidden,
  isThinkingOn,
  modelPrefKey,
  readModelPreferences,
  setContextCap,
  setModelEffort,
  setModelThinking,
  toggleFavorite,
  toggleModelHidden,
} from "./model-preferences";

/* Model preferences law (WS4 + WS5): operator opinions about models —
   favorites, thinking, thinking effort, the context cap and picker visibility
   — live in ONE new localStorage key and never touch the frozen stores or the
   IPC surface. */
describe("model preferences", () => {
  it("keys one model by providerId::model", () => {
    expect(modelPrefKey("prov", "name")).toBe("prov::name");
  });

  it("pins and unpins favorites in the operator's pin order", () => {
    toggleFavorite("a::one");
    toggleFavorite("b::two");
    expect(readModelPreferences().favorites).toEqual(["a::one", "b::two"]);
    toggleFavorite("a::one");
    const prefs = readModelPreferences();
    expect(prefs.favorites).toEqual(["b::two"]);
    expect(isFavorite(prefs, "a::one")).toBe(false);
    toggleFavorite("b::two");
    expect(readModelPreferences().favorites).toEqual([]);
  });

  it("effort defaults to the model's own rung and clears back to it", () => {
    expect(DEFAULT_EFFORT).toBe("default");
    expect(effortFor(readModelPreferences(), "x::y")).toBe(DEFAULT_EFFORT);
    setModelEffort("x::y", "high");
    expect(effortFor(readModelPreferences(), "x::y")).toBe("high");
    setModelEffort("x::y", "xhigh");
    expect(effortFor(readModelPreferences(), "x::y")).toBe("xhigh");
    setModelEffort("x::y", null);
    expect(readModelPreferences().effort["x::y"]).toBeUndefined();
    expect(effortFor(readModelPreferences(), "x::y")).toBe(DEFAULT_EFFORT);
    /* medium is a real rung now, so it persists like any other */
    setModelEffort("x::y", "medium");
    expect(effortFor(readModelPreferences(), "x::y")).toBe("medium");
    setModelEffort("x::y", "max");
    setModelEffort("x::y", DEFAULT_EFFORT);
    expect(readModelPreferences().effort["x::y"]).toBeUndefined();
  });

  it("visibility hides and restores a model", () => {
    toggleModelHidden("a::one");
    expect(isModelHidden(readModelPreferences(), "a::one")).toBe(true);
    toggleModelHidden("a::one");
    expect(isModelHidden(readModelPreferences(), "a::one")).toBe(false);
  });

  it("thinking is on until it is switched off, and switching on clears it", () => {
    expect(isThinkingOn(readModelPreferences(), "t::one")).toBe(true);
    setModelThinking("t::one", false);
    expect(isThinkingOn(readModelPreferences(), "t::one")).toBe(false);
    expect(readModelPreferences().thinking["t::one"]).toBe(false);
    setModelThinking("t::one", true);
    expect(readModelPreferences().thinking["t::one"]).toBeUndefined();
    expect(isThinkingOn(readModelPreferences(), "t::one")).toBe(true);
  });

  it("the context cap bites only below the reported window", () => {
    expect(CONTEXT_CAP_STOPS).toEqual([200_000, 400_000, 1_000_000]);
    expect(contextCapFor(readModelPreferences(), "c::one")).toBeUndefined();
    setContextCap("c::one", 200_000);
    expect(contextCapFor(readModelPreferences(), "c::one")).toBe(200_000);
    expect(effectiveWindow(1_000_000, 200_000)).toBe(200_000);
    expect(effectiveWindow(128_000, 200_000)).toBe(128_000);
    expect(effectiveWindow(0, 400_000)).toBe(400_000);
    setContextCap("c::one", 1_000_000);
    expect(readModelPreferences().contextCap["c::one"]).toBeUndefined();
    setContextCap("c::one", 400_000);
    setContextCap("c::one", null);
    expect(readModelPreferences().contextCap["c::one"]).toBeUndefined();
  });
});
