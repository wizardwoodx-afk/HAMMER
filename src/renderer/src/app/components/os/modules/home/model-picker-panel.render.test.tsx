import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { BACKBONE } from "@shared/providerPresets";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import {
  clearRecentModels,
  isFavorite,
  modelPrefKey,
  readModelPreferences,
  setModelEffort,
  setModelThinking,
  toggleFavorite,
} from "@/lib/model-preferences";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  EFFORT_CHOICES,
  ModelPickerPanel,
  capabilityLabels,
  effortChoicesFor,
  effortLabel,
  modelMetaLine,
} from "./model-picker-panel";

/* Behaviour law for the palette: real rows from the props, a Recent section
   fed by the shared store, provider sections, roving focus, Enter / ⌘1-9
   picks, Ctrl F favorites, Esc one level at a time, and a context menu that
   follows the row in hand with effort rows and an honest metadata footer. */

function provider(id: string, name: string, over: Partial<OsProvider> = {}): OsProvider {
  return {
    id,
    name,
    slug: id,
    status: "connected",
    authKind: "api_key",
    hasCredential: true,
    defaultBaseUrl: "",
    modelsCount: 0,
    spendMonth: 0,
    latencyMs: 0,
    uptime: 1,
    docsUrl: "",
    glyph: (name.trim()[0] ?? "P").toUpperCase(),
    category: "major",
    ...over,
  };
}

function model(providerId: string, name: string, over: Partial<OsModel> = {}): OsModel {
  return {
    id: `${providerId}:${name}`,
    name,
    providerId,
    contextWindow: 0,
    maxOutputTokens: 0,
    pricing: { input: 0, output: 0 },
    speedTokensPerSec: 0,
    capabilities: [],
    tier: "balanced",
    releasedAt: new Date(0).toISOString(),
    ...over,
  };
}

const ALPHA_KEY = modelPrefKey("acme", "Alpha");
const BETA_KEY = modelPrefKey("acme", "Beta");
const GAMMA_KEY = modelPrefKey("local", "Gamma");

function resetPreferences(): void {
  clearRecentModels();
  for (const key of [ALPHA_KEY, BETA_KEY, GAMMA_KEY]) {
    setModelEffort(key, null);
    setModelThinking(key, true);
    if (isFavorite(readModelPreferences(), key)) toggleFavorite(key);
  }
}

function setup(overrides: Partial<ModelPickerPanelProps> = {}) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  const models = [
    model("acme", "Alpha", {
      capabilities: ["text", "tools", "reasoning"],
      contextWindow: 200_000,
    }),
    model("acme", "Beta"),
    model("local", "Gamma", { tier: "local" }),
  ];
  const providers = [
    provider("acme", "Acme Labs"),
    provider("local", "Local Server", { defaultBaseUrl: "http://127.0.0.1:11434/v1" }),
  ];
  const props: ModelPickerPanelProps = {
    models,
    providers,
    effective: models[0],
    defaultModelId: models[1]?.id,
    onSelect,
    onClose,
    ...overrides,
  };
  const view = render(<ModelPickerPanel {...props} />);
  return { ...view, onSelect, onClose, models, providers };
}

type ModelPickerPanelProps = Parameters<typeof ModelPickerPanel>[0];

beforeEach(resetPreferences);
afterEach(() => {
  cleanup();
  resetPreferences();
});

describe("model picker panel behaviour", () => {
  it("groups the real rows under their provider labels", () => {
    setup();
    expect(screen.getByRole("group", { name: "Acme Labs" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Local Server" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Gamma, Local Server/ })).toBeTruthy();
  });

  it("marks the workspace default and the selected route", () => {
    setup();
    const alpha = screen.getByRole("button", { name: /^Alpha, Acme Labs/ });
    expect(alpha.getAttribute("aria-pressed")).toBe("true");
    const beta = screen.getByRole("button", { name: /^Beta, Acme Labs, workspace default/ });
    expect(beta.getAttribute("aria-pressed")).toBe("false");
  });

  it("wears the Free badge only on a local endpoint", () => {
    setup();
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Gamma, Local Server, free/ })).toBeTruthy();
  });

  it("filters rows by the search text", () => {
    setup();
    const input = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.change(input, { target: { value: "gamma" } });
    expect(screen.queryByRole("button", { name: /^Alpha/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Gamma/ })).toBeTruthy();
  });

  it("narrows the list with the filters behind the sliders", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Filter models" }));
    fireEvent.click(screen.getByRole("button", { name: "Free" }));
    expect(screen.queryByRole("button", { name: /^Alpha/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Gamma/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Thinks" }));
    expect(screen.getByText("No models match that.")).toBeTruthy();
  });

  it("offers the add and settings keys in the search header", () => {
    setup();
    const moduleBefore = useSelfImpulse.getState().activeModule;
    fireEvent.click(screen.getByRole("button", { name: "Add a model" }));
    expect(useSelfImpulse.getState().activeModule).toBe("settings");
    expect(useSelfImpulse.getState().settingsTab).toBe("models");
    if (moduleBefore !== "settings") {
      act(() => useSelfImpulse.getState().setModule(moduleBefore));
    }
  });

  it("roves focus with the arrows: search → rows → back to search", () => {
    setup();
    const input = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Alpha/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Beta/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Alpha/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(input);
  });

  it("Enter in the search picks the active row", () => {
    const { onSelect, models } = setup();
    const input = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(models[0]);
  });

  it("⌘/Ctrl+1..9 picks the first nine visible rows", () => {
    const { onSelect, models } = setup();
    const input = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.keyDown(input, { key: "2", ctrlKey: true });
    expect(onSelect).toHaveBeenCalledWith(models[1]);
  });

  it("Esc clears a search first, then closes the panel", () => {
    const { onClose } = setup();
    const input = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.change(input, { target: { value: "beta" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("picking a model records it in Recent, newest first", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /^Beta, Acme Labs/ }));
    const recent = screen.getByRole("group", { name: "Recent" });
    expect(within(recent).getByRole("button", { name: /^Beta, Acme Labs/ })).toBeTruthy();
    fireEvent.click(
      screen.getAllByRole("button", { name: /^Gamma, Local Server/ })[0]!,
    );
    expect(readModelPreferences().recent[0]).toBe(GAMMA_KEY);
    expect(readModelPreferences().recent[1]).toBe(BETA_KEY);
    /* the recent row keeps its provider label and honest Free badge */
    expect(within(recent).getByText("Local Server")).toBeTruthy();
    expect(within(recent).getByText("Free")).toBeTruthy();
  });

  it("the context menu follows the row in hand and is honest about capability", () => {
    setup({ effective: undefined });
    const details = screen.getByRole("complementary", { name: "Model details" });
    /* the first row is a reasoning model: five horizontal effort levels */
    for (const label of ["Low", "Medium", "High", "Extra high", "Maximum"]) {
      expect(within(details).getByRole("button", { name: label })).toBeTruthy();
    }
    expect(effortChoicesFor(model("p", "m", { capabilities: ["reasoning"] }))).toBe(
      EFFORT_CHOICES,
    );
    expect(effortChoicesFor(model("p", "m"))).toEqual([]);
    /* arrow to Beta, which answers directly: the rows are replaced by words */
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search models" }), {
      key: "ArrowDown",
    });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(
      within(details).getByText(
        "This model answers directly — there is no thinking effort to tune.",
      ),
    ).toBeTruthy();
    expect(within(details).queryByRole("button", { name: "Maximum" })).toBeNull();
  });

  it("lists the effort levels in the owner's order", () => {
    setup();
    const details = screen.getByRole("complementary", { name: "Model details" });
    const group = within(details).getByRole("group", { name: "Thinking effort" });
    const labels = within(group)
      .getAllByRole("button")
      .map((row) => row.textContent?.trim());
    expect(labels).toEqual(["Low", "Medium", "High", "Extra high", "Maximum"]);
  });

  it("effort rows read and write the shared preference store", () => {
    setup();
    expect(effortLabel("medium")).toBe("Medium");
    const details = screen.getByRole("complementary", { name: "Model details" });
    fireEvent.click(within(details).getByRole("button", { name: "High" }));
    expect(readModelPreferences().effort[ALPHA_KEY]).toBe("high");
    expect(
      within(details).getByRole("button", { name: "High" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(details).getByRole("button", { name: "Extra high" }));
    expect(readModelPreferences().effort[ALPHA_KEY]).toBe("xhigh");
    fireEvent.click(within(details).getByRole("button", { name: "Low" }));
    expect(readModelPreferences().effort[ALPHA_KEY]).toBe("low");
  });

  it("Favorite toggles from the menu and from Ctrl F", () => {
    setup();
    const details = screen.getByRole("complementary", { name: "Model details" });
    fireEvent.click(within(details).getByRole("button", { name: /Favorite/ }));
    expect(readModelPreferences().favorites).toContain(ALPHA_KEY);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search models" }), {
      key: "f",
      ctrlKey: true,
    });
    expect(readModelPreferences().favorites).not.toContain(ALPHA_KEY);
  });

  it("never asks for a key on the shipped provider, and offers setup on others", () => {
    const models = [
      model(BACKBONE.providerId, "Built-in chat"),
      model("other", "Other model"),
    ];
    const providers = [
      provider(BACKBONE.providerId, "Built-in service", { hasCredential: false }),
      provider("other", "Other service", { hasCredential: false }),
    ];
    render(
      <ModelPickerPanel
        models={models}
        providers={providers}
        effective={models[0]}
        defaultModelId={undefined}
        onSelect={() => {}}
        onClose={() => {}}
      />,
    );
    const builtIn = screen.getByRole("group", { name: "Built-in service" });
    expect(within(builtIn).queryByRole("button", { name: "Set up" })).toBeNull();
    const other = screen.getByRole("group", { name: "Other service" });
    expect(within(other).getByRole("button", { name: "Set up" })).toBeTruthy();
  });

  it("the metadata footer names only what the catalog declares", () => {
    setup();
    expect(
      screen.getByText("Acme Labs · 200K context · Text, Tools, Reasoning"),
    ).toBeTruthy();
    /* nothing declared → nothing invented (and PDF is never claimed) */
    expect(modelMetaLine(model("p", "m"), "Plain Co")).toBe("Plain Co");
    expect(capabilityLabels(model("p", "m", { capabilities: ["vision"] }))).toEqual([
      "Image",
    ]);
    expect(modelMetaLine(model("p", "m", { capabilities: ["vision"] }), "Plain Co")).toBe(
      "Plain Co · Image",
    );
  });
});
