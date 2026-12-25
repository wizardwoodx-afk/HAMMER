/**
 * Difficulty-calibration heuristics: verify that a record's declared
 * difficulty matches the observed shape of its ideal response (final-answer
 * word count and reasoning step count vs the calibrated band). Slight
 * overshoot warns; gross miscalibration fails and quarantines. For
 * complex-problem-solving records the declared expectedStepCount must match
 * the observed steps exactly.
 */
import { recordIdOf, type DatasetRecord, type DatasetRecordDraft, type Difficulty } from '../schema.js';
import type { ValidationIssue } from './types.js';

/** Calibrated bands: word counts for the final answer, steps for the chain. */
export interface DifficultyBand {
  readonly minWords: number;
  readonly maxWords: number;
  readonly maxSteps: number;
}

export const DIFFICULTY_BANDS: Readonly<Record<Difficulty, DifficultyBand>> = {
  1: { minWords: 5, maxWords: 70, maxSteps: 2 },
  2: { minWords: 10, maxWords: 130, maxSteps: 3 },
  3: { minWords: 15, maxWords: 200, maxSteps: 5 },
  4: { minWords: 20, maxWords: 300, maxSteps: 7 },
  5: { minWords: 25, maxWords: 450, maxSteps: 9 },
};

export type CalibrationOutcome = { status: 'pass' | 'warn' | 'fail'; detail?: string };

/** Word count of a text (whitespace-separated tokens). */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Observed reasoning steps: one per assistant turn plus explicit
 * "Step N:" markers inside reasoning/text (dedup by marker index).
 */
export function observedSteps(record: DatasetRecord | DatasetRecordDraft): number {
  let steps = 0;
  const markers = new Set<number>();
  for (const turn of record.idealResponse.turns) {
    if (turn.reasoning !== undefined || turn.toolCalls.length > 0 || record.idealResponse.turns.length > 1) steps++;
    const scan = `${turn.reasoning ?? ''} ${turn.text}`;
    for (const m of scan.matchAll(/Step\s+(\d+)[:.]/g)) markers.add(Number(m[1]));
  }
  const maxMarker = markers.size === 0 ? 0 : Math.max(...markers);
  return Math.max(steps, maxMarker);
}

/** Run the calibration heuristic for one record. */
export function checkDifficultyCalibration(record: DatasetRecord | DatasetRecordDraft): CalibrationOutcome & { issues: readonly ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const band = DIFFICULTY_BANDS[record.difficulty];
  const words = wordCount(record.idealResponse.final);
  const steps = observedSteps(record);
  const push = (status: 'warn' | 'fail', message: string): CalibrationOutcome & { issues: readonly ValidationIssue[] } => {
    const issue: ValidationIssue = { check: 'difficulty-calibration', message, recordId: recordIdOf(record) };
    if (status === 'fail') issues.push(issue);
    return { status, detail: message, issues };
  };

  if (words > band.maxWords * 3) {
    return push('fail', `final answer has ${words} words (>3× the d${record.difficulty} band max ${band.maxWords})`);
  }
  if (words < Math.ceil(band.minWords / 3)) {
    return push('fail', `final answer has only ${words} words (<⅓ of the d${record.difficulty} band min ${band.minWords})`);
  }
  if (steps > band.maxSteps * 2) {
    return push('fail', `reasoning has ${steps} steps (>2× the d${record.difficulty} band max ${band.maxSteps})`);
  }
  if (words > band.maxWords) {
    return push('warn', `final answer has ${words} words (band max ${band.maxWords} for d${record.difficulty})`);
  }
  if (words < band.minWords) {
    return push('warn', `final answer has only ${words} words (band min ${band.minWords} for d${record.difficulty})`);
  }
  if (steps > band.maxSteps) {
    return push('warn', `reasoning has ${steps} steps (band max ${band.maxSteps} for d${record.difficulty})`);
  }
  if (record.category === 'complex-problem-solving') {
    const declared = record.expectedStepCount;
    if (declared !== steps) {
      return push('fail', `expectedStepCount is ${declared} but the response shows ${steps} steps`);
    }
  }
  return { status: 'pass', issues: [] };
}
