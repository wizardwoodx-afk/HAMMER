import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ProviderPublic, PublicSettings } from "@shared/types";
import {
  isFavorite,
  isThinkingOn,
  modelPrefKey,
  readModelPreferences,
  setModelThinking,
  toggleFavorite,
} from "@/lib/model-preferences";
import { ModelsTab } from "./models-tab";

/* Settings → Models law: the page speaks the same per-model preference store
   as the picker. Favorite, thinking, effort, visibility and the context cap
   live beside each id in the Manage models table, the summary counts update
   from the store, and saving the draft writes the one source of truth. */

const KEY = modelPrefKey("acme", "Alpha");

const PROVIDER: ProviderPublic = {
  id: "acme",
  name: "Acme Labs",
  kind: "openai",
  models: ["Alpha"],
  enabled: true,
  hasKey: true,
};

const SETTINGS = {
  providers: [PROVIDER],
  mcpServers: [],
  connectors: {},
  channels: [],
  defaultProviderId: "acme",
  defaultModel: "Alpha",
  defaultPermissionMode: "ask",
  engineMode: "internal",
  customInstructions: "",
  allowShell: false,
  onboardingComplete: true,
  agentName: "Agent",
  governance: {},
} as unknown as PublicSettings;

function installBridge(settings: PublicSettings = SETTINGS): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    getSettings: async () => settings,
    saveSettings: async () => settings,
  };
}

/* Class tokens that can slice painted glyphs out of a header cell. */
const HEADER_CLIPPING: RegExp[] = [
  /^h-/, // fixed height (h-9, h-10, h-[...]) constrains the line box
  /^max-h-/,
  /^overflow-(hidden|clip)$/,
  /^line-clamp-/,
  /^truncate$/,
  /^leading-(none|tight|snug)$/,
];

/* A lead of at least 1.25: leading-normal is 1.5, relaxed 1.625, loose 2;
   an arbitrary value counts only when its number is >= 1.25. */
const HEADER_LEAD: RegExp[] = [
  /^leading-(normal|relaxed|loose)$/,
  /^leading-\[(1\.[2-9]|[2-9])(\.\d+)?(em)?\]$/,
];

/** Every class token from the header cell up to (and including) the thead. */
function headerTokens(th: HTMLElement): string[] {
  const tokens: string[] = [];
  let el: HTMLElement | null = th;
  while (el && el.tagName !== "THEAD") {
    tokens.push(...el.classList);
    el = el.parentElement;
  }
  if (el) tokens.push(...el.classList);
  return tokens;
}

beforeEach(() => {
  installBridge();
  if (isFavorite(readModelPreferences(), KEY)) toggleFavorite(KEY);
  setModelThinking(KEY, true);
});

afterEach(() => {
  cleanup();
  if (isFavorite(readModelPreferences(), KEY)) toggleFavorite(KEY);
  setModelThinking(KEY, true);
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("models settings tab", () => {
  it("shows favorite and effort state per model and summarizes the store", async () => {
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    expect(screen.getByRole("heading", { name: "Ready to go" })).toBeTruthy();
    expect(screen.getByText("0 favorites")).toBeTruthy();
    expect(screen.getByText("0 effort overrides")).toBeTruthy();
    const favorite = screen.getByRole("button", { name: "Favorite Alpha" });
    expect(favorite.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByLabelText("Thinking effort for Alpha")).toBeTruthy();
  });

  it("keeps the summary chips above the Manage models table", async () => {
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    expect(screen.getByRole("heading", { name: "Manage models" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Default" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("tab", { name: "Custom" })).toBeTruthy();
    const headers = screen
      .getAllByRole("columnheader")
      .map((header) => header.textContent ?? "");
    for (const header of [
      "Model",
      "Thinking",
      "Thinking effort",
      "Visibility",
      "Context window",
    ]) {
      expect(headers.some((text) => text.startsWith(header))).toBe(true);
    }
    expect(screen.getByText("0 favorites")).toBeTruthy();
    expect(screen.getByText("0 effort overrides")).toBeTruthy();
  });

  it("every models header keeps a full line box: no height clamp, no cut, a real lead", async () => {
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    const headers = screen.getAllByRole("columnheader");
    expect(headers.length).toBeGreaterThanOrEqual(5);
    for (const header of headers) {
      const tokens = headerTokens(header as HTMLElement);
      const clipped = tokens.filter((token) =>
        HEADER_CLIPPING.some((re) => re.test(token)),
      );
      expect(clipped, `${header.textContent} wears ${clipped.join(", ")}`).toEqual([]);
      expect(
        tokens.some((token) => HEADER_LEAD.some((re) => re.test(token))),
        `${header.textContent} has no explicit lead >= 1.25`,
      ).toBe(true);
    }
    /* the labels are whole words in the DOM - nothing abbreviated away */
    const labels = headers.map((header) => header.textContent ?? "").join(" | ");
    for (const label of [
      "Model",
      "Thinking",
      "Thinking effort",
      "Visibility",
      "Context window",
    ]) {
      expect(labels).toContain(label);
    }
  });

  it("hides the effort select while thinking is off and restores it when on", async () => {
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    const thinking = screen.getByRole("switch", { name: "Thinking for Alpha" });
    expect(thinking.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(thinking);
    expect(screen.queryByLabelText("Thinking effort for Alpha")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Thinking for Alpha" }));
    expect(screen.getByLabelText("Thinking effort for Alpha")).toBeTruthy();
  });

  it("saves a favorite draft into the shared preference store", async () => {
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    fireEvent.click(screen.getByRole("button", { name: "Favorite Alpha" }));
    fireEvent.click(screen.getByRole("button", { name: /Save settings/ }));
    await waitFor(() => expect(isFavorite(readModelPreferences(), KEY)).toBe(true));
    expect(screen.getByText("1 favorite")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Favorite Alpha" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("saves thinking off into the shared preference store", async () => {
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    fireEvent.click(screen.getByRole("switch", { name: "Thinking for Alpha" }));
    fireEvent.click(screen.getByRole("button", { name: /Save settings/ }));
    await waitFor(() => expect(isThinkingOn(readModelPreferences(), KEY)).toBe(false));
  });

  it("says what happens to a response already in progress", async () => {
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    expect(
      screen.getByText(
        "Applies to all tasks. Responses in progress keep their settings; changes apply from the next turn.",
      ),
    ).toBeTruthy();
  });

  it("shows the no-services empty state with both escape hatches", async () => {
    installBridge({
      ...SETTINGS,
      providers: [],
      defaultProviderId: "",
      defaultModel: "",
    } as PublicSettings);
    render(<ModelsTab models={[]} providers={[]} />);
    const empty = await screen.findByTestId("empty-state");
    expect(within(empty).getByText("No model services yet")).toBeTruthy();
    expect(within(empty).getByRole("button", { name: /Add model/ })).toBeTruthy();
    expect(within(empty).getByRole("button", { name: "Go to Providers" })).toBeTruthy();
  });

  it("shows a per-provider empty line when a provider declares no model ids", async () => {
    installBridge({
      ...SETTINGS,
      providers: [{ ...PROVIDER, models: [] }],
      defaultModel: "",
    } as PublicSettings);
    render(<ModelsTab models={[]} providers={[]} />);
    await screen.findAllByText("Acme Labs");
    expect(screen.getByText("No model ids declared yet")).toBeTruthy();
    expect(
      screen.getByText("Add one, or sync the provider's catalog from Providers."),
    ).toBeTruthy();
  });
});
