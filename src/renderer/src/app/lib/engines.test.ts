import { afterEach, describe, expect, it } from "vitest";
import { engineDisplayName } from "@shared/engines";
import { engineForMode, modeEngineName, resetEngineCache, loadEngines } from "./engines";

afterEach(() => {
  resetEngineCache();
  delete (globalThis as { window?: unknown }).window;
});

describe("engineForMode", () => {
  it("maps cowork to work and everything else to personal", () => {
    expect(engineForMode("cowork")).toBe("work");
    expect(engineForMode("chat")).toBe("personal");
    expect(engineForMode(undefined)).toBe("personal");
    expect(engineForMode("something-else")).toBe("personal");
  });
});

describe("modeEngineName", () => {
  it("resolves display names from the shared registry", () => {
    // The registry is the one source of display names; the mapping above decides which.
    expect(modeEngineName("cowork")).toBe(engineDisplayName(engineForMode("cowork")));
    expect(modeEngineName("chat")).toBe(engineDisplayName(engineForMode("chat")));
    expect(modeEngineName("chat")).not.toBe(modeEngineName("cowork"));
    expect(modeEngineName("chat").length).toBeGreaterThan(0);
  });
});

describe("loadEngines", () => {
  it("resolves an empty list without a desktop bridge", async () => {
    await expect(loadEngines()).resolves.toEqual([]);
  });

  it("reads through the bridge once and caches", async () => {
    let calls = 0;
    const engines = [
      { id: "personal", displayName: "Home" },
      { id: "work", displayName: "Work" },
    ];
    (globalThis as { window?: unknown }).window = {
      selfimpulse: {
        engines: {
          list: async () => {
            calls += 1;
            return engines;
          },
        },
      },
    };
    await expect(loadEngines()).resolves.toEqual(engines);
    await expect(loadEngines()).resolves.toEqual(engines);
    expect(calls).toBe(1);
  });

  it("degrades to an empty list when the bridge throws", async () => {
    (globalThis as { window?: unknown }).window = {
      selfimpulse: {
        engines: {
          list: async () => {
            throw new Error("ipc down");
          },
        },
      },
    };
    await expect(loadEngines()).resolves.toEqual([]);
  });
});
