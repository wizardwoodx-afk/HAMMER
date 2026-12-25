import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse, type SettingsTab } from "@/lib/stores/os-store";
import { SettingsModule } from "./index";

beforeEach(() => {
  useOsBoot.setState({
    loaded: {
      providers: true,
      skills: true,
      agents: true,
      connectors: true,
      sessions: true,
    },
    loading: false,
    error: null,
  });
  useSelfImpulse.setState({ settingsTab: "general" });
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function rail() {
  return within(screen.getByRole("complementary", { name: "Settings navigation" }));
}

describe("settings rail routing", () => {
  it.each<[SettingsTab, RegExp, () => HTMLElement]>([
    ["general", /^General\b/, () => screen.getByText("Default model")],
    ["connections", /^Connections\b/, () => screen.getByText("MCP servers")],
    ["extensions", /^Extensions\b/, () => screen.getByRole("tab", { name: /MCPs/ })],
    ["skills", /^Skills\b/, () => screen.getByRole("button", { name: /New skill/ })],
  ])("opens %s on its own section", (tab, railLabel, marker) => {
    render(<SettingsModule />);
    fireEvent.click(rail().getByRole("button", { name: railLabel }));
    expect(useSelfImpulse.getState().settingsTab).toBe(tab);
    expect(marker()).toBeTruthy();
  });

  it("says what is local without claiming nothing leaves the device", () => {
    render(<SettingsModule />);
    const nav = within(
      screen.getByRole("complementary", { name: "Settings navigation" }),
    );
    expect(nav.getByText(/stored on this device/i)).toBeTruthy();
    expect(nav.getByText(/go to the model you choose/i)).toBeTruthy();
    expect(screen.queryByText(/Everything stays on this device/i)).toBeNull();
  });

  it("never silently renders Billing for an unknown tab", () => {
    useSelfImpulse.setState({ settingsTab: "not-a-tab" as SettingsTab });
    render(<SettingsModule />);
    expect(screen.getByText(/has no settings page in this build/)).toBeTruthy();
  });
});
