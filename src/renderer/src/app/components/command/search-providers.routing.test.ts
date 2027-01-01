import { describe, expect, it, vi } from "vitest";
import { buildResults, type PaletteContext } from "./search-providers";

function ctx(over: Partial<PaletteContext> = {}): PaletteContext {
  return {
    setModule: vi.fn(),
    openSession: vi.fn(),
    toast: vi.fn(),
    ...over,
  };
}

describe("palette MCP routing", () => {
  it("sends an MCP entry to the MCP settings section, never General", () => {
    const openSettings = vi.fn();
    const results = buildResults("mcp", ctx({ openSettings }));
    const row = results.find((result) => result.id === "action-mcp");
    expect(row).toBeTruthy();

    row!.perform();
    expect(openSettings).toHaveBeenCalledWith("extensions");
    expect(openSettings).not.toHaveBeenCalledWith("general");
  });

  it("names the section instead of navigating when the host has no settings door", () => {
    const toast = vi.fn();
    const setModule = vi.fn();
    const results = buildResults("mcp", ctx({ toast, setModule }));
    const row = results.find((result) => result.id === "action-mcp");
    row!.perform();
    expect(setModule).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("MCP servers", "Open Settings → Extensions → MCPs");
  });
});
