/**
 * Window: fourteen days, two full weekly cycles.
 */

import type { AssayWindow } from "../types.js";

export const standardWindow: AssayWindow = {
  id: "standard",
  name: "Standard Window",
  description: "Fourteen days: two full weekly cycles.",
  days: 14,
  minSamples: 6,
  whenToUse: "Most behavioral metrics: one fortnight sees both good and bad weeks.",
};

/** Whether the window has closed, given its start. */
export function standardClosed(startedAt: number, now: number): boolean {
  return now - startedAt >= 14 * 86_400_000;
}

/** Whether the sample count clears the bar. */
export function standardEnough(samples: number): boolean {
  return samples >= 6;
}
