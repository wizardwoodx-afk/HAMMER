/**
 * Thread pattern: the stall that calcified, then broke.
 */

import type { ThreadPattern } from "../types.js";

export const tarpitArcPattern: ThreadPattern = {
  key: "tarpit-arc",
  name: "Tarpit Arc",
  description: "The stall that calcified and then broke.",
  beats: ["normal start", "the stall", "calcification", "novelty forced", "the escape holds"],
  stallNarrative: "The same steps, the same flat readings: more effort is the trap, novelty is the exit.",
  resumeNarrative: "The escape step is small and strange on purpose; hold it until readings move.",
};

/** Which beat a campaign is on, by progress. */
export function tarpitArcBeatAt(progress: number): string {
  const beats = tarpitArcPattern.beats;
  const index = Math.min(beats.length - 1, Math.floor(progress * beats.length));
  return beats[index];
}

/** The stall story for this pattern. */
export function tarpitArcStallStory(): string {
  return tarpitArcPattern.stallNarrative;
}

/** The resume story for this pattern. */
export function tarpitArcResumeStory(): string {
  return tarpitArcPattern.resumeNarrative;
}
