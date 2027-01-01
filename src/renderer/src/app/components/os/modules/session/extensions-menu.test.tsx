import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExtensionsMenu } from "./extensions-menu";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("@/lib/orbit-toast", () => ({ toast: Object.assign(vi.fn(), { error: toastError }) }));

type WindowWithBridge = { selfimpulse?: unknown };

function installBridge(bridge: Record<string, unknown>): void {
  (window as unknown as WindowWithBridge).selfimpulse = bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as WindowWithBridge).selfimpulse;
  toastError.mockReset();
});

async function openMcpFlyout(): Promise<void> {
  const user = userEvent.setup();
  render(<ExtensionsMenu />);
  await user.click(screen.getByRole("button", { name: "Extensions" }));
  const mcpRow = await screen.findByRole("menuitem", { name: /MCP/ });
  await user.hover(mcpRow);
}

describe("ExtensionsMenu MCP toggle", () => {
  it("reverts a failed MCP save and toasts the reason instead of discarding it", async () => {
    const saveSettings = vi.fn(async () => {
      throw new Error("settings write failed");
    });
    installBridge({
      listMcp: async () => [],
      listSkills: async () => [],
      marketplaceCatalog: async () => [],
      getSettings: async () => ({
        mcpServers: [{ id: "s1", name: "Local server", command: "node", args: [], enabled: true }],
      }),
      saveSettings,
    });

    await openMcpFlyout();
    const toggle = await screen.findByRole("switch", { name: "Enable Local server" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await userEvent.setup().click(toggle);

    /* optimistic flip goes to the bridge... */
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect((saveSettings.mock.calls[0] as unknown[])[0]).toMatchObject({
      mcpServers: [{ id: "s1", enabled: false }],
    });

    /* ...and a refused write comes back, with the reason said out loud */
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(String(toastError.mock.calls[0]?.[0])).toContain("Could not disable Local server");
    expect((toastError.mock.calls[0]?.[1] as { description?: string })?.description).toContain(
      "settings write failed",
    );
  });
});
