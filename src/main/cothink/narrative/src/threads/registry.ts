/**
 * The representative thread patterns, with beat, stall, and resume stories.
 */

import { steadyClimbPattern, steadyClimbBeatAt, steadyClimbStallStory, steadyClimbResumeStory } from "./steady-climb.js";
import { tarpitArcPattern, tarpitArcBeatAt, tarpitArcStallStory, tarpitArcResumeStory } from "./tarpit-arc.js";

import type { ThreadPattern } from "../types.js";

/** Every thread pattern, in registry order. */
export const THREAD_PATTERNS: readonly ThreadPattern[] = [steadyClimbPattern, tarpitArcPattern];

/** Beat functions by key. */
export const PATTERN_BEATS: Readonly<Record<string, (progress: number) => string>> = {
  "steady-climb": steadyClimbBeatAt,
  "tarpit-arc": tarpitArcBeatAt,
};

/** Stall stories by key. */
export const PATTERN_STALLS: Readonly<Record<string, () => string>> = {
  "steady-climb": steadyClimbStallStory,
  "tarpit-arc": tarpitArcStallStory,
};

/** Resume stories by key. */
export const PATTERN_RESUMES: Readonly<Record<string, () => string>> = {
  "steady-climb": steadyClimbResumeStory,
  "tarpit-arc": tarpitArcResumeStory,
};
