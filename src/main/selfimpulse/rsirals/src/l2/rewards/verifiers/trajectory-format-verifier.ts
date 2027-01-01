/**
 * Trajectory-format verifier: structural sanity of the agent trajectory —
 * turn bounds, tool-call JSON validity, sane role alternation, presence of a
 * final assistant answer, required tool use. Part of the verifiable-reward
 * iron rules (SPEC); SAGE (arXiv:2512.17102) format reward r_format.
 */
import type { RolloutTrajectory, VerifierConfig, VerifierOutcome } from '../../types.js';
import { outcome, type RolloutTrajectoryTaskRef, type Verifier } from './base.js';

interface TrajectoryFormatOptions {
  minTurns: number;
  maxTurns: number;
  requireValidToolJson: boolean;
  requireSaneAlternation: boolean;
  requireFinalAnswer: boolean;
  requireToolUse: boolean;
}

export class TrajectoryFormatVerifier implements Verifier {
  constructor(readonly config: VerifierConfig) {}

  async verify(
    trajectory: RolloutTrajectory,
    _reference: RolloutTrajectoryTaskRef,
    _signal?: AbortSignal,
  ): Promise<VerifierOutcome> {
    const startedAt = Date.now();
    const opts = this.config.options as unknown as TrajectoryFormatOptions;
    const turns = trajectory.turns;
    const problems: string[] = [];

    if (turns.length < opts.minTurns) problems.push(`too few turns (${turns.length} < ${opts.minTurns})`);
    if (turns.length > opts.maxTurns) problems.push(`too many turns (${turns.length} > ${opts.maxTurns})`);

    const toolCalls = turns.flatMap((t) => t.toolCalls ?? []);
    if (opts.requireValidToolJson) {
      for (const call of toolCalls) {
        try {
          JSON.parse(call.argumentsJson);
        } catch {
          problems.push(`tool call ${call.id} (${call.name}) has invalid JSON arguments`);
        }
      }
    }
    if (opts.requireToolUse && toolCalls.length === 0) {
      problems.push('no tool invocations although task requires tool use');
    }
    if (opts.requireSaneAlternation && !saneAlternation(turns)) {
      problems.push('insane role alternation (assistant/tool sequencing)');
    }
    if (opts.requireFinalAnswer) {
      const hasFinal = turns.some(
        (t) => t.role === 'assistant' && (t.toolCalls === undefined || t.toolCalls.length === 0) && t.content.trim().length > 0,
      );
      if (!hasFinal) problems.push('no final assistant answer');
    }
    // Empty assistant content with no tool calls is a degenerate turn.
    const degenerate = turns.filter(
      (t) => t.role === 'assistant' && t.content.trim() === '' && (t.toolCalls === undefined || t.toolCalls.length === 0),
    ).length;
    if (degenerate > 0) problems.push(`${degenerate} empty assistant turn(s)`);

    // Partial credit: fraction of format checks that passed.
    const checksTotal = 6;
    const checksFailed = problems.length;
    const score = Math.max(0, 1 - checksFailed / checksTotal);
    const passed = problems.length === 0;
    return outcome(
      this.config,
      'trajectory-format',
      passed,
      score,
      passed ? 'trajectory format valid' : problems.join('; '),
      startedAt,
      { problems },
    );
  }
}

export function saneAlternation(turns: readonly { role: string }[]): boolean {
  // Rules: never two tool turns in a row without an assistant between;
  // never a tool turn as the first turn; never a tool turn as the last.
  if (turns.length === 0) return true;
  if (turns[0].role === 'tool') return false;
  if (turns[turns.length - 1].role === 'tool') return false;
  for (let i = 1; i < turns.length; i += 1) {
    if (turns[i].role === 'tool' && turns[i - 1].role === 'tool') return false;
  }
  return true;
}
