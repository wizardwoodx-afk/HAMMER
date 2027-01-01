/**
 * Level-algebra tests — the ladder's total order, one-step promotion
 * semantics (never absolute, unlock escalates into refusal), strength
 * mapping and the level-predicate helpers.
 */

import { describe, expect, it } from "vitest";
import {
  LEVEL_ORDER,
  escalate,
  isAutoLevel,
  isExternalLevel,
  isRefusalLevel,
  levelIndex,
  strengthFor,
} from "@/main/os/policy";

describe("LEVEL_ORDER", () => {
  it("ranks free < notify < confirm < unlock < never", () => {
    expect(LEVEL_ORDER).toEqual(["free", "notify", "confirm", "unlock", "never"]);
    expect(levelIndex("free")).toBeLessThan(levelIndex("notify"));
    expect(levelIndex("notify")).toBeLessThan(levelIndex("confirm"));
    expect(levelIndex("confirm")).toBeLessThan(levelIndex("unlock"));
    expect(levelIndex("unlock")).toBeLessThan(levelIndex("never"));
  });
});

describe("escalate", () => {
  it("promotes exactly one level up and carries the reason", () => {
    expect(escalate("free", "untrusted provenance")).toEqual({ level: "notify", reason: "untrusted provenance" });
    expect(escalate("notify", "why").level).toBe("confirm");
    expect(escalate("confirm", "why").level).toBe("unlock");
    expect(escalate("unlock", "why").level).toBe("never");
    expect(escalate("free", "why").reason).toBe("why");
  });

  it("'never' is absolute — it never moves", () => {
    expect(escalate("never", "why")).toEqual({ level: "never", reason: "why" });
  });
});

describe("strengthFor", () => {
  it("maps confirm -> single and unlock -> with_unlock", () => {
    expect(strengthFor("confirm")).toBe("single");
    expect(strengthFor("unlock")).toBe("with_unlock");
  });

  it("returns null for levels that need no approval interaction", () => {
    expect(strengthFor("free")).toBeNull();
    expect(strengthFor("notify")).toBeNull();
    expect(strengthFor("never")).toBeNull();
  });
});

describe("level predicates", () => {
  it("external levels are exactly confirm and unlock", () => {
    expect(isExternalLevel("confirm")).toBe(true);
    expect(isExternalLevel("unlock")).toBe(true);
    expect(isExternalLevel("free")).toBe(false);
    expect(isExternalLevel("notify")).toBe(false);
    expect(isExternalLevel("never")).toBe(false);
  });

  it("auto levels are exactly free and notify", () => {
    expect(isAutoLevel("free")).toBe(true);
    expect(isAutoLevel("notify")).toBe(true);
    expect(isAutoLevel("confirm")).toBe(false);
    expect(isAutoLevel("unlock")).toBe(false);
    expect(isAutoLevel("never")).toBe(false);
  });

  it("refusal level is exactly never", () => {
    expect(isRefusalLevel("never")).toBe(true);
    expect(isRefusalLevel("free")).toBe(false);
    expect(isRefusalLevel("confirm")).toBe(false);
  });
});
