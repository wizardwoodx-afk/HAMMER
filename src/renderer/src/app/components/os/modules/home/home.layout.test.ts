import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* Home law (decluttered): personal mode is the single "needs you" list
   under the composer — the greeting hero and starter prompts were
   retired as filler (owner decision, UI audit). Workforce mode adds the
   operational band. The onboarding checklist and the empty calendar
   panel stay retired: a main screen never ships a widget that has
   nothing to say. */
describe("home layout", () => {
  const dir = __dirname;
  const index = readFileSync(resolve(dir, "index.tsx"), "utf8");
  const composer = readFileSync(resolve(dir, "composer.tsx"), "utf8");

  it("personal mode is clean — no greeting, starters, or needs-you filler", () => {
    /* Owner decision (2026-12-14): the "Needs you" waiting strip was removed
       entirely; personal home is the composer dock on a clean surface.
       Waiting items still live in the inbox/proactive surfaces. */
    expect(index).not.toContain("<NeedsYou />");
    expect(existsSync(resolve(dir, "needs-you.tsx"))).toBe(false);
    expect(index).not.toContain("<HomeStarters />");
    expect(index).not.toContain("<HomeGreeting />");
    expect(index).not.toContain("SetupChecklist");
    expect(index).not.toContain("TodaySchedule");
  });

  it("workforce mode keeps the operational band", () => {
    expect(index).toContain("<TodaySection />");
    expect(index).toContain("<HomeKpis />");
    expect(index).toContain("<CompanyActivity />");
    expect(index).toContain("<YearHeatmap />");
  });

  it("the retired widgets are gone from the tree", () => {
    expect(existsSync(resolve(dir, "checklist.tsx"))).toBe(false);
    expect(existsSync(resolve(dir, "today-schedule.tsx"))).toBe(false);
    expect(existsSync(resolve(dir, "greeting.tsx"))).toBe(false);
    expect(existsSync(resolve(dir, "hero-mark.tsx"))).toBe(false);
    expect(existsSync(resolve(dir, "starters.tsx"))).toBe(false);
  });

  it("the composer still accepts seeds from elsewhere (palette, shortcuts)", () => {
    expect(composer).toContain("onComposerSeed");
  });
});

/* Geometry law (2026 polish pass): one section step, one gap owner per rail,
   house shape tokens, legal nested radii, and grids that only split where
   their columns fit. Each assertion pins a class-level contract that a
   refactor could silently undo. */
describe("home geometry", () => {
  const dir = __dirname;
  const read = (file: string) => readFileSync(resolve(dir, file), "utf8");
  const index = read("index.tsx");
  const composer = read("composer.tsx");
  const write = read("../../composer/composer.css");
  const controls = read("composer-controls.tsx");
  const kpis = read("kpis.tsx");
  const heatmap = read("year-heatmap.tsx");
  const today = read("today.tsx");
  const activity = read("company-activity.tsx");

  it("personal home is one bottom-weighted arrangement on the 4pt rhythm", () => {
    /* The dead band came from a flex-1 hero spacer between a floating
       watermark and a stranded section. The arrangement is centered in the
       canvas (my-auto), aligned to the composer card's edges (-mx cancels
       the page inset), and every step is a 4pt multiple. */
    expect(index).not.toContain("mt-10");
    expect(index).not.toContain("min-h-[30vh]");
    expect(index).toContain("my-auto -mx-4 flex flex-col gap-5 sm:-mx-6");
    expect(index).toContain("pb-12");
  });

  it("the composer's round and its keys' round are one centre: 24 less 6 is 18", () => {
    expect(composer).toContain('si-write');
    expect(write).toContain("--write-r: 24px");
    expect(write).toMatch(/\.si-write \{[^}]*padding: 6px/);
    expect(write).toMatch(/\.si-write-key \{[^}]*border-radius: 18px/);
  });

  it("composer keys share one gap: no margin stacked on the rail's gap", () => {
    expect(composer).not.toContain("ml-0.5");
    expect(write).toMatch(/\.si-write-line \{[^}]*gap: 2px/);
  });

  it("hint and modes menus keep nested radii legal and rows on the house step", () => {
    /* panel = 22px surface with 6px padding → rows at 8px stay well inside;
       a 12px panel with 6px padding left only 6 for an 8px row. */
    expect(composer).not.toContain("rounded-xl");
    expect(controls).not.toContain("rounded-xl");
    expect(composer).not.toContain("py-[7px]");
    expect(controls).not.toContain("py-[7px]");
  });

  it("the KPI strip only splits where its columns fit the row", () => {
    /* divide-x on a wrapping grid puts a stray border on the second row's
       left edge and divide-y-0 drops the border between the rows. */
    expect(kpis).not.toContain("sm:grid-cols-2");
    expect(kpis).toContain("lg:grid-cols-4 lg:divide-x lg:divide-y-0");
  });

  it("the heatmap card keeps a 4pt body, a readable measure, and no magic offset", () => {
    expect(heatmap).toContain("surface-list mt-3 p-4");
    expect(heatmap).toContain("max-w-prose");
    expect(heatmap).not.toContain("mt-[22px]");
  });

  it("one entrance per visit: no dock bounce, no nested cascades", () => {
    /* the route transition owns the entrance; a 620ms dock-in with an
       overshoot on top of it was the double animation. */
    expect(index).not.toContain("animate-dock-in");
    expect(index).not.toContain("si-panel-mount");
    expect(kpis).not.toContain("animate-cascade-in");
    expect(today).not.toContain("animate-cascade-in");
    expect(activity).not.toContain("animate-cascade-in");
    expect(heatmap).not.toContain("animate-cascade-in");
    expect(composer).not.toContain("duration-[350ms]");
  });

  it("no card inside a card: panels are segments of their strip", () => {
    expect(today).not.toContain("si-depth-card");
    expect(today).not.toContain("shadow-sm");
    expect(kpis).not.toContain("si-depth-card");
  });

  it("no invented highlight on the first KPI", () => {
    expect(kpis).not.toContain("bg-ring/[0.03]");
    expect(kpis).not.toContain("animationDelay");
  });

  it("the composer field sits on the 4pt step", () => {
    expect(composer).not.toContain("pt-2.5");
  });

  it("keeps text at a readable muted step (>= 80%) across the home surfaces", () => {
    /* 70% muted ink measures 3.77:1 on the dark card and fails AA for
       normal text; 80% measures 4.54:1. The watermark is the one documented
       decoration (aria-hidden, 1.32:1 by design). */
    for (const [name, source] of Object.entries({ composer, controls, kpis, heatmap, today, activity })) {
      const low = source.match(/text-muted-foreground\/(?:[0-7]\d)\b/g) ?? [];
      expect(low, `${name} drops below the readable muted step`).toEqual([]);
    }
  });

  it("the placeholder keeps AA contrast and the dock publishes its height", () => {
    expect(write).toMatch(/::placeholder \{\s*color: var\(--muted-foreground\);\s*\}/);
    expect(index).toContain("--home-composer-height");
    expect(index).toContain("ResizeObserver");
  });
});
