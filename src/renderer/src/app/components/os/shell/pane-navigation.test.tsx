import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* Primary navigation law: clicking the sidebar shows ONE clean page.
   It must never open another mini-pane into the panes-floor pile (the
   operator's explicit call after living with windowsMode steering every
   click into a floating pane). Panes mode remains an explicit toggle
   (top-bar Panes button / ⌘\\ / palette action), and the app boots into
   the single room regardless of what was persisted.

   Single-nav law: the icon rail and the labeled navigator are two states
   of ONE sidebar — the shell never renders a second nav surface, and the
   merged sidebar keeps the frozen navigate() behavior and aria labels. */
describe("clean primary navigation (no pane pile)", () => {
  const sidebar = readFileSync(resolve(__dirname, "app-sidebar.tsx"), "utf8");
  const store = readFileSync(
    resolve(__dirname, "../../../lib/stores/window-store.ts"),
    "utf8",
  );

  it("boots into the single room — persisted panes mode is never restored", () => {
    const load = store.slice(store.indexOf("function loadWindows"));
    expect(load).toMatch(/windowsMode:\s*false/);
    expect(load).not.toMatch(/Boolean\(parsed\.windowsMode\)/);
  });

  it("sidebar navigate leaves the panes floor before switching modules", () => {
    expect(sidebar).toMatch(/setWindowsMode\(false\)/);
    expect(sidebar).toMatch(/onSelect=\{navigate\}/);
    expect(sidebar).toMatch(/onOpen=\{openRecent\}/);
  });

  it("brand, G-keys and every nav affordance leave the floor too", () => {
    expect(sidebar).toMatch(/navigate\("home"\)/);
    expect(sidebar).toMatch(/navigate\(next\)/);
  });

  it("keeps the frozen aria labels on the merged nav surfaces", () => {
    expect(sidebar).toMatch(/aria-label="Workspace"/);
    expect(sidebar).toMatch(/aria-label="Company modules"/);
  });

  it("one nav surface — the shell renders the sidebar and no second nav", () => {
    const shell = readFileSync(resolve(__dirname, "os-shell.tsx"), "utf8");
    expect(shell).not.toMatch(/AppRail/);
    expect(shell).toMatch(/<AppSidebar/);
  });

  it("pane-focus bridge suppresses steering echoes (no tell-steer cycle)", () => {
    const canvas = readFileSync(
      resolve(__dirname, "../windows/window-canvas.tsx"),
      "utf8",
    );
    expect(canvas).toMatch(/lastTellRef/);
    expect(canvas).toMatch(/now - last\.at < 300/);
  });
});
