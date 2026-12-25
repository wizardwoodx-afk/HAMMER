import { describe, expect, it } from "vitest";
import {
  EMPTY_AGENT_SETTINGS_DATA,
  agentSettingsSignature,
  reconcileTextDraft,
  stableSignature,
  withMemoryFlag,
  type PublicSettingsView,
} from "./settings-data";

const SETTINGS = {
  memoryBehavior: { autoGenerate: true, global: false, project: true },
} as unknown as PublicSettingsView;

describe("stableSignature", () => {
  it("ignores object key order", () => {
    expect(stableSignature({ a: 1, b: { c: 2, d: 3 } })).toBe(
      stableSignature({ b: { d: 3, c: 2 }, a: 1 }),
    );
  });

  it("keeps array order significant", () => {
    expect(stableSignature([1, 2])).not.toBe(stableSignature([2, 1]));
  });

  it("changes when a nested value changes", () => {
    const before = stableSignature({ settings: { customInstructions: "" } });
    const after = stableSignature({ settings: { customInstructions: "new" } });
    expect(before).not.toBe(after);
  });

  it("survives cycles and undefined instead of throwing", () => {
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic.self = cyclic;
    expect(stableSignature(cyclic)).toContain("[cycle]");
    expect(stableSignature(undefined)).toBe("undefined");
  });
});

describe("agentSettingsSignature", () => {
  it("is equal for two reads that carry the same values", () => {
    const read = { ...EMPTY_AGENT_SETTINGS_DATA, routines: 2 };
    expect(agentSettingsSignature(read)).toBe(
      agentSettingsSignature({ ...EMPTY_AGENT_SETTINGS_DATA, routines: 2 }),
    );
  });

  it("differs when any read value differs", () => {
    expect(agentSettingsSignature(EMPTY_AGENT_SETTINGS_DATA)).not.toBe(
      agentSettingsSignature({ ...EMPTY_AGENT_SETTINGS_DATA, routines: 2 }),
    );
  });
});

describe("reconcileTextDraft", () => {
  it("keeps no draft when the field follows the saved value", () => {
    expect(reconcileTextDraft(null, "old")).toBeNull();
  });

  it("lets a clean draft follow an external change", () => {
    expect(reconcileTextDraft("old", "old")).toBeNull();
  });

  it("keeps a dirty draft exactly as typed", () => {
    expect(reconcileTextDraft("half-typed", "old")).toBe("half-typed");
  });
});

describe("withMemoryFlag", () => {
  it("overrides one flag and leaves the rest", () => {
    const next = withMemoryFlag(SETTINGS, "global", true);
    expect(next?.memoryBehavior).toEqual({
      autoGenerate: true,
      global: true,
      project: true,
    });
  });

  it("returns the same empty view when settings never loaded", () => {
    expect(withMemoryFlag(null, "global", true)).toBeNull();
  });
});
