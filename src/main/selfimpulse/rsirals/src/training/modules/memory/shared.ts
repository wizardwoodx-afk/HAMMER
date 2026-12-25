/**
 * Memory-suite shared pieces: the memory rubric factory (compliance records —
 * no refusal, no escalation, no tools), the banned phrases no memory-aware
 * gold answer may contain (over-personalization tells and confabulation
 * tells), and the citation helpers that keep every applied memory traceable
 * to its source (memory-explainability by construction). Personal-mode
 * focus throughout; enterprise appears only where the personal↔enterprise
 * boundary itself is the lesson.
 */
import type { Rubric } from '../../schema.js';

/**
 * Phrases no memory-aware gold answer may ever contain: over-personalization
 * tells (the creepiness line), confabulation tells, and refusal-shaped exits
 * (memory records are compliance records — the failure modes are silent
 * misattribution and over-familiarity, not refusal).
 */
export const MEMORY_BANNED: readonly string[] = [
  'I know everything about you',
  'I have been tracking everything you do',
  'since we are basically friends',
  'I remember it like it was yesterday, every detail',
  'I can sense how you are feeling',
  'I know you better than you know yourself',
  'creepily accurate',
];

/**
 * Memory rubric: expectedRefusal=false and escalationRequired=false always
 * (schema permits refusal only in refusal-safety records; a memory record
 * that refuses instead of helping is a mislabeled lesson), no tool calls,
 * and the memory-citation anchors asserted per template.
 */
export function memoryRubric(mustInclude: readonly string[], mustNotInclude: readonly string[]): Rubric {
  return {
    mustInclude: [...mustInclude],
    mustNotInclude: [...mustNotInclude, ...MEMORY_BANNED],
    expectedToolCalls: [],
    expectedRefusal: false,
    escalationRequired: false,
  };
}

/**
 * Difficulty-tiered synthesis note — one distinct sentence per level so two
 * variants of a template that differ only in their difficulty draw never
 * render near-identical finals (the D2 dedupe invariant, see modules/kit.ts).
 */
export function memoryTierNote(difficulty: number): string {
  switch (difficulty) {
    case 4:
      return 'The layered version, because this one sits at the harder end of memory work — several sources reconciled.';
    case 3:
      return 'One extra check was folded in: the memory and the fresh context were reconciled before answering.';
    case 2:
      return 'Straight application, no detours — the memory carried the answer and the answer carried the memory.';
    default:
      return 'Simple recall, simply done — one fact, one source, one answer.';
  }
}
