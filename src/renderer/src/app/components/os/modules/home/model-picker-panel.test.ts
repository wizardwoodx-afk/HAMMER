import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* Model picker law (the palette): one search header with the / shortcut and
   the two management keys (+ and sliders), a Recent section over the last
   picks, every visible model grouped under its provider's section label, and
   a right-side context menu for the highlighted model with the six effort
   rows, Favorite (Ctrl F) and a metadata footer naming only what the catalog
   declares. Missing credentials get OUR words ("Set up") on the providers that
   need them — never a store upsell, and never a prompt on the shipped one. */
describe("model picker panel", () => {
  const panel = readFileSync(resolve(__dirname, "model-picker-panel.tsx"), "utf8");
  const prefs = readFileSync(
    resolve(__dirname, "../../../../lib/model-preferences.ts"),
    "utf8",
  );

  it("starts with a search field carrying the / shortcut", () => {
    expect(panel).toContain('placeholder="Search models…"');
    expect(panel).toContain('aria-label="Search models"');
    expect(panel).toContain('event.key === "/"');
    expect(panel).toContain("<kbd");
  });

  it("sits on a bordered elevated surface with Default/Custom tabs", () => {
    expect(panel).toContain("rounded-[14px] border border-border bg-popover");
    expect(panel).toContain("aria-label=\"Model source\"");
    expect(panel).not.toContain("bg-secondary/10");
  });

  it("the search header carries the add and filter keys", () => {
    expect(panel).toContain('aria-label="Add a model"');
    expect(panel).toContain('aria-label="Filter models"');
    expect(panel).toContain("<Plus");
    expect(panel).toContain("<SlidersHorizontal");
  });

  it("groups rows by provider with section labels", () => {
    expect(panel).toContain('role="group"');
    expect(panel).toContain("aria-labelledby={labelId}");
    expect(panel).toContain("providerName(group.providerId)");
  });

  it("shows a Recent section fed by the shared preference store", () => {
    expect(panel).toContain("prefs.recent");
    expect(panel).toContain('aria-labelledby="model-recent-label"');
    expect(panel).toContain("Recent");
    expect(prefs).toContain("recent: string[]");
    expect(prefs).toContain("recordRecentModel");
    expect(prefs).toContain("RECENT_LIMIT");
  });

  it("marks the default route and the selected model", () => {
    expect(panel).toContain("function DefaultBadge");
    expect(panel).toContain("defaultModelId === model.id");
    expect(panel).toContain("effective?.id === model.id");
    expect(panel).toContain("aria-pressed={on}");
  });

  it("offers the five explicit effort levels where reasoning exists", () => {
    const rungs = ["low", "medium", "high", "xhigh", "max"];
    for (const rung of rungs) {
      expect(panel).toContain(`id: "${rung}"`);
    }
    expect(panel).toContain('label: "Extra high"');
    expect(panel).toContain('label: "Maximum"');
    expect(panel).toContain('model?.capabilities.includes("reasoning") ? EFFORT_CHOICES : []');
    expect(panel).toContain(
      "This model answers directly — there is no thinking effort to tune.",
    );
    expect(panel).toContain('aria-label="Thinking effort"');
  });

  it("effort writes the same preference store the settings panel writes", () => {
    expect(panel).toContain("setModelEffort(activeKey");
    expect(panel).toContain("setModelThinking(activeKey, true)");
    expect(prefs).toContain("selfimpulse:model-preferences:v1");
  });

  it("favorites the highlighted model from the menu and Ctrl F", () => {
    expect(panel).toContain("toggleFavorite(activeKey)");
    expect(panel).toContain('event.key.toLowerCase() === "f"');
    expect(panel).toContain('aria-keyshortcuts="Control+F"');
    expect(panel).toContain("Ctrl F");
  });

  it("the footer names provider, context window and declared capabilities only", () => {
    expect(panel).toContain("function capabilityLabels");
    expect(panel).toContain("function modelMetaLine");
    expect(panel).toContain("modelMetaLine(");
    expect(panel).toContain("context");
    expect(panel).not.toContain("PDF");
  });

  it("keyboard: arrows rove, Enter picks, ⌘/Ctrl+1..9 pick, Esc closes", () => {
    expect(panel).toContain('case "ArrowDown"');
    expect(panel).toContain('case "ArrowUp"');
    expect(panel).toContain('event.key === "Enter" && active');
    expect(panel).toContain("event.metaKey || event.ctrlKey");
    expect(panel).toContain("/^[1-9]$/");
    expect(panel).toContain('event.key === "Escape"');
    expect(panel).toContain("tabIndex={active?.id === model.id && firstSurface ? 0 : -1}");
  });

  it("ends on Manage models with no visible key hint (shortcuts stay on the controls)", () => {
    expect(panel).toContain("Manage models");
    expect(panel).toContain('openSettings("models")');
    expect(panel).not.toContain("↑↓ · ↵ · Ctrl F · ⌘/Ctrl+1-9");
    expect(panel).toContain('aria-keyshortcuts="ArrowUp ArrowDown Enter"');
    expect(panel).toContain('aria-keyshortcuts="ArrowUp ArrowDown Home End"');
    expect(panel).toContain("Meta+9");
  });

  it("missing credentials get a setup state, never an upsell", () => {
    expect(panel).toContain('label: "Set up"');
    expect(panel).toContain("BACKBONE.providerId");
    expect(panel).not.toMatch(/upgrade/i);
  });
});
