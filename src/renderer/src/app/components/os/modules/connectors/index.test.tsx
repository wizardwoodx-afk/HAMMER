/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectorsModule } from "./index";

const app = (slug: string, name: string, over = {}) => ({
  slug, name, description: `What ${name} does`, categories: [], connected: false, tools: 1, enabled: false,
  connectionStatus: "not_connected", connectable: true, ...over,
});
const api = { connectorsState: vi.fn(), connectConnectors: vi.fn(), disconnectConnectors: vi.fn(), saveConnectors: vi.fn() };
const has = (configured: boolean, ...toolkits: object[]) =>
  api.connectorsState.mockResolvedValue({ configured, enabled: true, userId: "u", toolkits, tools: [] });

beforeEach(() => {
  vi.stubGlobal("selfimpulse", api);
  (window as unknown as { selfimpulse: unknown }).selfimpulse = api;
  for (const fn of Object.values(api)) fn.mockReset();
});
afterEach(cleanup);

describe("Connected apps", () => {
  it("asks for the key once and connects nothing before it has one", async () => {
    has(false, app("gmail", "Gmail"));
    render(<ConnectorsModule />);
    expect(await screen.findByText("Add your Composio key once")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Connect/ }).disabled).toBe(true);
  });
  it("disconnects only on the second press", async () => {
    has(true, app("slack", "Slack", { connected: true, enabled: true, connectionStatus: "connected" }));
    render(<ConnectorsModule />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(api.disconnectConnectors).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Press again to disconnect" }));
    await waitFor(() => expect(api.disconnectConnectors).toHaveBeenCalledWith("slack"));
  });
  it("switching one app off keeps the others on", async () => {
    const on = { connected: true, enabled: true, connectionStatus: "connected" };
    has(true, app("slack", "Slack", on), app("gmail", "Gmail", on));
    render(<ConnectorsModule />);
    fireEvent.click(await screen.findByRole("switch", { name: "Let agents use Slack" }));
    await waitFor(() => expect(api.saveConnectors).toHaveBeenCalledWith({ toolkits: ["gmail"] }));
  });
  it("says plainly when a sign-in has run out", async () => {
    has(true, app("notion", "Notion", { connectionStatus: "error" }));
    render(<ConnectorsModule />);
    expect(await screen.findByText("The sign-in has run out. Connect it again.")).toBeTruthy();
  });
});
