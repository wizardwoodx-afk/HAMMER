/**
 * Token accounting and cost modeling for episodes. Provides a lightweight
 * character-based token estimator (no tokenizer dep), a per-episode cost
 * report (tokens, latency, tool mix) and a budget tracker that flags episodes
 * exceeding configured spend limits. Feeds L1 telemetry and L2 reward shaping.
 */
import type { EpisodeRecord, StepRecord } from '../schemas/episode.js';
import { clamp } from '../utils.js';
// Shared token estimator (single definition lives in memory/working.ts to keep
// the barrel unambiguous).
import { estimateTokens } from '../memory/working.js';

export interface CostModelConfig {
  /** USD per 1K input tokens (0 disables cost math). */
  inputCostPerK?: number;
  /** USD per 1K output tokens. */
  outputCostPerK?: number;
  /** USD per 1K cached input tokens (applies to repeated prefixes; approximated). */
  cachedInputCostPerK?: number;
  /** Assumed fraction of input tokens served from cache. */
  cachedInputFraction?: number;
}

export const DEFAULT_COST_MODEL: Required<CostModelConfig> = {
  inputCostPerK: 0,
  outputCostPerK: 0,
  cachedInputCostPerK: 0,
  cachedInputFraction: 0,
};

/** Per-episode cost/accounting report. */
export interface EpisodeCostReport {
  episodeId: string;
  taskType: string;
  steps: number;
  toolCalls: number;
  erroredSteps: number;
  tokensIn: number;
  tokensOut: number;
  tokensEstimated: number;
  /** chars → token estimate over the full serialized episode (sanity cross-check). */
  costUsd: number;
  /** Latency share of the slowest step (0 when no steps). */
  slowestStepShare: number;
  /** Tool-name → call count histogram (top 8 by count). */
  toolHistogram: Array<{ tool: string; count: number }>;
  /** Outcome verdict for quick filtering. */
  outcome: EpisodeRecord['outcome'];
}

/** Build a cost report for one episode. */
export function episodeCostReport(episode: EpisodeRecord, model: CostModelConfig = {}): EpisodeCostReport {
  const cfg = { ...DEFAULT_COST_MODEL, ...model };
  const toolCounts = new Map<string, number>();
  let toolCalls = 0;
  let errored = 0;
  let stepTokensIn = 0;
  let stepTokensOut = 0;
  let serializedChars = 0;
  let slowest = 0;
  for (const step of episode.steps) {
    if (step.kind === 'tool_call') {
      toolCalls++;
      if (step.toolName) toolCounts.set(step.toolName, (toolCounts.get(step.toolName) ?? 0) + 1);
    }
    if (step.verdict === 'error') errored++;
    stepTokensIn += step.tokensIn;
    stepTokensOut += step.tokensOut;
    slowest = Math.max(slowest, step.latencyMs);
    serializedChars += step.content.length + (step.toolInput?.length ?? 0) + (step.toolOutput?.length ?? 0);
  }
  const tokensEstimated = estimateTokens(episode.taskInput) + estimateTokens(episode.taskOutput) + Math.ceil(serializedChars / 4);
  const cachedIn = stepTokensIn * cfg.cachedInputFraction;
  const uncachedIn = stepTokensIn - cachedIn;
  const costUsd =
    (uncachedIn / 1000) * cfg.inputCostPerK +
    (cachedIn / 1000) * cfg.cachedInputCostPerK +
    (stepTokensOut / 1000) * cfg.outputCostPerK;
  const toolHistogram = [...toolCounts.entries()]
    .map(([tool, count]) => ({ tool, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const totalLatency = episode.steps.reduce((s, x) => s + x.latencyMs, 0);
  return {
    episodeId: episode.id,
    taskType: episode.taskType,
    steps: episode.steps.length,
    toolCalls,
    erroredSteps: errored,
    tokensIn: stepTokensIn || episode.totalTokensIn,
    tokensOut: stepTokensOut || episode.totalTokensOut,
    tokensEstimated,
    costUsd: Number(costUsd.toFixed(6)),
    slowestStepShare: totalLatency === 0 ? 0 : clamp(slowest / totalLatency, 0, 1),
    toolHistogram,
    outcome: episode.outcome,
  };
}

/** Aggregate cost statistics across a batch of episodes. */
export interface AggregateCostStats {
  episodes: number;
  tokensIn: number;
  tokensOut: number;
  meanTokensPerEpisode: number;
  meanCostUsd: number;
  totalCostUsd: number;
  /** Estimated-vs-reported token divergence ratio (>1 means under-reporting). */
  estimationDivergence: number;
  /** p50/p95 episode token totals (sorted-sample interpolation). */
  p50Tokens: number;
  p95Tokens: number;
}

export function aggregateCostStats(episodes: EpisodeRecord[], model: CostModelConfig = {}): AggregateCostStats {
  if (episodes.length === 0) {
    return { episodes: 0, tokensIn: 0, tokensOut: 0, meanTokensPerEpisode: 0, meanCostUsd: 0, totalCostUsd: 0, estimationDivergence: 1, p50Tokens: 0, p95Tokens: 0 };
  }
  const reports = episodes.map((e) => episodeCostReport(e, model));
  const tokensIn = reports.reduce((s, r) => s + r.tokensIn, 0);
  const tokensOut = reports.reduce((s, r) => s + r.tokensOut, 0);
  const estimated = reports.reduce((s, r) => s + r.tokensEstimated, 0);
  const reported = tokensIn + tokensOut;
  const totals = episodes.map((e) => e.totalTokensIn + e.totalTokensOut).sort((a, b) => a - b);
  const totalCost = reports.reduce((s, r) => s + r.costUsd, 0);
  return {
    episodes: episodes.length,
    tokensIn,
    tokensOut,
    meanTokensPerEpisode: Math.round((tokensIn + tokensOut) / episodes.length),
    meanCostUsd: totalCost / episodes.length,
    totalCostUsd: Number(totalCost.toFixed(6)),
    estimationDivergence: reported === 0 ? 1 : Number((estimated / reported).toFixed(3)),
    p50Tokens: percentile(totals, 0.5),
    p95Tokens: percentile(totals, 0.95),
  };
}

/** Nearest-rank-ish percentile of a pre-sorted ascending array. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.ceil(p * sorted.length) - 1, 0, sorted.length - 1);
  return sorted[idx];
}

export interface EpisodeBudget {
  /** Max tokens (in+out) allowed per episode. */
  maxTokensPerEpisode?: number;
  /** Max latency (ms) per episode. */
  maxDurationMs?: number;
  /** Max steps per episode. */
  maxSteps?: number;
  /** Max USD cost per episode (requires a cost model). */
  maxCostUsd?: number;
}

export interface BudgetVerdict {
  withinBudget: boolean;
  violations: string[];
  usage: { tokens: number; durationMs: number; steps: number; costUsd: number };
}

/** Evaluate an episode (or cost report) against a budget. */
export function checkEpisodeBudget(
  episode: Pick<EpisodeRecord, 'id' | 'totalTokensIn' | 'totalTokensOut' | 'durationMs' | 'steps'>,
  budget: EpisodeBudget,
  costUsd = 0,
): BudgetVerdict {
  const tokens = episode.totalTokensIn + episode.totalTokensOut;
  const violations: string[] = [];
  if (budget.maxTokensPerEpisode !== undefined && tokens > budget.maxTokensPerEpisode) {
    violations.push(`tokens ${tokens} > ${budget.maxTokensPerEpisode}`);
  }
  if (budget.maxDurationMs !== undefined && episode.durationMs > budget.maxDurationMs) {
    violations.push(`durationMs ${Math.round(episode.durationMs)} > ${budget.maxDurationMs}`);
  }
  if (budget.maxSteps !== undefined && episode.steps.length > budget.maxSteps) {
    violations.push(`steps ${episode.steps.length} > ${budget.maxSteps}`);
  }
  if (budget.maxCostUsd !== undefined && costUsd > budget.maxCostUsd) {
    violations.push(`costUsd ${costUsd.toFixed(4)} > ${budget.maxCostUsd}`);
  }
  return {
    withinBudget: violations.length === 0,
    violations,
    usage: { tokens, durationMs: episode.durationMs, steps: episode.steps.length, costUsd },
  };
}

/**
 * Incremental per-run token tracker for WorkingMemory/rollout loops: pushes
 * usage samples and reports remaining budget; hard-stops when exhausted.
 */
export class TokenBudgetTracker {
  private used = 0;
  private readonly limit: number;
  constructor(limitTokens: number) {
    this.limit = Math.max(0, limitTokens);
  }
  /** Record consumed tokens; returns remaining budget after the spend. */
  spend(tokens: number): number {
    this.used += Math.max(0, tokens);
    return this.remaining;
  }
  get remaining(): number {
    return Math.max(0, this.limit - this.used);
  }
  get spent(): number {
    return this.used;
  }
  get exhausted(): boolean {
    return this.used >= this.limit;
  }
  /** Fraction of budget consumed, clamped to [0,1]. */
  get utilization(): number {
    return this.limit === 0 ? 1 : clamp(this.used / this.limit, 0, 1);
  }
  reset(): void {
    this.used = 0;
  }
}

/** Token overhead of one step's serialized I/O (recorder-side estimate). */
export function stepTokenOverhead(step: Pick<StepRecord, 'content' | 'toolInput' | 'toolOutput'>): number {
  return (
    estimateTokens(step.content) +
    estimateTokens(step.toolInput ?? '') +
    estimateTokens(step.toolOutput ?? '')
  );
}
