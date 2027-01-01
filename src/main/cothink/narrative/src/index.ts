/**
 * @co-think/narrative — absence-graded return briefings that read as one
 * thread instead of a dump, with patterns for how a story continues.
 */

export * from "./types.js";
export { BriefingComposer } from "./composer.js";
export type { ComposerOptions, ThreadContinuity } from "./composer.js";
export { BRIEFING_STYLES, stylesForTier, STYLE_ORDERS, STYLE_TRIMS } from "./briefings/registry.js";
export type { BriefingStyle } from "./briefings/registry.js";
export { THREAD_PATTERNS, PATTERN_BEATS, PATTERN_STALLS, PATTERN_RESUMES } from "./threads/registry.js";
