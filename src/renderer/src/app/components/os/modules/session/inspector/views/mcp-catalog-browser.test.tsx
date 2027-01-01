import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { McpMarketDetail, McpMarketSearchResult } from "@shared/types";
import { McpCatalogBrowser } from "./mcp-catalog-browser";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

const item: McpMarketSearchResult = {
  id: "filesystem",
  name: "Filesystem",
  description: "Read and write files on this machine.",
  author: "example",
  version: "1.0.0",
  installs: 1200,
  connectionType: "stdio",
  validated: true,
  manifestUrl: "https://market.test/filesystem",
  siteUrl: "https://market.test/filesystem",
  tools: [],
};

const detail: McpMarketDetail = {
  ...item,
  deployment: { transport: "stdio", command: "npx", args: ["-y", "@example/filesystem"] },
  systemDependencies: [],
};

function install(patch: Record<string, unknown>) {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = patch;
}

describe("MCP catalog browser", () => {
  it("starts with no invented rows and searches the real market", async () => {
    const searchMcpMarket = vi.fn(async () => [item]);
    install({ searchMcpMarket });
    render(<McpCatalogBrowser />);

    expect(screen.getByText(/Search the community marketplace/)).toBeTruthy();
    expect(screen.queryByText("Filesystem")).toBeNull();

    fireEvent.change(screen.getByLabelText("Search the MCP marketplace"), {
      target: { value: "files" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(await screen.findByText("Filesystem")).toBeTruthy();
    expect(searchMcpMarket).toHaveBeenCalledWith("files");
    expect(screen.getByText(/1,200 installs/)).toBeTruthy();
  });

  it("reads a manifest and installs it through the bridge", async () => {
    const readMcpMarket = vi.fn(async () => detail);
    const installMcpMarket = vi.fn(async () => ({
      config: {
        id: "market_filesystem",
        name: "Filesystem",
        transport: "stdio" as const,
        command: "npx",
        args: ["-y", "@example/filesystem"],
        enabled: true,
      },
      statuses: [
        {
          id: "market_filesystem",
          name: "Filesystem",
          status: "ready" as const,
          tools: [{ name: "read" }, { name: "write" }],
        },
      ],
      installed: true,
      updated: false,
    }));
    const onInstalled = vi.fn();
    install({ searchMcpMarket: vi.fn(async () => [item]), readMcpMarket, installMcpMarket });
    render(<McpCatalogBrowser onInstalled={onInstalled} />);

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByText("Filesystem"));
    expect(await screen.findByText("npx -y @example/filesystem")).toBeTruthy();
    expect(readMcpMarket).toHaveBeenCalledWith("filesystem");

    fireEvent.click(screen.getByRole("button", { name: "Add to workspace" }));
    await waitFor(() => expect(onInstalled).toHaveBeenCalledTimes(1));
    expect(installMcpMarket).toHaveBeenCalledWith("filesystem");
    expect(await screen.findByText(/Added Filesystem · 2 tools connected/)).toBeTruthy();
  });

  it("says so plainly when the bridge is unavailable", async () => {
    render(<McpCatalogBrowser />);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "This desktop build does not expose the MCP marketplace.",
    );
  });

  it("surfaces a failed search instead of an empty shelf", async () => {
    install({ searchMcpMarket: vi.fn(async () => Promise.reject(new Error("offline"))) });
    render(<McpCatalogBrowser />);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("offline"));
  });

  it("shows an honest empty result instead of a shelf", async () => {
    install({ searchMcpMarket: vi.fn(async () => []) });
    render(<McpCatalogBrowser />);
    fireEvent.change(screen.getByLabelText("Search the MCP marketplace"), {
      target: { value: "zzz" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText(/No servers match/)).toBeTruthy();
  });
});
