import { describe, expect, it } from "vitest";
import type { McpServerConfig, SkillSummary } from "@shared/types";
import type { OsConnector } from "@/lib/types/selfimpulse";
import {
  deriveCategories,
  discoverySubtitle,
  filterItems,
  humanizeCategory,
  mineCount,
  normalizeConnectors,
  normalizePlugins,
  normalizeSkills,
  recentInstalled,
  sectionize,
} from "./model";

const plugin = (over: Record<string, unknown>) => ({
  slug: "paper",
  name: "Paper",
  description: "Notes",
  category: "productivity",
  creatorName: "Paper",
  ...over,
});

describe("normalizePlugins", () => {
  it("marks installed rows from the catalog's own flag", () => {
    const [item] = normalizePlugins([plugin({ installed: true, installedAt: "2026-01-02" })]);
    expect(item?.mine).toBe(true);
    expect(item?.action).toEqual({ type: "installed" });
    expect(item?.statusLabel).toBe("Installed");
    expect(item?.date).toBe("2026-01-02");
  });

  it("requires authorization when the plugin declares auth entries", () => {
    const [item] = normalizePlugins([
      plugin({
        slug: "notion",
        name: "Notion",
        apps: [{ server: { auth: [{ id: "key", kind: "key", fields: [{ id: "api-key" }] }] } }],
      }),
    ]);
    expect(item?.action).toEqual({ type: "auth" });
    expect(item?.statusLabel).toBe("Authorization needed");
    expect(item?.mine).toBe(false);
  });

  it("offers a real install only to uninstalled plugins without auth", () => {
    const [item] = normalizePlugins([plugin({ slug: "context7", name: "Context7" })]);
    expect(item?.action).toEqual({ type: "install", slug: "context7" });
    expect(item?.statusLabel).toBeNull();
  });

  it("skips malformed rows and derives category/badge from real fields", () => {
    const items = normalizePlugins([
      null,
      "nope",
      plugin({ category: "data-analytics", creatorName: "Acme" }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]?.categoryLabel).toBe("Data Analytics");
    expect(items[0]?.badge).toBe("Acme");
    expect(items[0]?.verified).toBe(false);
    expect(items[0]?.featured).toBe(false);
  });

  it("honors verified/featured only when the row says so", () => {
    const [item] = normalizePlugins([plugin({ verified: true, featured: true })]);
    expect(item?.verified).toBe(true);
    expect(item?.featured).toBe(true);
  });
});

const skill = (over: Partial<SkillSummary>): SkillSummary => ({
  id: "demo",
  name: "Demo",
  description: "Does demo things",
  source: "local",
  files: 1,
  ...over,
});

describe("normalizeSkills", () => {
  it("ranks bundled first and labels sources honestly", () => {
    const items = normalizeSkills([
      skill({ id: "b", name: "Beta", source: "installed" }),
      skill({ id: "a", name: "Alpha", source: "bundled" }),
      skill({ id: "c", name: "Gamma", source: "local" }),
    ]);
    expect(items.map((i) => i.name)).toEqual(["Alpha", "Gamma", "Beta"]);
    expect(items.map((i) => i.categoryLabel)).toEqual(["Built-in", "Yours", "Installed"]);
    expect(items.map((i) => i.featured)).toEqual([true, false, false]);
    expect(items.every((i) => i.mine && i.action.type === "installed")).toBe(true);
  });
});

const bootConnector = (over: Partial<OsConnector>): OsConnector => ({
  id: "github",
  name: "GitHub",
  slug: "github",
  category: "developer",
  status: "available",
  glyph: "G",
  accentIndex: 0,
  description: "Code hosting",
  events: [],
  scopes: [],
  connectedAt: null,
  lastSyncAt: null,
  eventsPerMonth: 0,
  usedByAgents: [],
  vaulted: false,
  ...over,
});

const mcp = (over: Partial<McpServerConfig>): McpServerConfig => ({
  id: "mcp-1",
  name: "Files",
  command: "npx",
  args: ["-y", "server-filesystem"],
  enabled: true,
  ...over,
});

describe("normalizeConnectors", () => {
  it("maps boot statuses to honest actions", () => {
    const items = normalizeConnectors(
      [
        bootConnector({ status: "connected", vaulted: true }),
        bootConnector({ id: "slack", name: "Slack", slug: "slack", status: "error" }),
        bootConnector({ id: "notion", name: "Notion", slug: "notion", status: "available" }),
      ],
      [],
      new Map(),
    );
    expect(items[0]?.action).toEqual({ type: "installed" });
    expect(items[0]?.statusLabel).toBe("Connected");
    expect(items[0]?.badge).toBe("Vaulted");
    expect(items[0]?.mine).toBe(true);
    expect(items[1]?.action).toEqual({ type: "status" });
    expect(items[1]?.statusLabel).toBe("Error");
    expect(items[2]?.action).toEqual({ type: "open-connector", id: "notion" });
    expect(items[2]?.mine).toBe(false);
  });

  it("merges MCP servers with live status over the enabled flag", () => {
    const items = normalizeConnectors(
      [],
      [mcp({}), mcp({ id: "mcp-2", name: "Paused one", enabled: false })],
      new Map([["mcp-1", { id: "mcp-1", name: "Files", status: "ready", tools: [] }]]),
    );
    expect(items.map((i) => i.statusLabel)).toEqual(["Connected", "Paused"]);
    expect(items.every((i) => i.action.type === "manage-mcp" && i.mine)).toBe(true);
    expect(items[0]?.categoryLabel).toBe("Stdio");
    expect(items[0]?.description).toContain("server-filesystem");
  });
});

describe("deriveCategories / filterItems / sectionize", () => {
  const items = normalizePlugins([
    plugin({ slug: "a", name: "Alpha", category: "productivity", installed: true, installedAt: "2026-01-01" }),
    plugin({ slug: "b", name: "Beta", category: "productivity" }),
    plugin({ slug: "c", name: "Gamma", category: "design", description: "Draws" }),
    plugin({ slug: "d", name: "Delta", category: "design", featured: true }),
  ]);

  it("derives category chips from the data, counts first", () => {
    expect(deriveCategories(items)).toEqual([
      { label: "Design", count: 2 },
      { label: "Productivity", count: 2 },
    ]);
  });

  it("filters by query over name+description and by category chip", () => {
    expect(filterItems(items, "draw", "all").map((i) => i.name)).toEqual(["Gamma"]);
    expect(filterItems(items, "", "Design").map((i) => i.name)).toEqual(["Gamma", "Delta"]);
    expect(filterItems(items, "ALPHA", "all").map((i) => i.name)).toEqual(["Alpha"]);
  });

  it("puts dated rows first in New & noteworthy and keeps featured separate", () => {
    const { noteworthy, featured } = sectionize(items);
    expect(noteworthy[0]?.name).toBe("Alpha");
    /* Delta sits inside the first six, so it is shown once — above. */
    expect(featured).toEqual([]);
    const many = normalizePlugins([
      ...Array.from({ length: 7 }, (_, i) =>
        plugin({ slug: `f${i}`, name: `Filler ${i}`, category: "other" }),
      ),
      plugin({ slug: "star", name: "Star", category: "design", featured: true }),
    ]);
    expect(sectionize(many).featured.map((i) => i.name)).toEqual(["Star"]);
  });

  it("counts only mine rows and lists recent installs newest-first", () => {
    expect(mineCount(items)).toBe(1);
    const skills = normalizeSkills([skill({ updatedAt: "2026-02-01" })]);
    expect(recentInstalled([...items, ...skills]).map((i) => i.name)).toEqual([
      "Demo",
      "Alpha",
    ]);
  });
});

describe("discoverySubtitle / humanizeCategory", () => {
  it("builds the With-line from real categories only", () => {
    const items = normalizePlugins([
      plugin({ slug: "a", category: "productivity" }),
      plugin({ slug: "b", category: "design", name: "B" }),
      plugin({ slug: "c", category: "coding", name: "C" }),
      plugin({ slug: "d", category: "research", name: "D" }),
    ]);
    expect(discoverySubtitle("plugins", items)).toBe("With Coding, Design, Productivity +1 more");
    expect(discoverySubtitle("plugins", [])).toBe("Read live from the marketplace catalog");
    expect(discoverySubtitle("skills", [])).toBe("Read live from the skill library");
  });

  it("humanizes raw category slugs", () => {
    expect(humanizeCategory("data-analytics")).toBe("Data Analytics");
    expect(humanizeCategory("crm")).toBe("CRM");
    expect(humanizeCategory("  ")).toBe("");
  });
});
