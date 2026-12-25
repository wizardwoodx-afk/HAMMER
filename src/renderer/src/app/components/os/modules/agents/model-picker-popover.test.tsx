import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { modelPrefKey, setModelEffort } from "@/lib/model-preferences";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { EFFORT_OPTIONS, ModelPickerPopover, effortLabel } from "./model-picker-popover";

const PROVIDER: OsProvider = {
  id: "prov_1",
  name: "Studio",
  slug: "studio",
  status: "connected",
  authKind: "api_key",
  hasCredential: true,
  defaultBaseUrl: "https://api.example.test",
  modelsCount: 2,
  spendMonth: 0,
  latencyMs: 200,
  uptime: 1,
  docsUrl: "",
  glyph: "S",
  category: "major",
};

const MODEL: OsModel = {
  id: "mdl_1",
  name: "claude-sonnet-4-5",
  providerId: "prov_1",
  contextWindow: 200_000,
  maxOutputTokens: 8_000,
  pricing: { input: 3, output: 15 },
  speedTokensPerSec: 60,
  capabilities: ["text", "tools", "reasoning"],
  tier: "frontier",
  releasedAt: new Date(0).toISOString(),
};

const SECOND: OsModel = { ...MODEL, id: "mdl_2", name: "qwen-local", capabilities: ["text"] };

afterEach(() => {
  cleanup();
  setModelEffort(modelPrefKey(PROVIDER.id, MODEL.name), null);
  localStorage.clear();
});

function renderPicker(overrides: Partial<Parameters<typeof ModelPickerPopover>[0]> = {}) {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(
    <ModelPickerPopover
      models={[MODEL, SECOND]}
      providers={[PROVIDER]}
      effective={MODEL}
      onSelect={onSelect}
      onClose={onClose}
      {...overrides}
    />,
  );
  return { onSelect, onClose };
}

describe("ModelPickerPopover", () => {
  it("groups models under their provider and checks the effective row", () => {
    renderPicker();
    expect(screen.getAllByText("Studio").length).toBeGreaterThan(0);
    const selected = screen.getByRole("button", {
      name: "claude-sonnet-4-5, Studio",
    });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("button", { name: "qwen-local, Studio" }).getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("marks the workspace default", () => {
    renderPicker({ defaultModelId: MODEL.id });
    expect(
      screen.getByRole("button", { name: "claude-sonnet-4-5, Studio, workspace default" }),
    ).toBeTruthy();
  });

  it("filters by search and says so when nothing matches", () => {
    renderPicker();
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "qwen" } });
    expect(screen.queryByRole("button", { name: /claude-sonnet/ })).toBeNull();
    expect(screen.getByRole("button", { name: "qwen-local, Studio" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search models"), { target: { value: "zzz" } });
    expect(screen.getByText("No models match that search.")).toBeTruthy();
  });

  it("selects a model on click", () => {
    const { onSelect } = renderPicker();
    fireEvent.click(screen.getByRole("button", { name: "qwen-local, Studio" }));
    expect(onSelect).toHaveBeenCalledWith(SECOND);
  });

  it("moves from the search field into the rows and activates with Enter's click", () => {
    const { onSelect } = renderPicker();
    const search = screen.getByLabelText("Search models");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    const first = document.getElementById(`agent-model-nav-${MODEL.id}`);
    expect(document.activeElement).toBe(first);
    // A focused button activates on Enter natively; jsdom needs the click.
    fireEvent.click(first as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith(MODEL);
  });

  it("closes on Escape from the search field", () => {
    const { onClose } = renderPicker();
    fireEvent.keyDown(screen.getByLabelText("Search models"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("writes the chosen effort through the effort flyout", () => {
    renderPicker();
    fireEvent.click(screen.getByRole("button", { name: "Effort" }));
    expect(screen.getByRole("menu", { name: "Effort" })).toBeTruthy();
    const high = screen.getByRole("menuitem", { name: /High/ });
    fireEvent.click(high);
    expect(localStorage.getItem("selfimpulse:model-preferences:v1")).toContain('"high"');
  });

  it("lists the provider shortcuts in the more-models flyout", () => {
    renderPicker();
    fireEvent.click(screen.getByRole("button", { name: "More models" }));
    const menu = screen.getByRole("menu", { name: "More models" });
    expect(menu.textContent).toContain("Studio");
    expect(menu.textContent).toContain("2 models available");
    expect(menu.textContent).toContain("Manage models");
  });

  it("names the four effort rungs", () => {
    expect(EFFORT_OPTIONS.map((option) => option.label)).toEqual([
      "Low",
      "Medium",
      "High",
      "Extra",
    ]);
    expect(effortLabel("max")).toBe("Extra");
    expect(effortLabel("medium")).toBe("Medium");
  });
});
