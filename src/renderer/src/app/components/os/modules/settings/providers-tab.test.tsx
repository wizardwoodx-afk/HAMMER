import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ProviderPublic, PublicSettings } from "@shared/types";
import { BACKBONE } from "@shared/providerPresets";
import { ProvidersTab } from "./providers-tab";

/* Settings → Providers law: a fresh owner lands on the working built-in
   model, not on a key form. The own-model path is collapsed but one click
   away, and the provider dialog can always be dismissed with "Set up later". */

const PROVIDER: ProviderPublic = {
  id: BACKBONE.providerId,
  name: BACKBONE.name,
  kind: BACKBONE.kind,
  baseUrl: BACKBONE.baseUrl,
  models: [BACKBONE.chatModel, BACKBONE.reasonerModel],
  enabled: true,
  hasKey: false,
};

const SETTINGS = {
  providers: [PROVIDER],
  mcpServers: [],
  connectors: { hasKey: false, enabled: true, toolkits: [], userId: "local" },
  channels: [],
  defaultProviderId: BACKBONE.providerId,
  defaultModel: BACKBONE.defaultModel,
  defaultPermissionMode: "auto",
  engineMode: "engine",
  customInstructions: "",
  allowShell: false,
  onboardingComplete: false,
  agentName: "",
  governance: {},
} as unknown as PublicSettings;

function installBridge(settings: PublicSettings = SETTINGS): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    getSettings: async () => settings,
    saveSettings: async () => settings,
  };
}

beforeEach(() => installBridge());

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("providers settings tab", () => {
  it("leads with the ready built-in model and keeps the own-model path collapsed", async () => {
    render(<ProvidersTab providers={[]} />);
    await screen.findByRole("heading", { name: "Ready to go" });
    expect(screen.getByText(/The built-in model works right now/)).toBeTruthy();

    const toggle = screen.getByRole("button", { name: /Use your own model/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("providers-own-model")?.hidden).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const region = document.getElementById("providers-own-model");
    expect(region?.hidden).toBe(false);
    expect(within(region as HTMLElement).getByText("Built-in access")).toBeTruthy();
  });

  it("opens the provider dialog with a Set up later escape and an Advanced disclosure", async () => {
    render(<ProvidersTab providers={[]} />);
    await screen.findByRole("heading", { name: "Ready to go" });
    fireEvent.click(screen.getByRole("button", { name: /Use your own model/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Use your own model")).toBeTruthy();
    expect(document.getElementById("provider-advanced")?.hidden).toBe(true);

    fireEvent.click(within(dialog).getByRole("button", { name: /^Advanced/ }));
    expect(document.getElementById("provider-advanced")?.hidden).toBe(false);
    expect(within(dialog).getByLabelText("API shape")).toBeTruthy();
    expect(within(dialog).getByLabelText(/Web address/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Set up later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names the shipped provider and its model in the ready state", async () => {
    render(<ProvidersTab providers={[]} />);
    await screen.findByRole("heading", { name: "Ready to go" });
    expect(screen.getByText(`${BACKBONE.name} · ${BACKBONE.defaultModel}`)).toBeTruthy();
  });

  it("never blocks enabling the shipped provider on a key", async () => {
    const paused = {
      ...SETTINGS,
      providers: [{ ...PROVIDER, enabled: false }],
    } as unknown as PublicSettings;
    const saveSettings = vi.fn(async () => paused);
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      getSettings: async () => paused,
      saveSettings,
    };
    render(<ProvidersTab providers={[]} />);
    const toggle = await screen.findByRole("switch", { name: `Enable ${BACKBONE.name}` });
    fireEvent.click(toggle);
    await waitFor(() => expect(saveSettings).toHaveBeenCalled());
  });
});
