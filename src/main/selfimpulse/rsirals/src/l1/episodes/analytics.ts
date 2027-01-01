/**
 * EpisodeAnalytics — deeper analytics over the episode store: per-task-type
 * success trends across time windows, tool failure rates, token/cost reports
 * and trajectory comparisons. Pure computation over store queries.
 */
import { nowIso } from '../utils.js';
import type { EpisodeQuery, EpisodeRecord } from '../schemas/episode.js';
import type { EpisodeStore } from './store.js';

export interface WindowedMetric {
  windowStart: string;
  windowEnd: string;
  count: number;
  successRate: number;
  meanReward: number;
  meanDurationMs: number;
  meanTokens: number;
}

export interface TaskTypeTrend {
  taskType: string;
  episodes: number;
  successRate: number;
  meanReward: number;
  /** Success rate in the most recent half of the episodes vs the earlier half. */
  recentDelta: number;
  improving: boolean;
}

export interface ToolFailureStat {
  tool: string;
  calls: number;
  errors: number;
  errorRate: number;
  meanLatencyMs: number;
}

export interface CostReport {
  generatedAt: string;
  episodes: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalTokens: number;
  meanTokensPerEpisode: number;
  meanDurationMs: number;
  /** Estimated cost at the provided $/1M-token rates. */
  estimatedCostUsd: number;
}

export interface AnalyticsOptions {
  /** Window count for trend computation. */
  windows?: number;
  /** $ per 1M input tokens for cost estimation. */
  inputCostPerMillion?: number;
  /** $ per 1M output tokens. */
  outputCostPerMillion?: number;
  /** Minimum episodes per task type to compute a trend. */
  minEpisodesForTrend?: number;
}

const DEFAULTS: Required<AnalyticsOptions> = {
  windows: 5,
  inputCostPerMillion: 3,
  outputCostPerMillion: 15,
  minEpisodesForTrend: 4,
};

export class EpisodeAnalytics {
  private readonly opts: Required<AnalyticsOptions>;

  constructor(private readonly store: EpisodeStore, options: AnalyticsOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Windowed success-rate trend across the episode history (chronological). */
  async windowedTrend(query: EpisodeQuery = {}, signal?: AbortSignal): Promise<WindowedMetric[]> {
    const all = await this.store.list({ ...query, sortBy: 'recency', limit: undefined }, signal);
    const chrono = [...all].reverse(); // oldest first
    if (chrono.length === 0) return [];
    const windowSize = Math.max(1, Math.ceil(chrono.length / this.opts.windows));
    const out: WindowedMetric[] = [];
    for (let i = 0; i < chrono.length; i += windowSize) {
      const slice = chrono.slice(i, i + windowSize);
      out.push(windowMetric(slice));
    }
    return out;
  }

  /** Per-task-type trend with improvement detection (recent-vs-earlier halves). */
  async taskTypeTrends(signal?: AbortSignal): Promise<TaskTypeTrend[]> {
    const all = await this.store.list({ sortBy: 'recency', limit: undefined }, signal);
    const byType = new Map<string, EpisodeRecord[]>();
    for (const ep of all) {
      const arr = byType.get(ep.taskType) ?? [];
      arr.push(ep);
      byType.set(ep.taskType, arr);
    }
    const trends: TaskTypeTrend[] = [];
    for (const [taskType, episodes] of byType) {
      if (episodes.length < this.opts.minEpisodesForTrend) continue;
      const chrono = [...episodes].reverse();
      const half = Math.floor(chrono.length / 2);
      const earlier = chrono.slice(0, half);
      const recent = chrono.slice(half);
      const rate = (xs: EpisodeRecord[]) =>
        xs.length === 0 ? 0 : xs.filter((e) => e.outcome === 'success').length / xs.length;
      const recentDelta = rate(recent) - rate(earlier);
      trends.push({
        taskType,
        episodes: episodes.length,
        successRate: rate(chrono),
        meanReward: meanRewardOf(chrono),
        recentDelta,
        improving: recentDelta > 0.02,
      });
    }
    return trends.sort((a, b) => b.episodes - a.episodes);
  }

  /** Tool error statistics across all episodes. */
  async toolFailureStats(signal?: AbortSignal): Promise<ToolFailureStat[]> {
    const all = await this.store.list({ limit: undefined }, signal);
    const stats = new Map<string, { calls: number; errors: number; latency: number }>();
    for (const ep of all) {
      for (const s of ep.steps) {
        if (s.kind !== 'tool_call' || !s.toolName) continue;
        const cur = stats.get(s.toolName) ?? { calls: 0, errors: 0, latency: 0 };
        cur.calls++;
        if (s.verdict === 'error') cur.errors++;
        cur.latency += s.latencyMs;
        stats.set(s.toolName, cur);
      }
    }
    return [...stats]
      .map(([tool, s]) => ({
        tool,
        calls: s.calls,
        errors: s.errors,
        errorRate: s.calls === 0 ? 0 : s.errors / s.calls,
        meanLatencyMs: s.calls === 0 ? 0 : s.latency / s.calls,
      }))
      .sort((a, b) => b.errorRate - a.errorRate || b.calls - a.calls);
  }

  /** Token/cost report over a query scope. */
  async costReport(query: EpisodeQuery = {}, signal?: AbortSignal): Promise<CostReport> {
    const all = await this.store.list({ ...query, limit: undefined }, signal);
    let tokensIn = 0;
    let tokensOut = 0;
    let duration = 0;
    for (const ep of all) {
      tokensIn += ep.totalTokensIn;
      tokensOut += ep.totalTokensOut;
      duration += ep.durationMs;
    }
    return {
      generatedAt: nowIso(),
      episodes: all.length,
      totalTokensIn: tokensIn,
      totalTokensOut: tokensOut,
      totalTokens: tokensIn + tokensOut,
      meanTokensPerEpisode: all.length === 0 ? 0 : (tokensIn + tokensOut) / all.length,
      meanDurationMs: all.length === 0 ? 0 : duration / all.length,
      estimatedCostUsd:
        (tokensIn / 1e6) * this.opts.inputCostPerMillion + (tokensOut / 1e6) * this.opts.outputCostPerMillion,
    };
  }

  /**
   * Compare two trajectory strategies: episodes with vs without a given tool
   * (A/B signal used by the harness-evolution layer).
   */
  async compareWithTool(tool: string, signal?: AbortSignal): Promise<{ withTool: WindowedSummary; withoutTool: WindowedSummary } | null> {
    const all = await this.store.list({ limit: undefined }, signal);
    const withTool: EpisodeRecord[] = [];
    const withoutTool: EpisodeRecord[] = [];
    for (const ep of all) {
      const used = ep.steps.some((s) => s.toolName === tool);
      (used ? withTool : withoutTool).push(ep);
    }
    if (withTool.length === 0 || withoutTool.length === 0) return null;
    return { withTool: summarize(withTool), withoutTool: summarize(withoutTool) };
  }

  /** Flag task types whose success rate dropped by more than the threshold. */
  async regressions(threshold = 0.1, signal?: AbortSignal): Promise<TaskTypeTrend[]> {
    const trends = await this.taskTypeTrends(signal);
    return trends.filter((t) => t.recentDelta < -threshold);
  }
}

export interface WindowedSummary {
  count: number;
  successRate: number;
  meanReward: number;
  meanDurationMs: number;
}

function summarize(eps: EpisodeRecord[]): WindowedSummary {
  return {
    count: eps.length,
    successRate: eps.length === 0 ? 0 : eps.filter((e) => e.outcome === 'success').length / eps.length,
    meanReward: meanRewardOf(eps),
    meanDurationMs: eps.length === 0 ? 0 : eps.reduce((s, e) => s + e.durationMs, 0) / eps.length,
  };
}

function windowMetric(slice: EpisodeRecord[]): WindowedMetric {
  const sorted = [...slice].sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
  const tokens = slice.reduce((s, e) => s + e.totalTokensIn + e.totalTokensOut, 0);
  return {
    windowStart: sorted[0]?.startedAt ?? '',
    windowEnd: sorted[sorted.length - 1]?.endedAt ?? sorted[sorted.length - 1]?.startedAt ?? '',
    count: slice.length,
    successRate: slice.length === 0 ? 0 : slice.filter((e) => e.outcome === 'success').length / slice.length,
    meanReward: meanRewardOf(slice),
    meanDurationMs: slice.length === 0 ? 0 : slice.reduce((s, e) => s + e.durationMs, 0) / slice.length,
    meanTokens: slice.length === 0 ? 0 : tokens / slice.length,
  };
}

function meanRewardOf(eps: EpisodeRecord[]): number {
  const withReward = eps.filter((e) => e.reward !== undefined);
  if (withReward.length === 0) return 0;
  return withReward.reduce((s, e) => s + (e.reward ?? 0), 0) / withReward.length;
}
