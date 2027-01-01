/**
 * GAE(λ) — Generalized Advantage Estimation over per-turn value estimates
 * (Schulman et al. 2016, arXiv:1506.02438), adapted to agentic trajectories:
 * each assistant turn is a step; deltas use per-turn value estimates V(t) and
 * the shaped trajectory reward as terminal signal:
 *   δ_t = V(t+1) − V(t) + r_t (terminal turn carries the full reward)
 *   A_t = Σ (γλ)^k δ_{t+k};  returns R_t = A_t + V(t)
 * Used when a value baseline (see value-baseline.ts) supplies turn values.
 */
import type { AdvantageConfig, RolloutTrajectory, TurnPolicyEvaluation } from '../types.js';
import { AdvantageError } from '../errors.js';

export interface GAEConfig {
  readonly gamma: number;
  readonly lambda: number;
  /** Whiten advantages with their batch mean/std after estimation. */
  readonly whiten: boolean;
  /** Epsilon guard for whitening std. */
  readonly stdEpsilon: number;
}

export const DEFAULT_GAE_CONFIG: GAEConfig = {
  gamma: 0.99,
  lambda: 0.95,
  whiten: true,
  stdEpsilon: 1e-6,
};

export interface GAETrajectoryInput {
  readonly trajectoryId: string;
  /** Per-assistant-turn value estimates V(t) (from a value baseline). */
  readonly turnValues: readonly number[];
  /** Terminal shaped reward for the whole trajectory. */
  readonly terminalReward: number;
  /** Optional per-turn shaped rewards (process rewards); default: all zero. */
  readonly turnRewards?: readonly number[];
}

export interface GAETrajectoryOutput {
  readonly trajectoryId: string;
  /** GAE advantages per assistant turn. */
  readonly advantages: readonly number[];
  /** Bootstrapped returns per assistant turn (regression targets). */
  readonly returns: readonly number[];
  readonly deltas: readonly number[];
}

/** Core recursion over turn values. `rewards` must have same length as values. */
export function gaeFromTurnValues(
  turnValues: readonly number[],
  turnRewards: readonly number[],
  terminalReward: number,
  config: GAEConfig,
): { advantages: number[]; returns: number[]; deltas: number[] } {
  const T = turnValues.length;
  if (T === 0) return { advantages: [], returns: [], deltas: [] };
  if (turnRewards.length !== T) {
    throw new AdvantageError(`turn rewards length ${turnRewards.length} != turn values length ${T}`);
  }
  // Values shifted: V(T) is the terminal bootstrap — 0 for episodic tasks
  // (the trajectory ended; the terminal reward enters through the last step's
  // reward, never through the bootstrap).
  const valueAt = (t: number): number => (t >= T ? 0 : turnValues[t]);
  const advantages: number[] = new Array(T);
  const returns: number[] = new Array(T);
  const deltas: number[] = new Array(T);
  let gae = 0;
  for (let t = T - 1; t >= 0; t -= 1) {
    const reward = t === T - 1 ? turnRewards[t] + terminalReward : turnRewards[t];
    const delta = valueAt(t + 1) - valueAt(t) + reward;
    deltas[t] = delta;
    gae = delta + config.gamma * config.lambda * gae;
    advantages[t] = gae;
    returns[t] = advantages[t] + valueAt(t);
  }
  return { advantages, returns, deltas };
}

/** Estimates GAE for one trajectory from a value baseline's turn values. */
export function estimateGAE(input: GAETrajectoryInput, config: GAEConfig): GAETrajectoryOutput {
  const rewards = input.turnRewards ?? new Array(input.turnValues.length).fill(0);
  const { advantages, returns, deltas } = gaeFromTurnValues(
    input.turnValues,
    rewards,
    input.terminalReward,
    config,
  );
  return { trajectoryId: input.trajectoryId, advantages, returns, deltas };
}

/**
 * Batch GAE with optional whitening: advantages are centered and scaled by the
 * pooled mean/std across all turns of all trajectories (standard practice,
 * Schulman et al. 2016 §5; also PPO implementations).
 */
export function estimateGAEBatch(
  inputs: readonly GAETrajectoryInput[],
  config: GAEConfig,
): { trajectories: GAETrajectoryOutput[]; mean: number; std: number } {
  const raw = inputs.map((i) => estimateGAE(i, config));
  if (!config.whiten) {
    return { trajectories: raw, mean: 0, std: 0 };
  }
  const all = raw.flatMap((r) => r.advantages);
  if (all.length === 0) return { trajectories: raw, mean: 0, std: 0 };
  const mean = all.reduce((a, x) => a + x, 0) / all.length;
  const variance = all.reduce((a, x) => a + (x - mean) ** 2, 0) / all.length;
  const std = Math.sqrt(variance) + config.stdEpsilon;
  const trajectories = raw.map((r) => ({
    ...r,
    advantages: r.advantages.map((a) => (a - mean) / std),
    returns: r.returns, // returns stay unwhitened: value regression targets
  }));
  return { trajectories, mean, std };
}

/** Converts GAE outputs into per-turn policy evaluations (PPO export mode). */
export function gaeToTurnEvaluations(
  output: GAETrajectoryOutput,
  trajectory: RolloutTrajectory,
  oldLogprobPerTurn: readonly number[],
): TurnPolicyEvaluation[] {
  const assistantTurns = trajectory.turns
    .map((t, i) => ({ t, i }))
    .filter((x) => x.t.role === 'assistant');
  if (assistantTurns.length !== output.advantages.length) {
    throw new AdvantageError(
      `trajectory ${trajectory.trajectoryId}: ${assistantTurns.length} assistant turns vs ${output.advantages.length} GAE steps`,
    );
  }
  return assistantTurns.map(({ t, i }, k) => ({
    trajectoryId: trajectory.trajectoryId,
    turnIndex: i,
    tokens: (t.tokenLogprobs ?? []).map((lp, tok) => ({
      tokenIndex: tok,
      logprobSampled: lp,
      logprobReference: lp,
      logprobNew: lp,
    })),
    oldLogprob: oldLogprobPerTurn[k] ?? t.tokenLogprobs?.reduce((a, x) => a + x, 0) ?? 0,
  }));
}

/** Derives a GAEConfig from the shared AdvantageConfig (γ reused, λ default). */
export function gaeConfigFromAdvantage(config: AdvantageConfig, overrides?: Partial<GAEConfig>): GAEConfig {
  return { ...DEFAULT_GAE_CONFIG, gamma: config.discountGamma, ...overrides };
}
