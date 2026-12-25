import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* Model settings law (WS5): two modes — Default owns the one route the
   desktop settings really store, Custom owns this machine's per-model
   opinions and writes the SAME preference store the picker reads, so
   visibility here is picker visibility. No cell may claim a control it
   cannot keep. */
describe("model settings dialog", () => {
  const dialog = readFileSync(resolve(__dirname, "model-settings-dialog.tsx"), "utf8");
  const slider = readFileSync(resolve(__dirname, "context-window-slider.tsx"), "utf8");
  const shared = readFileSync(resolve(__dirname, "shared.tsx"), "utf8");

  it("offers Default and Custom modes", () => {
    expect(dialog).toContain('"default" | "custom"');
    expect(dialog).toContain('label: "Default"');
    expect(dialog).toContain('label: "Custom"');
    expect(dialog).toContain('aria-label="Model settings mode"');
  });

  it("custom mode writes the shared preference store", () => {
    for (const call of [
      "setModelThinking(",
      "setModelEffort(",
      "toggleModelHidden(",
      "setContextCap(",
    ]) {
      expect(dialog).toContain(call);
    }
  });

  it("builds the effort rungs from the shared six-level vocabulary", () => {
    expect(dialog).toContain("THINKING_EFFORT_LEVELS");
    expect(dialog).toContain("THINKING_EFFORT_LEVELS.map(");
    for (const label of [
      'default: "Default"',
      'low: "Low"',
      'medium: "Medium"',
      'high: "High"',
      'xhigh: "Extra high"',
      'max: "Max"',
    ]) {
      expect(dialog).toContain(label);
    }
    expect(dialog).toContain("effortLevel(");
  });

  it("keeps the favorite pin per model", () => {
    expect(dialog).toContain("toggleFavorite(");
    expect(dialog).toContain("Favorite ${row.model}");
  });

  it("renders thinking effort only while thinking is on", () => {
    expect(dialog).toContain("const thinkingOn = row.reasons && state.thinking;");
    expect(dialog).toContain("{thinkingOn ? (");
  });

  it("the capability cells are live, not disabled placeholders", () => {
    expect(dialog).not.toContain("METADATA_NOTE_ID");
    expect(dialog).not.toContain("stay disabled");
    expect(dialog).toContain("Thinking effort");
    expect(dialog).toContain("Visibility");
    expect(dialog).toContain("Context window");
  });

  it("the header row keeps a real line box: no height clamp, no cut, explicit lead", () => {
    const header = dialog.slice(dialog.indexOf("<thead"), dialog.indexOf("</thead>"));
    expect(header).toContain("leading-normal");
    expect(header).not.toMatch(/\bh-\d/);
    expect(header).not.toContain("max-h-");
    expect(header).not.toContain("overflow-hidden");
    expect(header).not.toContain("line-clamp");
    expect(header).not.toContain("truncate");
    expect(header).not.toContain("leading-none");
    expect(header).not.toContain("leading-tight");
  });

  it("the context slider carries the 200K / 400K / 1M stops", () => {
    expect(slider).toContain("CONTEXT_CAP_STOPS");
    expect(slider).toContain('type="range"');
    expect(slider).toContain("tabular-nums");
    expect(slider).toContain("No cap");
  });

  it("save wears the chamfered primary, cancel stays ghost", () => {
    expect(dialog).toMatch(/<PrimaryButton[\s\S]{0,40}chamfer/);
    expect(shared).toContain("shape-chamfer");
    expect(dialog).toContain("<GhostButton");
  });

  it("the footer says what happens to a turn already running", () => {
    expect(dialog).toContain(
      "Applies to all tasks. Responses in progress keep their settings; changes apply from the next turn.",
    );
  });
});
