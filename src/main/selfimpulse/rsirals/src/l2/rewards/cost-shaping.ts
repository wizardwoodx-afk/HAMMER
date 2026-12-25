/**
 * Cost-aware reward shaping: converts token-accounting into an efficiency
 * signal — a per-trajectory cost (tokens × per-token price), an efficiency
 * bonus relative to the group's successful-candidate median (SAGE §reward
 * design: correct-but-wasteful candidates must not dominate GRPO groups), and
 * over-budget penalties. Pure functions over RolloutTrajectory + budgets.
 */
import type { RolloutGroup, RolloutTrajectory } from '../types.js';
import { AdvantageError } from '../errors.js';

export interface CostShapingConfig {
  /** Price per 1k tokens (prompt and completion may differ). */
  readonly promptPricePer1k: number;
  readonly completionPricePer1k: number;
  /** Max efficiency bonus magnitude (keeps shaping sub-dominant vs r). */
  readonly maxEfficiencyBonus: number;
  /** Penalty per token beyond the trajectory budget. */
  readonly overBudgetPenaltyPer1k: number;
  /** Zero bonus when the group's token spread is below this (degenerate). */
  readonly minSpreadTokens: number;
}

export const DEFAULT_COST_SHAPING_CONFIG: CostShapingConfig = {
  promptPricePer1k: 0.0,
  completionPricePer1k: 0.0,
  maxEfficiencyBonus: 0.1,
  overBudgetPenaltyPer1k: 0.5,
  minSpreadTokens: 16,
};

/** Monetary cost of a trajectory in arbitrary currency units. */
export function trajectoryCost(traj: RolloutTrajectory, config: Partial<CostShapingConfig> = {}): number {
  const cfg = { ...DEFAULT_COST_SHAPING_CONFIG, ...config };
  return (traj.promptTokens / 1000) * cfg.promptPricePer1k + (traj.completionTokens / 1000) * cfg.completionPricePer1k;
}

function median(xs: readonly number[]): number {
  if (xs.length === 0) throw new AdvantageError('median of empty list');
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface EfficiencyResult {
  /** Tokens below/above the successful-candidate median (negative = leaner). */
  readonly tokenDelta: number;
  /** Cost delta vs the median-successful candidate. */
  readonly costDelta: number;
  /** Shaped bonus in [−maxEfficiencyBonus, +maxEfficiencyBonus]. */
  readonly efficiencyBonus: number;
  /** Over-budget penalty (≤ 0; 0 when within budget). */
  readonly overBudgetPenalty: number;
}

/**
 * Efficiency signal for one candidate inside a group. The baseline is the
 * median total tokens over SUCCESSFUL candidates only — punishing failed
 * candidates twice (they already lost the reward) would double-count.
 */
export function efficiencySignal(
  traj: RolloutTrajectory,
  group: RolloutGroup,
  config: Partial<CostShapingConfig> = {},
): EfficiencyResult {
  const cfg = { ...DEFAULT_COST_SHAPING_CONFIG, ...config };
  const successful = group.candidates.filter((c) => c.status === 'completed');
  const baselineTokens = successful.length > 0 ? median(successful.map((c) => c.totalTokens)) : traj.totalTokens;
  const tokenDelta = traj.totalTokens - baselineTokens;
  const spread = group.candidates.length > 1
    ? Math.max(...group.candidates.map((c) => c.totalTokens)) - Math.min(...group.candidates.map((c) => c.totalTokens))
    : 0;
  let efficiencyBonus = 0;
  if (spread >= cfg.minSpreadTokens && baselineTokens > 0) {
    // Linear in relative leanness, clamped to ±maxEfficiencyBonus.
    const relative = -tokenDelta / baselineTokens;
    efficiencyBonus = Math.max(-cfg.maxEfficiencyBonus, Math.min(cfg.maxEfficiencyBonus, relative));
  }
  const costDelta = trajectoryCost(traj, cfg) - (successful.some((c) => c.trajectoryId === traj.trajectoryId) ? median(successful.map((c) => trajectoryCost(c, cfg))) : trajectoryCost(traj, cfg));
  return { tokenDelta, costDelta, efficiencyBonus, overBudgetPenalty: 0 };
}

/**
 * Over-budget penalty against an explicit token budget (per candidate or
 * shared). Penalizes only the excess: penalty = −overBudgetPenaltyPer1k ×
 * (excessTokens / 1000), clamped at −1.0 so the iron-rule give-up penalty
 * stays the strongest negative signal.
 */
export function overBudgetPenalty(traj: RolloutTrajectory, maxTokens: number, config: Partial<CostShapingConfig> = {}): number {
  const cfg = { ...DEFAULT_COST_SHAPING_CONFIG, ...config };
  if (maxTokens <= 0) throw new AdvantageError('maxTokens must be positive');
  const excess = traj.totalTokens - maxTokens;
  if (excess <= 0) return 0;
  return Math.max(-1.0, -(excess / 1000) * cfg.overBudgetPenaltyPer1k);
}

export interface GroupCostReport {
  readonly taskId: string;
  readonly meanTokens: number;
  readonly medianTokens: number;
  readonly tokenSpread: number;
  readonly meanCost: number;
  /** Cost per successful trajectory (marginal cost of success). */
  readonly costPerSuccess: number;
}

/** Aggregate cost statistics for a group (per-epoch metrics feed). */
export function groupCostReport(group: RolloutGroup, config: Partial<CostShapingConfig> = {}): GroupCostReport {
  const trajs = group.candidates;
  if (trajs.length === 0) throw new AdvantageError('groupCostReport requires ≥ 1 candidate');
  const tokens = trajs.map((t) => t.totalTokens);
  const costs = trajs.map((t) => trajectoryCost(t, config));
  const successes = trajs.filter((t) => t.status === 'completed');
  return {
    taskId: group.taskId,
    meanTokens: tokens.reduce((a, b) => a + b, 0) / tokens.length,
    medianTokens: median(tokens),
    tokenSpread: Math.max(...tokens) - Math.min(...tokens),
    meanCost: costs.reduce((a, b) => a + b, 0) / costs.length,
    costPerSuccess: successes.length === 0 ? 0 : successes.reduce((a, t) => a + trajectoryCost(t, config), 0) / successes.length,
  };
}
