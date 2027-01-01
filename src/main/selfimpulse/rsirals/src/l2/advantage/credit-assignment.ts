/**
 * Turn-level credit assignment utilities: distributes a sequence-level
 * advantage across turns via (a) discounted backpropagation (γ-decayed from
 * the terminal advantage — the multi-turn GRPO convention) and (b) turn-level
 * leave-one-out (re-run counterfactuals cost model calls; here we compute the
 * closed-form LOO over per-turn value proxies). Used by PPO-clip export when
 * per-turn TurnPolicyEvaluation records need per-turn advantages.
 */
import type { RolloutTrajectory, RolloutTurn, TurnPolicyEvaluation } from '../types.js';
import { AdvantageError } from '../errors.js';

export interface TurnCreditConfig {
  /** Discount γ applied backwards from the terminal turn. */
  readonly gamma: number;
  /** Whether the final turn carries the full sequence advantage. */
  readonly terminalFullCredit: boolean;
}

export const DEFAULT_TURN_CREDIT_CONFIG: TurnCreditConfig = {
  gamma: 0.95,
  terminalFullCredit: true,
};

/** Token-weighted value proxy for a turn: mean logprob magnitude as a rough standing signal. */
function turnValueProxy(turn: RolloutTurn): number {
  const lps = turn.tokenLogprobs;
  if (lps === undefined || lps.length === 0) return 0;
  return lps.reduce((a, b) => a + b, 0) / lps.length;
}

/**
 * Discounted broadcast: turn t gets A · γ^(T−1−t) (later turns carry more
 * credit). When terminalFullCredit is false the weights are normalized so the
 * discounted sum equals A exactly (sum of weights = 1).
 */
export function discountedTurnAdvantages(
  sequenceAdvantage: number,
  turnCount: number,
  config: Partial<TurnCreditConfig> = {},
): number[] {
  if (turnCount < 1) throw new AdvantageError('turn credit requires ≥ 1 turn');
  const cfg = { ...DEFAULT_TURN_CREDIT_CONFIG, ...config };
  const weights: number[] = [];
  for (let t = 0; t < turnCount; t += 1) {
    weights.push(cfg.gamma ** (turnCount - 1 - t));
  }
  if (!cfg.terminalFullCredit) {
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) throw new AdvantageError('degenerate discount weights');
    return weights.map((w) => (w / total) * sequenceAdvantage);
  }
  return weights.map((w) => w * sequenceAdvantage);
}

/**
 * Turn-level leave-one-out: value proxy v_t = mean logprob of turn t; LOO
 * baseline for turn t is the mean proxy over the other turns. Advantage_t =
 * A_seq · sigmoid(v_t − loo_t) + discounted residual. Purely heuristic —
 * documented as such; verifiable credit assignment remains the trainer's job.
 */
export function leaveOneOutTurnAdvantages(
  trajectory: RolloutTrajectory,
  sequenceAdvantage: number,
  config: Partial<TurnCreditConfig> = {},
): { turnAdvantages: readonly number[]; proxies: readonly number[] } {
  const assistantTurns = trajectory.turns.filter((t) => t.role === 'assistant');
  if (assistantTurns.length === 0) return { turnAdvantages: [], proxies: [] };
  const cfg = { ...DEFAULT_TURN_CREDIT_CONFIG, ...config };
  const proxies = assistantTurns.map(turnValueProxy);
  const looBaseline = proxies.map((_, i) => {
    let sum = 0;
    for (let j = 0; j < proxies.length; j += 1) if (j !== i) sum += proxies[j];
    return proxies.length > 1 ? sum / (proxies.length - 1) : 0;
  });
  const discounted = discountedTurnAdvantages(sequenceAdvantage, assistantTurns.length, cfg);
  const turnAdvantages = proxies.map((v, i) => {
    const relative = 1 / (1 + Math.exp(-(v - looBaseline[i]) * 4)); // scaled sigmoid
    return discounted[i] * relative;
  });
  return { turnAdvantages, proxies };
}

/**
 * Pairs TurnPolicyEvaluation records with their per-turn advantage: evaluations
 * arrive in trajectory order; the k-th evaluation of a trajectory receives the
 * k-th assistant-turn advantage. Returns nulls where no advantage exists.
 */
export function alignTurnEvaluations(
  evaluations: readonly TurnPolicyEvaluation[],
  advantagesByTrajectory: ReadonlyMap<string, readonly number[]>,
): readonly (number | null)[] {
  const counters = new Map<string, number>();
  return evaluations.map((ev) => {
    const advantages = advantagesByTrajectory.get(ev.trajectoryId);
    if (advantages === undefined) return null;
    const k = counters.get(ev.trajectoryId) ?? 0;
    counters.set(ev.trajectoryId, k + 1);
    return k < advantages.length ? advantages[k] : null;
  });
}

/** Aggregates turn credits into per-token credit arrays (PPO exporter input). */
export function expandTurnCreditToTokens(
  turns: readonly RolloutTurn[],
  turnAdvantages: readonly number[],
): readonly number[] {
  if (turnAdvantages.length !== turns.filter((t) => t.role === 'assistant').length) {
    throw new AdvantageError('turn advantage count must match assistant turn count');
  }
  const credits: number[] = [];
  let ai = 0;
  for (const turn of turns) {
    if (turn.role === 'assistant') {
      const n = Math.max(1, turn.tokenCount);
      for (let k = 0; k < n; k += 1) credits.push(turnAdvantages[ai]);
      ai += 1;
    } else {
      for (let k = 0; k < Math.max(1, turn.tokenCount); k += 1) credits.push(0);
    }
  }
  return credits;
}
