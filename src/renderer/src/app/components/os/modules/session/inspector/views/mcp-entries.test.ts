import { describe, expect, it } from "vitest";
import type { McpServerConfig, McpServerStatus } from "@shared/types";
import { deriveSkillEntries, mcpStatusLabel } from "./mcp-entries";

const server = (over: Partial<McpServerConfig>): McpServerConfig => ({
  id: "mcp-1",
  name: "Filesystem",
  transport: "stdio",
  command: "npx",
  args: ["-y", "@example/filesystem"],
  enabled: true,
  ...over,
});

const status = (over: Partial<McpServerStatus>): McpServerStatus => ({
  id: "mcp-1",
  name: "Filesystem",
  status: "ready",
  tools: [{ name: "read" }, { name: "write" }],
  ...over,
});

const skill = (over: { id?: string; slug?: string; name?: string; official?: boolean }) => ({
  id: over.id ?? "skill-1",
  slug: over.slug ?? "review",
  name: over.name ?? "Review",
  description: "Reviews code",
  official: over.official ?? false,
});

describe("deriveSkillEntries", () => {
  it("lists saved MCP servers with live status and tool count", () => {
    const entries = deriveSkillEntries([], [], [server({})], new Map([["mcp-1", status({})]]));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "mcp",
      name: "Filesystem",
      detail: "npx -y @example/filesystem",
      meta: "connected · 2 tools",
      enabled: true,
    });
  });

  it("falls back to the saved enabled flag when no live status exists", () => {
    const entries = deriveSkillEntries([], [], [server({ enabled: false })], new Map());
    expect(entries[0]).toMatchObject({ meta: "paused", enabled: false });
  });

  it("shows a remote server's endpoint, never a command line", () => {
    const entries = deriveSkillEntries(
      [],
      [],
      [server({ transport: "http", command: "", args: [], url: "https://mcp.example.test/mcp" })],
      new Map(),
    );
    expect(entries[0]?.detail).toBe("https://mcp.example.test/mcp");
  });

  it("marks a skill owned by an agent and a bundled one honestly", () => {
    const entries = deriveSkillEntries(
      [skill({ id: "s1", slug: "review", name: "Review" }), skill({ id: "s2", slug: "si-core", name: "Core", official: true })],
      [{ name: "Atlas", skills: ["review"] }],
      [],
      new Map(),
    );
    expect(entries[0]?.meta).toBe("agent: Atlas");
    expect(entries[1]?.meta).toBe("bundled");
  });

  it("caps the list at eight entries", () => {
    const servers = Array.from({ length: 6 }, (_, i) => server({ id: `mcp-${i}`, name: `S${i}` }));
    const skills = Array.from({ length: 6 }, (_, i) => skill({ id: `s-${i}`, slug: `s-${i}`, name: `K${i}` }));
    expect(deriveSkillEntries(skills, [], servers, new Map())).toHaveLength(8);
  });
});

describe("mcpStatusLabel", () => {
  it("reads the live status first and the saved flag otherwise", () => {
    expect(mcpStatusLabel(server({}), status({ status: "ready" }))).toBe("connected");
    expect(mcpStatusLabel(server({}), status({ status: "error" }))).toBe("error");
    expect(mcpStatusLabel(server({}), status({ status: "starting" }))).toBe("starting");
    expect(mcpStatusLabel(server({ enabled: true }), status({ status: "stopped" }))).toBe("disconnected");
    expect(mcpStatusLabel(server({ enabled: false }), undefined)).toBe("paused");
  });
});
