import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/* The queued-steer withdraw used to swallow every failure. The row stays in
   the thread until the backend confirms, so a dropped call must be said out
   loud - a source pin, because the session view needs the whole live bridge
   to mount (its layout suite is the same shape). */
describe("session view steer feedback", () => {
  const view = readFileSync(resolve(__dirname, "session-view.tsx"), "utf8");

  it("reports a steer withdraw that did not reach the backend", () => {
    expect(view).toMatch(/Could not withdraw the steer/);
    expect(view).not.toMatch(/cancelSteer\?\.\([^)]*\)\s*\.catch\(\(\) => undefined\)/);
  });
});
