/**
 * Process-reward decomposition (PRM-style, Lightman et al. 2023
 * arXiv:2305.20050 + SAGE per-turn shaping): splits the sequence-level
 * verifiable reward into per-assistant-turn credit so multi-turn GRPO and
 * DPO turn-level exports can weight turns individually. Pure functions —
 * no model calls; heuristics are transparent and deterministic.
 */
import type { RolloutTrajectory, VerifierOutcome } from '../types.js';

export interface TurnCredit {
  readonly turnIndex: number;
  /** Role of the credited turn (always assistant in practice). */
  readonly role: 'assistant';
  /** Heuristic quality score of the turn in [0,1]. */
  readonly quality: number;
  /** Signals detected in this turn (explanations for the score). */
  readonly signals: readonly string[];
  /** Fraction of the sequence reward assigned to this turn. */
  readonly weight: number;
}

export interface ProcessRewardDecomposition {
  readonly trajectoryId: string;
  readonly turnCredits: readonly TurnCredit[];
  /** Sum of weights = 1 (unless the trajectory has no assistant turns). */
  readonly totalWeight: number;
}

export interface ProcessRewardOptions {
  /** Reward bonus per productive tool call (bounded). */
  toolUseBonus: number;
  /** Penalty per repeated identical tool call (loop detection). */
  loopPenalty: number;
  /** Bonus for a turn that materially narrows the problem (heuristic). */
  progressBonus: number;
  /** Extra weight on the final answer turn. */
  finalTurnWeight: number;
}

export const DEFAULT_PROCESS_OPTIONS: ProcessRewardOptions = {
  toolUseBonus: 0.15,
  loopPenalty: 0.3,
  progressBonus: 0.1,
  finalTurnWeight: 2.0,
};

/**
 * Decomposes the trajectory into per-turn quality credits.
 *
 * Turn quality heuristics (each contributes additively, clamped to [0,1]):
 *  - +toolUseBonus per unique tool call in the turn;
 *  - −loopPenalty when the turn repeats an identical previous tool call;
 *  - +progressBonus when the turn references results of the previous tool turn
 *    (evidence of reading the environment rather than ignoring it);
 *  - the final answer turn gets `finalTurnWeight`× base weight.
 */
export function decomposeProcessReward(
  traj: RolloutTrajectory,
  outcomes: readonly VerifierOutcome[],
  options: Partial<ProcessRewardOptions> = {},
): ProcessRewardDecomposition {
  const opts = { ...DEFAULT_PROCESS_OPTIONS, ...options };
  const assistantTurns = traj.turns
    .map((t, i) => ({ t, i }))
    .filter((x) => x.t.role === 'assistant');

  if (assistantTurns.length === 0) {
    return { trajectoryId: traj.trajectoryId, turnCredits: [], totalWeight: 0 };
  }

  const seenToolCalls = new Set<string>();
  const credits: TurnCredit[] = [];
  const lastAssistantIdx = assistantTurns[assistantTurns.length - 1].i;

  for (const { t, i } of assistantTurns) {
    const signals: string[] = [];
    let quality = 0.2; // baseline: an assistant turn happened and did something

    const calls = t.toolCalls ?? [];
    const unique = calls.filter((c) => !seenToolCalls.has(`${c.name}:${c.argumentsJson}`));
    for (const c of calls) seenToolCalls.add(`${c.name}:${c.argumentsJson}`);
    if (unique.length > 0) {
      quality += opts.toolUseBonus * Math.min(3, unique.length);
      signals.push(`unique-tool-calls:${unique.length}`);
    }
    if (calls.length > unique.length) {
      quality -= opts.loopPenalty * (calls.length - unique.length);
      signals.push(`repeated-tool-calls:${calls.length - unique.length}`);
    }

    // Read-the-environment heuristic: previous tool turn content referenced.
    const prevTool = [...traj.turns.slice(0, i)].reverse().find((x) => x.role === 'tool');
    if (prevTool !== undefined && t.content.length > 0 && referencesResult(t.content, prevTool.content)) {
      quality += opts.progressBonus;
      signals.push('references-tool-result');
    }

    // Failure narration (honest error reporting) is mildly positive for
    // process supervision: the agent updates instead of hallucinating success.
    if (/error|failed|incorrect|retry|instead/i.test(t.content)) {
      quality += 0.05;
      signals.push('error-awareness');
    }

    quality = Math.max(0, Math.min(1, quality));
    const isFinal = i === lastAssistantIdx;
    credits.push({
      turnIndex: i,
      role: 'assistant',
      quality,
      signals,
      weight: quality * (isFinal ? opts.finalTurnWeight : 1),
    });
  }

  const totalWeight = credits.reduce((a, c) => a + c.weight, 0);
  // Normalize so turn weights sum to 1 (sequence reward is then split
  // proportionally by downstream consumers).
  if (totalWeight > 0) {
    for (const c of credits) {
      (c as { weight: number }).weight = c.weight / totalWeight;
    }
  }

  void outcomes; // outcomes reserved for verifier-aligned turn labeling (future PRM heads)
  return { trajectoryId: traj.trajectoryId, turnCredits: credits, totalWeight };
}

/** True when the assistant turn quotes/echoes tokens from the tool result. */
function referencesResult(assistant: string, toolResult: string): boolean {
  const toolTokens = new Set(
    toolResult
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length > 4),
  );
  if (toolTokens.size === 0) return false;
  const lower = assistant.toLowerCase();
  let hits = 0;
  for (const w of toolTokens) {
    if (lower.includes(w)) hits += 1;
    if (hits >= 2) return true;
  }
  return false;
}

/**
 * Distributes a scalar sequence reward across turns according to the
 * decomposition weights. Used by multi-turn GRPO consumers that want
 * process-weighted per-turn advantages instead of uniform broadcast.
 */
export function distributeSequenceReward(
  decomposition: ProcessRewardDecomposition,
  sequenceReward: number,
): readonly { turnIndex: number; reward: number }[] {
  return decomposition.turnCredits.map((c) => ({
    turnIndex: c.turnIndex,
    reward: decomposition.totalWeight === 0 ? 0 : sequenceReward * c.weight,
  }));
}
