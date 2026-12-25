/**
 * Campaign reporting: aggregates a RolloutResult into flat, artifact-ready
 * statistics (per-task and per-status success rates, token spend, salvage and
 * timeout accounting, chain success binding for SAGE Eq.1 analysis). Pure
 * functions; consumed by the trainer's per-epoch metrics and audit exports.
 */
import type {
  RolloutGroup,
  RolloutResult,
  RolloutStats,
  RolloutTrajectory,
  TokenAccounting,
  TrajectoryStatus,
} from '../types.js';

export interface TaskRolloutReport {
  readonly taskId: string;
  readonly candidates: number;
  readonly completed: number;
  readonly salvaged: number;
  readonly failed: number;
  readonly successRate: number;
  readonly meanTotalTokens: number;
  readonly meanWallClockMs: number;
}

export interface ChainRolloutReport {
  readonly chainId: string;
  /** Distinct trajectories that solved q¹. */
  readonly firstSuccesses: number;
  /** Pairs where q¹ and q² both succeeded (Eq.1 skill-bonus eligibility). */
  readonly bothSuccesses: number;
  readonly groups: number;
  /** bothSuccesses / groups — the empirical skill-transfer yield. */
  readonly transferYield: number;
}

export interface CampaignReport {
  readonly requestId: string;
  readonly stats: RolloutStats;
  readonly accounting: TokenAccounting;
  readonly statusCounts: Readonly<Record<TrajectoryStatus, number>>;
  readonly overallSuccessRate: number;
  readonly salvageRate: number;
  readonly meanTokensPerTrajectory: number;
  readonly perTask: readonly TaskRolloutReport[];
  readonly perChain: readonly ChainRolloutReport[];
  /** Human-readable one-line digest for logs. */
  readonly digest: string;
}

function statusCountsOf(trajs: readonly RolloutTrajectory[]): Record<TrajectoryStatus, number> {
  const counts: Record<TrajectoryStatus, number> = {
    completed: 0, timeout: 0, aborted: 0, 'model-error': 0, 'budget-exceeded': 0, salvaged: 0,
  };
  for (const t of trajs) counts[t.status] += 1;
  return counts;
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function groupTrajectories(group: RolloutGroup): RolloutTrajectory[] {
  return [...group.candidates];
}

function resultTrajectories(result: RolloutResult): RolloutTrajectory[] {
  const fromGroups = result.groups.flatMap(groupTrajectories);
  const fromChains = result.chains.flatMap((chain) => chain.flatMap(groupTrajectories));
  return [...fromGroups, ...fromChains];
}

/** Builds the full report; chain reports bind q¹ success to q² success per group. */
export function buildCampaignReport(result: RolloutResult): CampaignReport {
  const trajs = resultTrajectories(result);
  const statusCounts = statusCountsOf(trajs);
  const completed = statusCounts.completed + statusCounts.salvaged;
  const overallSuccessRate = trajs.length === 0 ? 0 : completed / trajs.length;

  const byTask = new Map<string, RolloutTrajectory[]>();
  for (const t of trajs) {
    const bucket = byTask.get(t.taskId);
    if (bucket === undefined) byTask.set(t.taskId, [t]);
    else bucket.push(t);
  }
  const perTask: TaskRolloutReport[] = [...byTask.entries()].map(([taskId, ts]) => {
    const done = ts.filter((t) => t.status === 'completed' || t.status === 'salvaged').length;
    const salvaged = ts.filter((t) => t.status === 'salvaged').length;
    return {
      taskId,
      candidates: ts.length,
      completed: done,
      salvaged,
      failed: ts.length - done,
      successRate: ts.length === 0 ? 0 : done / ts.length,
      meanTotalTokens: mean(ts.map((t) => t.totalTokens)),
      meanWallClockMs: mean(ts.map((t) => t.wallClockMs)),
    };
  }).sort((a, b) => a.taskId.localeCompare(b.taskId));

  const perChain: ChainRolloutReport[] = result.chains.map((chain) => {
    const chainId = chain[0]?.chainId ?? chain[0]?.candidates[0]?.chainId ?? 'unknown';
    const firstGroups = chain.filter((g) => g.candidates.some((t) => t.chainPosition === 1) || chain.length === 1);
    const secondGroups = chain.filter((g) => g.candidates.some((t) => t.chainPosition === 2));
    let firstSuccesses = 0;
    let bothSuccesses = 0;
    const groups = Math.max(firstGroups.length, secondGroups.length);
    for (const second of secondGroups) {
      const first = chain.find((g) => g.taskId !== second.taskId && g.candidates[0]?.chainId === second.candidates[0]?.chainId) ?? chain[0];
      const firstOk = first !== undefined && first.candidates.some((t) => t.status === 'completed');
      const secondOk = second.candidates.some((t) => t.status === 'completed');
      if (firstOk) firstSuccesses += 1;
      if (firstOk && secondOk) bothSuccesses += 1;
    }
    return {
      chainId,
      firstSuccesses,
      bothSuccesses,
      groups,
      transferYield: groups === 0 ? 0 : bothSuccesses / groups,
    };
  });

  const digest = `campaign ${result.requestId}: ${completed}/${trajs.length} ok ` +
    `(${(overallSuccessRate * 100).toFixed(1)}%), ${statusCounts.salvaged} salvaged, ` +
    `${result.accounting.totalTokens} tokens, ${result.stats.timeouts} timeouts`;

  return {
    requestId: result.requestId,
    stats: result.stats,
    accounting: result.accounting,
    statusCounts,
    overallSuccessRate,
    salvageRate: trajs.length === 0 ? 0 : statusCounts.salvaged / trajs.length,
    meanTokensPerTrajectory: mean(trajs.map((t) => t.totalTokens)),
    perTask,
    perChain,
    digest,
  };
}

/** Compares two campaign reports on the same task set (promotion gate helper). */
export function compareReports(
  baseline: CampaignReport,
  challenger: CampaignReport,
): { successRateDelta: number; tokenDelta: number; improved: boolean } {
  const successRateDelta = challenger.overallSuccessRate - baseline.overallSuccessRate;
  const tokenDelta = challenger.accounting.totalTokens - baseline.accounting.totalTokens;
  return {
    successRateDelta,
    tokenDelta,
    improved: successRateDelta > 0 || (successRateDelta === 0 && tokenDelta < 0),
  };
}
