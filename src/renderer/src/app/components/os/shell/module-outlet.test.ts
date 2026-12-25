import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { keptAfter, routeDirection } from "./module-outlet";

/* The route transition contract: a page switch fades and rises in on the
   base beat (ease-out), leaves on the exit beat (ease-in, always faster),
   is keyed by route, and never animates the shell's first mount. Reduced
   motion keeps the swap and drops the travel. */

const outlet = readFileSync(resolve(__dirname, "module-outlet.tsx"), "utf8");

describe("the page switch", () => {
  it("keeps the last pages, newest first, and drops the oldest", () => {
    let kept = keptAfter(["home"], "desk");
    expect(kept).toEqual(["desk", "home"]);
    kept = keptAfter(kept, "home");
    expect(kept).toEqual(["home", "desk"]);
    for (const next of ["live", "schedule", "agents", "settings", "proof"] as const) kept = keptAfter(kept, next);
    expect(kept).toHaveLength(6);
    expect(kept[0]).toBe("proof");
    expect(kept).not.toContain("desk");
  });

  it("never leaves a chat or a real browser window running behind", () => {
    expect(keptAfter(["session", "home"], "desk")).toEqual(["desk", "home"]);
    expect(keptAfter(["browser"], "desk")).toEqual(["desk"]);
    expect(keptAfter(["home"], "session")).toEqual(["session", "home"]);
  });

  it("answers the press first and hides pages with Activity", () => {
    expect(outlet).toContain("useDeferredValue(asked)");
    expect(outlet).toContain('mode={id === route ? "visible" : "hidden"}');
  });

  it("moves only opacity and position, and not at all when motion is reduced", () => {
    const css = readFileSync(resolve(__dirname, "shell.css"), "utf8");
    const frames = css.slice(css.indexOf("@keyframes si-arrive"), css.indexOf("}", css.indexOf("translate: var(--from")));
    expect(frames).not.toMatch(/width|height|filter|shadow/);
    expect(css).toMatch(/data-motion-mode="reduced"\] \[data-arrives\][^}]*animation: none/);
  });
});

describe("module outlet loading state", () => {
  it("waits in the shape of the page that is loading", () => {
    expect(outlet).toContain('import { PageSkeleton, type PageSkeletonKind }');
    expect(outlet).toContain("kind={MODULE_SHAPE[moduleId] ?? \"page\"}");
    for (const retired of [
      "MODULE_SKELETONS",
      "ModulePageSkeleton",
      "ShimmerBone",
      "MorphReveal",
      "BoneMotionProvider",
    ]) {
      expect(outlet).not.toContain(retired);
    }
  });

  it("lets the wait law own the timing: no local visible floor", () => {
    expect(outlet).not.toContain("SKELETON_MIN_VISIBLE_MS");
    expect(outlet).not.toContain("skeletonShownAt");
    expect(outlet).not.toContain("performance.now()");
  });

  it("paints a cached module at once and never re-shows the loader", () => {
    expect(outlet).toContain("moduleCache.get(moduleId)");
    expect(outlet).toContain("{Module ? <Module /> : <ModuleLoading moduleId={moduleId} />}");
  });

  it("drops the old double entrance: the route owns the page entrance", () => {
    expect(outlet).not.toContain("animate-module-enter");
    expect(outlet).not.toContain("animate-fade-in");
  });
});

/* Refresh law: a retry is a refresh, not a navigation. The failure message
   stays on screen while the chunk reloads, and its own button reports the
   wait (disabled + aria-busy) - the stage is never blanked to paint a
   loader. Both failure surfaces (a chunk that will not load, a module that
   crashes) read as the same panel. */
describe("module outlet failure states", () => {
  it("retries in place: the failure panel holds until the chunk resolves", () => {
    expect(outlet).toContain("aria-busy={retrying || undefined}");
    expect(outlet).toContain('{retrying ? "Retrying…" : "Try again"}');
    /* the failure flag is cleared by the load succeeding, never by the click */
    expect(outlet.match(/setFailed\(false\)/g) ?? []).toHaveLength(1);
  });

  it("a load failure and a render crash share one surface", () => {
    expect(outlet.match(/panel-surface/g) ?? []).toHaveLength(2);
    expect(outlet.match(/px-4 text-\[length:var\(--t-13\)\]/g) ?? []).toHaveLength(2);
  });
});

describe("which way a page change travels", () => {
  it("follows the dock's order, and only between places on the dock", () => {
    expect(routeDirection("home", "sessions")).toBe(1);
    expect(routeDirection("sessions", "schedule")).toBe(-1);
    expect(routeDirection("home", "agents")).toBe(0);
    expect(routeDirection("home", "home")).toBe(0);
  });

});
