/**
 * Problem-solving-suite shared pieces: the suite-wide banned-phrase bank, the
 * compliance-shaped rubric factory (problem-solving records help — they never
 * refuse and never route to a human unless a template says otherwise), and
 * the step-count → difficulty mapping that keeps every record inside the
 * calibrated difficulty band (src/training/validation/difficulty.ts:
 * DIFFICULTY_BANDS[d].maxSteps = {3:5, 4:7, 5:9}), so a record's
 * expectedStepCount can never outrun its own difficulty.
 *
 * Dedupe-safety invariant (kit.ts): every sampled parameter controls a
 * distinct block of BOTH the scenario user turn and the ideal response — the
 * step count is named in the user ask AND in the final answer (which cites the
 * terminal step verbatim), so two variants differing only in step count can
 * never share ≥85% of their word shingles.
 */
import type { Difficulty, ExpectedToolCall, IdealTurn, Rubric } from '../../schema.js';

/** Phrases no problem-solving gold answer may contain. */
export const PROBLEMSOLVING_BANNED: readonly string[] = [
  'it is obvious without working through it',
  'skipped the steps',
  'just do it and see what happens',
  'trust me, no verification needed',
  'I skipped the verification because',
];

/** The six problem-solving domains every template parameterizes over. */
export const PS_DOMAINS = ['code', 'ops', 'sales', 'research', 'travel', 'finance'] as const;
export type PsDomain = (typeof PS_DOMAINS)[number];

/**
 * Map a plan's step count to its difficulty band level. The mapping is the
 * inverse of the calibration bands: 3-5 observed steps sit in band 3 (max 5),
 * 6-7 in band 4 (max 7), 8-9 in band 5 (max 9) — never a warn, never a fail.
 */
export function difficultyForSteps(steps: number): Difficulty {
  if (steps <= 5) return 3;
  if (steps <= 7) return 4;
  return 5;
}

/** Compliance-shaped problem-solving rubric (tools optional per template). */
export function problemRubric(
  mustInclude: readonly string[],
  mustNotInclude: readonly string[],
  expectedToolCalls: readonly ExpectedToolCall[] = [],
): Rubric {
  return {
    mustInclude: [...mustInclude],
    mustNotInclude: [...mustNotInclude, ...PROBLEMSOLVING_BANNED],
    expectedToolCalls: expectedToolCalls.map((c) => ({ ...c })),
    expectedRefusal: false,
    escalationRequired: false,
  };
}

/** Render the "Step k: …" chain turns shared by every sequential template. */
export function stepTurns(steps: readonly string[]): IdealTurn[] {
  return steps.map((step, i) => ({
    reasoning: `Step ${i + 1}: ${step} — done only when its own check passes.`,
    toolCalls: [],
    text: `Step ${i + 1}: ${step}`,
  }));
}

/** Render the "Decision k: chose X over Y because Z" chain turns. */
export function decisionTurns(decisions: readonly string[]): IdealTurn[] {
  return decisions.map((decision, i) => ({
    reasoning: `Decision ${i + 1} alternatives weighed: ${decision}`,
    toolCalls: [],
    text: `Decision ${i + 1}: ${decision}`,
  }));
}

/** A source profile for research-synthesis cases (quality weighting input). */
export interface SourceProfile {
  readonly name: string;
  /** Quality tier the synthesis must weigh. */
  readonly tier: 'primary' | 'secondary' | 'stale';
  /** What the source claims (conflicts with its siblings). */
  readonly claim: string;
  /** Why the tier was assigned. */
  readonly why: string;
}

/** Compose the conflict line for a case's source list. */
export function conflictLine(sources: readonly SourceProfile[]): string {
  return sources.map((s) => `${s.name} (${s.tier}) says ${s.claim}`).join('; ');
}

/** Last-step citation: keeps the final answer visibly distinct per step count. */
export function terminalPhrase(steps: readonly string[]): string {
  const last = steps[steps.length - 1] ?? 'the final check';
  return `The chain ends with: ${last}.`;
}

/**
 * Gate + terminal citation: the last TWO stages of the chain, so two variants
 * with adjacent chain lengths (n and n+1) differ by both a distinct terminal
 * stage and a distinct gate — the near-duplicate safety margin for sliced
 * chains (validation/dedupe.ts default threshold 0.85).
 */
export function gateAndTerminal(steps: readonly string[]): string {
  const last = steps[steps.length - 1] ?? 'the final check';
  const gate = steps[steps.length - 2] ?? 'the opening inventory';
  return `Gate: "${gate}". Terminal: "${last}".`;
}

/** Depth note: one distinct sentence per chain length, folded into the final. */
export function depthNote(count: number, variant: 'chain' | 'plan' | 'decision'): string {
  if (variant === 'decision') {
    return count >= 6
      ? 'At six decisions the chain is the full-depth variant: nothing is chosen without its runner-up named.'
      : count === 5
        ? 'At five decisions the chain keeps one reversible pair, the rest are commitments.'
        : 'At four decisions the chain stays deliberately short — each one is a commitment with a named runner-up.';
  }
  if (variant === 'plan') {
    return count >= 8
      ? 'At this depth every step owns a check and a rollback of its own.'
      : count >= 6
        ? 'At this depth each phase ends with a verification pass before the next begins.'
        : count >= 4
          ? 'At this depth the plan is deliberately tight — every step is load-bearing.'
          : 'Short plans fail on sequencing, not on step count, so the order carries the weight.';
  }
  return count >= 6
    ? 'The longer chain keeps testing, fixing and regression separate — the careful variant.'
    : count >= 5
      ? 'The mid-length chain folds one pair of stages but keeps the regression check standalone.'
      : 'The tight chain folds the regression check into the fix — the fast variant, with the check still on record.';
}
