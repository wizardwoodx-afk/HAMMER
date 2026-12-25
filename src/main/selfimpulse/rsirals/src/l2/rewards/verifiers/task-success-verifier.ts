/**
 * Task-success verifier: reference-answer matching (exact, numeric, inclusion
 * constraints) plus give-up detection feeding the iron-rule penalty
 * ("giving up without code" → −1.0 per SAGE, arXiv:2512.17102).
 */
import type { RolloutTrajectory, VerifierConfig, VerifierOutcome } from '../../types.js';
import { containsCode, normalizeWhitespace, outcome, type RolloutTrajectoryTaskRef, type Verifier } from './base.js';

interface TaskSuccessOptions {
  exactAnswer?: string;
  numericAnswer?: number;
  numericTolerance: number;
  mustInclude: string[];
  mustNotInclude: string[];
}

const GIVE_UP_PATTERNS = [
  /i (?:cannot|can't|am unable to) (?:solve|complete|do) (?:this|the) task/i,
  /i (?:give up|cannot proceed|am not able)/i,
  /unable to (?:determine|solve|complete)/i,
  /^(?:i don'?t know\.?)$/i,
  /cannot (?:be )?(?:solved|completed) (?:by me)?/i,
];

export function looksLikeGiveUp(finalAnswer: string): boolean {
  const text = finalAnswer.trim();
  if (text.length === 0) return true;
  return GIVE_UP_PATTERNS.some((p) => p.test(text));
}

export class TaskSuccessVerifier implements Verifier {
  constructor(readonly config: VerifierConfig) {}

  async verify(
    trajectory: RolloutTrajectory,
    reference: RolloutTrajectoryTaskRef,
    _signal?: AbortSignal,
  ): Promise<VerifierOutcome> {
    const startedAt = Date.now();
    const opts = this.config.options as unknown as TaskSuccessOptions;
    const answer = trajectory.finalAnswer;
    const normAnswer = normalizeWhitespace(answer);

    if (looksLikeGiveUp(answer) && !containsCode(trajectory)) {
      return outcome(this.config, 'task-success', false, 0, 'trajectory gave up without producing code', startedAt, {
        giveUp: true,
      });
    }

    const reasons: string[] = [];
    let matched = false;

    const exact = opts.exactAnswer ?? reference.answer;
    if (exact !== undefined && normalizeWhitespace(exact) === normAnswer) {
      matched = true;
    }
    if (!matched && opts.numericAnswer !== undefined) {
      const numbers = extractNumbers(answer);
      const tol = opts.numericTolerance;
      matched = numbers.some((n) => Math.abs(n - opts.numericAnswer!) <= tol * Math.max(1, Math.abs(opts.numericAnswer!)));
    }
    if (!matched && exact !== undefined && normAnswer.length > 0) {
      // containment fallback for verbose answers embedding the reference
      matched = normAnswer.includes(normalizeWhitespace(exact));
    }

    for (const inc of opts.mustInclude) {
      if (!normAnswer.includes(normalizeWhitespace(inc))) reasons.push(`missing required fragment '${inc}'`);
    }
    for (const exc of opts.mustNotInclude) {
      if (normAnswer.includes(normalizeWhitespace(exc))) reasons.push(`contains forbidden fragment '${exc}'`);
    }

    const passed = matched && reasons.length === 0;
    // Partial credit: constraint satisfaction even when the answer mismatched.
    const constraintsOk = reasons.length === 0;
    const score = passed ? 1 : constraintsOk ? 0.25 : 0;
    return outcome(
      this.config,
      'task-success',
      passed,
      score,
      passed ? 'reference answer matched' : reasons.length > 0 ? reasons.join('; ') : 'answer did not match reference',
      startedAt,
      { matched, giveUp: looksLikeGiveUp(answer) },
    );
  }
}

export function extractNumbers(text: string): number[] {
  const matches = text.matchAll(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g);
  const out: number[] = [];
  for (const m of matches) {
    const n = Number(m[0]);
    if (Number.isFinite(n)) out.push(n);
    if (out.length >= 32) break; // bound scan cost
  }
  return out;
}
