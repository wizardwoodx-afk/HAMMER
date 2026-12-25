/**
 * Window: five days, for pure-mechanics changes with no habit component.
 */

import type { AssayWindow } from "../types.js";

export const quickWindow: AssayWindow = {
  id: "quick",
  name: "Quick Window",
  description: "Five days: for pure-mechanics changes with no habit component.",
  days: 5,
  minSamples: 3,
  whenToUse: "Pure routing and formatting: if it has not shown in five days it will not.",
};

/** Whether the window has closed, given its start. */
export function quickClosed(startedAt: number, now: number): boolean {
  return now - startedAt >= 5 * 86_400_000;
}

/** Whether the sample count clears the bar. */
export function quickEnough(samples: number): boolean {
  return samples >= 3;
}
