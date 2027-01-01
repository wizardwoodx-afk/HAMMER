import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* The session pane lives inside floating windows, where the VIEWPORT is
   wide but the PANE is not. Docking its rails by viewport breakpoints
   (xl:/2xl:) docked both rails inside a ~700px pane and crushed the
   thread + composer to ~300px — sending a message looked broken. The
   frame must be a container and every dock decision a container variant
   measured against the pane. */
describe("session pane layout (container, not viewport)", () => {
  const view = readFileSync(resolve(__dirname, "session-view.tsx"), "utf8");
  const composer = readFileSync(
    resolve(__dirname, "session-composer.tsx"),
    "utf8",
  );

  it("makes the session frame a query container", () => {
    expect(view).toMatch(/@container relative flex h-full/);
  });

  it("docks the inspector by pane width only — no viewport xl/2xl docks remain", () => {
    expect(view).toMatch(/<SidePanel name="session"/);
    expect(view).not.toMatch(/@7xl:block/);
    expect(view).not.toMatch(/\b2xl:block\b/);
    expect(view).not.toMatch(/(?<!@)\bxl:block\b/);
    expect(view).not.toMatch(/\b2xl:hidden\b/);
  });

  it("carries no second session list inside the session view", () => {
    expect(view).not.toMatch(/SessionChatRail/);
    expect(view).not.toMatch(/chatsOpen|onOpenChats/);
  });

  it("every side panel opens from one header button, driven by the view", () => {
    const header = readFileSync(resolve(__dirname, "session-header.tsx"), "utf8");
    expect(view).toMatch(/openPanes=\{pane\.tabs\}/);
    expect(view).toMatch(/onOpenPane=\{openPane\}/);
    expect(header.match(/<BesideMenu/g)).toHaveLength(1);
    expect(header).not.toMatch(/label="Chats"/);
  });

  it("keeps Send whole in a narrow pane: the field gives way, the keys do not", () => {
    const write = readFileSync(resolve(__dirname, "../../composer/composer.css"), "utf8");
    expect(composer).toContain("si-write-line");
    expect(write).toMatch(/\.si-write textarea \{\s*min-width: 0;\s*flex: 1;/);
    expect(write).toMatch(/\.si-send \{[^}]*flex-shrink: 0/);
  });

  it("mounts the one live strip between the thread and the composer", () => {
    const threadAt = view.indexOf('className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto');
    const stripAt = view.indexOf("<LiveStrip");
    const composerAt = view.indexOf("<SessionComposer");
    expect(threadAt).toBeGreaterThan(-1);
    expect(stripAt).toBeGreaterThan(threadAt);
    expect(stripAt).toBeLessThan(composerAt);
    /* one owner: the view itself never renders either pill */
    expect(view.match(/<LiveStrip/g)).toHaveLength(1);
    expect(view).not.toMatch(/<JumpToLatest/);
    expect(view).not.toMatch(/<ActivityIsland/);
  });

  it("never stacks jump-to-latest with the status island", () => {
    const strip = readFileSync(resolve(__dirname, "live-strip.tsx"), "utf8");
    expect(strip).toMatch(/liveStripPill\(pinned, statusVisible\)/);
    expect(strip).toMatch(/shown === "jump" \?/);
    expect(strip).toMatch(/shown === "status" \?/);
  });

  /* The scroller used to be h-full beside an in-flow handoff banner: its real
     bottom edge sat under the composer by the banner's height, so the last
     line was cut at an invisible edge even when pinned to the bottom
     (measured in Chromium: 76px hidden, the last line cut by 28px with a
     64px banner). The thread region is a column and the scroller is what is
     left after the banner - its bottom edge is always the visible edge. */
  it("keeps the thread scroller's true bottom edge above the composer", () => {
    expect(view).toMatch(/relative flex min-h-0 flex-1 flex-col/);
    expect(view).toMatch(
      /className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto overscroll-contain[^"]*"/,
    );
    /* no h-full scroller under an in-flow sibling */
    expect(view).not.toMatch(/className="scrollbar-minimal h-full overflow-y-auto/);
    /* the banner is a fixed-height row, never squeezed by the scroller */
    expect(view).toMatch(/<div className="shrink-0">\s*<HandoffBanner/);
  });

  it("keeps the jump pill in flow (the slot owns its anchor)", () => {
    const strip = readFileSync(resolve(__dirname, "live-strip.tsx"), "utf8");
    expect(strip).toMatch(/data-thread-anchor="live"/);
    expect(strip).toMatch(/aria-label="Jump to latest"/);
    expect(strip).not.toMatch(/absolute bottom-4 left-1\/2/);
  });
});
