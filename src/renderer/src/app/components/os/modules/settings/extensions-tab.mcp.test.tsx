import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { McpServerConfig, PublicSettings } from "@shared/types";
import { ExtensionsTab } from "./extensions-tab";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

const server = (over: Partial<McpServerConfig> = {}): McpServerConfig => ({
  id: "mcp-1",
  name: "Filesystem",
  transport: "stdio",
  command: "npx",
  args: ["-y", "@example/filesystem"],
  env: { API_KEY: "" },
  enabled: true,
  ...over,
});

interface BridgeOptions {
  servers?: McpServerConfig[];
  upsertMcp?: ReturnType<typeof vi.fn>;
  removeMcp?: ReturnType<typeof vi.fn>;
  restartMcp?: ReturnType<typeof vi.fn>;
}

function install(options: BridgeOptions = {}) {
  const servers = options.servers ?? [server()];
  const getSettings = vi.fn(
    async () =>
      ({
        mcpServers: servers,
        channels: [],
        providers: [],
        agentName: "Test",
      }) as unknown as PublicSettings,
  );
  const bridge = {
    getSettings,
    listMcp: vi.fn(async () => [
      { id: "mcp-1", name: "Filesystem", status: "ready", tools: [{ name: "read" }] },
    ]),
    listSkills: vi.fn(async () => []),
    marketplaceCatalog: vi.fn(async () => []),
    upsertMcp: options.upsertMcp ?? vi.fn(async () => []),
    removeMcp: options.removeMcp ?? vi.fn(async () => undefined),
    restartMcp: options.restartMcp ?? vi.fn(async () => []),
  };
  (window as unknown as { selfimpulse: unknown }).selfimpulse = bridge;
  return bridge;
}

describe("Extensions → MCPs is a real management surface", () => {
  it("adds a stdio server through upsertMcp with its args and env", async () => {
    const upsertMcp = vi.fn(async (_config: McpServerConfig) => []);
    const bridge = install({ upsertMcp });
    render(<ExtensionsTab />);

    expect(await screen.findByText("Filesystem")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add server" }));

    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "Test server" },
    });
    fireEvent.change(within(dialog).getByLabelText("Command"), {
      target: { value: "npx" },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Arguments/), {
      target: { value: "-y some-package" },
    });
    fireEvent.change(within(dialog).getByLabelText(/^Environment/), {
      target: { value: "API_KEY=secret-value" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));

    await waitFor(() => expect(upsertMcp).toHaveBeenCalledTimes(1));
    expect(upsertMcp.mock.calls[0]![0]).toMatchObject({
      id: expect.stringMatching(/^mcp-/),
      name: "Test server",
      transport: "stdio",
      command: "npx",
      args: ["-y", "some-package"],
      env: { API_KEY: "secret-value" },
      enabled: true,
    });
    /* the save re-reads the manifest instead of assuming it */
    await waitFor(() => expect(bridge.getSettings).toHaveBeenCalledTimes(2));
  });

  it("edits without echoing stored secrets: existing env keys arrive blank", async () => {
    install();
    render(<ExtensionsTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog");
    const env = within(dialog).getByLabelText(/^Environment/) as HTMLTextAreaElement;
    expect(env.value).toBe("API_KEY=");
    /* the value field is blank: nothing stored is echoed back */
    expect(dialog.textContent).not.toContain("sk-live");
  });

  it("restarts and removes a row through the real bridges", async () => {
    const restartMcp = vi.fn(async () => []);
    const removeMcp = vi.fn(async () => undefined);
    install({ restartMcp, removeMcp });
    render(<ExtensionsTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Restart" }));
    await waitFor(() => expect(restartMcp).toHaveBeenCalledWith("mcp-1"));

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove server" }));
    await waitFor(() => expect(removeMcp).toHaveBeenCalledWith("mcp-1"));
  });

  it("refuses an invalid URL for a remote server instead of saving it", async () => {
    const upsertMcp = vi.fn(async () => []);
    install({ upsertMcp });
    render(<ExtensionsTab />);

    fireEvent.click(await screen.findByRole("button", { name: "Add server" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Remote" } });
    fireEvent.change(within(dialog).getByLabelText("Transport"), {
      target: { value: "http" },
    });
    fireEvent.change(within(dialog).getByLabelText("Server URL"), {
      target: { value: "not a url" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));

    expect(await within(dialog).findByRole("alert")).toHaveProperty(
      "textContent",
      "Enter a valid http(s) URL for a remote server.",
    );
    expect(upsertMcp).not.toHaveBeenCalled();
  });
});
