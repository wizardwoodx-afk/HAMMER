/**
 * Trajectory quality metrics over rollout candidates: tool-call argument
 * validity, tool success rate, turn-shape statistics, verbosity, and answer
 * redundancy. Consumed by curation filters and fewshot-delta selection
 * (SAGE arXiv:2512.17102 rollout hygiene).
 */
import type { RolloutTrajectory, RolloutTurn } from '../types.js';

export interface TrajectoryMetrics {
  readonly trajectoryId: string;
  readonly taskId: string;
  readonly assistantTurns: number;
  readonly toolTurns: number;
  readonly toolCalls: number;
  /** Fraction of tool-call argument payloads that parse as JSON. */
  readonly validToolJsonRate: number;
  /** Fraction of tool turns whose result is not an error flag. */
  readonly toolSuccessRate: number;
  readonly turnsPerToolCall: number;
  /** Final answer length in chars (0 when absent). */
  readonly answerChars: number;
  /** Fraction of assistant turns repeating an earlier turn's content. */
  readonly repetitionRate: number;
  /** Ratio of tool-observation tokens to assistant tokens. */
  readonly observationRatio: number;
  readonly totalTokens: number;
}

function parseSafe(json: string): boolean {
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
}

function assistantTokenCount(turns: readonly RolloutTurn[]): number {
  return turns.filter((t) => t.role === 'assistant').reduce((a, t) => a + Math.max(1, t.tokenCount), 0);
}

function toolTokenCount(turns: readonly RolloutTurn[]): number {
  return turns.filter((t) => t.role === 'tool').reduce((a, t) => a + Math.max(1, t.tokenCount), 0);
}

/** Computes the full metric set for one trajectory. */
export function computeTrajectoryMetrics(traj: RolloutTrajectory): TrajectoryMetrics {
  const assistantTurns = traj.turns.filter((t) => t.role === 'assistant');
  const toolTurns = traj.turns.filter((t) => t.role === 'tool');
  const toolCalls = traj.turns.flatMap((t) => t.toolCalls ?? []);
  const validJson = toolCalls.filter((c) => parseSafe(c.argumentsJson)).length;

  // Tool success: assistant tool turns immediately followed by a non-flagged
  // tool result (heuristic proxy — infra attaches error flags to content).
  let toolPairs = 0;
  let toolSuccesses = 0;
  for (let i = 0; i < traj.turns.length; i += 1) {
    const t = traj.turns[i];
    if (t.role === 'assistant' && (t.toolCalls?.length ?? 0) > 0) {
      const result = traj.turns[i + 1];
      if (result?.role === 'tool') {
        toolPairs += 1;
        if (!/\berror\b|\bexception\b|\bfailed\b/i.test(result.content)) toolSuccesses += 1;
      }
    }
  }

  const seen = new Set<string>();
  let repeated = 0;
  for (const t of assistantTurns) {
    const key = t.content.trim().toLowerCase();
    if (seen.has(key)) repeated += 1;
    else seen.add(key);
  }

  const assistantTokens = assistantTokenCount(traj.turns);
  const observationTokens = toolTokenCount(traj.turns);
  return {
    trajectoryId: traj.trajectoryId,
    taskId: traj.taskId,
    assistantTurns: assistantTurns.length,
    toolTurns: toolTurns.length,
    toolCalls: toolCalls.length,
    validToolJsonRate: toolCalls.length === 0 ? 1 : validJson / toolCalls.length,
    toolSuccessRate: toolPairs === 0 ? 1 : toolSuccesses / toolPairs,
    turnsPerToolCall: toolCalls.length === 0 ? assistantTurns.length : assistantTurns.length / toolCalls.length,
    answerChars: traj.finalAnswer.trim().length,
    repetitionRate: assistantTurns.length === 0 ? 0 : repeated / assistantTurns.length,
    observationRatio: assistantTokens === 0 ? 0 : observationTokens / assistantTokens,
    totalTokens: traj.totalTokens,
  };
}

/** Aggregates metrics across a group; means over defined fields. */
export function aggregateMetrics(metrics: readonly TrajectoryMetrics[]): {
  meanValidToolJsonRate: number;
  meanToolSuccessRate: number;
  meanRepetitionRate: number;
  meanAssistantTurns: number;
  meanAnswerChars: number;
  lowQualityCount: number;
} {
  if (metrics.length === 0) {
    return { meanValidToolJsonRate: 0, meanToolSuccessRate: 0, meanRepetitionRate: 0, meanAssistantTurns: 0, meanAnswerChars: 0, lowQualityCount: 0 };
  }
  const mean = (f: (m: TrajectoryMetrics) => number): number => metrics.reduce((a, m) => a + f(m), 0) / metrics.length;
  return {
    meanValidToolJsonRate: mean((m) => m.validToolJsonRate),
    meanToolSuccessRate: mean((m) => m.toolSuccessRate),
    meanRepetitionRate: mean((m) => m.repetitionRate),
    meanAssistantTurns: mean((m) => m.assistantTurns),
    meanAnswerChars: mean((m) => m.answerChars),
    // Low quality: repetitive, broken tool JSON, or tool failures dominating.
    lowQualityCount: metrics.filter(
      (m) => m.repetitionRate > 0.3 || m.validToolJsonRate < 0.8 || (m.toolCalls > 0 && m.toolSuccessRate < 0.5),
    ).length,
  };
}
