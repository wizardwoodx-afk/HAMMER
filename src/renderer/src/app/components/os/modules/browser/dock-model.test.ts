import { describe, expect, it } from "vitest";
import type { ExplorerEntry } from "@shared/types";
import {
  addressIntent,
  browserPaneOf,
  childrenVisible,
  isDockedRight,
  matchesQuery,
  START_SURFACE,
  subtreeMatches,
  visibleEntries,
  type DirSnapshot,
} from "./dock-model";

function entry(name: string, relPath: string, kind: "file" | "directory"): ExplorerEntry {
  return { name, relPath, kind, size: 0, modifiedAt: "2026-12-18T00:00:00.000Z" };
}

const src = entry("src", "src", "directory");
const readme = entry("readme.md", "readme.md", "file");
const inner = entry("inner.ts", "src/inner.ts", "file");
const notes = entry("notes", "src/notes", "directory");

const dirs: Record<string, DirSnapshot> = {
  src: { entries: [inner, notes] },
};

describe("workspace tree filter", () => {
  it("matches names case-insensitively and lets an empty query through", () => {
    expect(matchesQuery("Readme.md", "")).toBe(true);
    expect(matchesQuery("Readme.md", "read")).toBe(true);
    expect(matchesQuery("Readme.md", "zip")).toBe(false);
  });

  it("finds a loaded descendant under a folder that does not match itself", () => {
    expect(subtreeMatches(src, "inner", dirs)).toBe(true);
    expect(subtreeMatches(src, "missing", dirs)).toBe(false);
    /* an unloaded folder only vouches for its own name */
    expect(subtreeMatches(entry("docs", "docs", "directory"), "inner", dirs)).toBe(false);
  });

  it("keeps a folder in the visible list when a loaded child matches", () => {
    expect(visibleEntries([src, readme], "inner", dirs)).toEqual([src]);
    expect(visibleEntries([src, readme], "", dirs)).toEqual([src, readme]);
  });

  it("renders children when expanded, or when a filter reveals a match", () => {
    expect(childrenVisible(src, new Set(), "", dirs)).toBe(false);
    expect(childrenVisible(src, new Set(["src"]), "", dirs)).toBe(true);
    expect(childrenVisible(src, new Set(), "inner", dirs)).toBe(true);
    expect(childrenVisible(readme, new Set(["readme.md"]), "", dirs)).toBe(false);
    /* an expanded folder still shows while its listing is loading */
    expect(childrenVisible(src, new Set(["src"]), "", { src: { entries: null, loading: true } })).toBe(true);
  });
});

describe("pane dock model", () => {
  it("finds the browser pane among the windows", () => {
    const windows = [{ moduleId: "session" }, { moduleId: "browser" }];
    expect(browserPaneOf(windows)).toEqual({ moduleId: "browser" });
    expect(browserPaneOf([{ moduleId: "session" }])).toBeNull();
  });

  it("reads a right-half pane as docked and a full-bleed one as not", () => {
    const canvas = { w: 1200 };
    expect(isDockedRight({ x: 600, w: 600, kind: "normal" }, canvas)).toBe(true);
    expect(isDockedRight({ x: 0, w: 1200, kind: "normal" }, canvas)).toBe(false);
    expect(isDockedRight({ x: 0, w: 1200, kind: "maximized" }, canvas)).toBe(false);
  });
});

describe("start surface", () => {
  it("is our own new-tab page, not a branded landing", () => {
    expect(START_SURFACE.kind).toBe("new-tab");
    expect(START_SURFACE.title).toBe("New tab");
    expect(`${START_SURFACE.title} ${START_SURFACE.searchPlaceholder}`).not.toMatch(
      /duckduckgo|bing|brave|google|startpage/i,
    );
  });

  it("routes a phrase through our search instead of a third-party search URL", () => {
    expect(addressIntent("how to cook rice")).toEqual({
      kind: "search",
      query: "how to cook rice",
    });
    expect(addressIntent("  cats   dogs ")).toEqual({ kind: "search", query: "cats dogs" });
    const intent = addressIntent("cats");
    expect(intent.kind).toBe("search");
    if (intent.kind === "search") expect(intent.query).not.toContain("duckduckgo");
  });

  it("still navigates real addresses", () => {
    expect(addressIntent("example.com")).toEqual({
      kind: "navigate",
      url: "https://example.com/",
    });
    expect(addressIntent("https://example.com/a?b=1")).toEqual({
      kind: "navigate",
      url: "https://example.com/a?b=1",
    });
    expect(addressIntent("localhost:3000")).toEqual({
      kind: "navigate",
      url: "https://localhost:3000/",
    });
  });

  it("reports empty input and unsupported schemes as errors", () => {
    expect(addressIntent("   ").kind).toBe("error");
    expect(addressIntent("mailto:someone@example.com").kind).toBe("error");
  });
});
