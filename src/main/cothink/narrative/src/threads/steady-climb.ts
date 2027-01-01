/**
 * Thread pattern: small deposits compounding quietly.
 */

import type { ThreadPattern } from "../types.js";

export const steadyClimbPattern: ThreadPattern = {
  key: "steady-climb",
  name: "Steady Climb",
  description: "The default story: small deposits, compounding quietly.",
  beats: ["baseline set", "first deposits land", "plateau visits once", "milestones unlock quietly", "hold at the ideal"],
  stallNarrative: "The plateau reads as weather, not climate: flat readings, no panic, the plan shrinks and waits.",
  resumeNarrative: "Pick up the cadence; the streak is intact and the first step is small on purpose.",
};

/** Which beat a campaign is on, by progress. */
export function steadyClimbBeatAt(progress: number): string {
  const beats = steadyClimbPattern.beats;
  const index = Math.min(beats.length - 1, Math.floor(progress * beats.length));
  return beats[index];
}

/** The stall story for this pattern. */
export function steadyClimbStallStory(): string {
  return steadyClimbPattern.stallNarrative;
}

/** The resume story for this pattern. */
export function steadyClimbResumeStory(): string {
  return steadyClimbPattern.resumeNarrative;
}
