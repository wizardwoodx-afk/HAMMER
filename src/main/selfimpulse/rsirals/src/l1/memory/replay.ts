/**
 * ExperienceReplayBuffer — prioritized replay over finished episodes
 * (priority = reward surprise |r - r̄| × outcome weight, EDGE-style) with
 * capacity-based eviction of the least-prioritized, least-sampled entries.
 * Sampling decays priorities so hot entries don't monopolize guidance packs.
 */
import type { L1EventBus as EventBus } from '../ports.js';
import { clamp, nowIso, l1Id } from '../utils.js';
import type { EpisodeRecord } from '../schemas/episode.js';
import type { ExperienceEntry } from '../schemas/memory.js';
import type { ReplayStore } from './store.js';

export interface ReplayBufferOptions {
  capacity?: number;
  /** Exponent on surprise for priority computation. */
  priorityExponent?: number;
  /** Priority decay factor applied to all entries on each push. */
  decayFactor?: number;
  /** Outcome base weights: failures are instructive and keep higher priority. */
  outcomeWeights?: { success: number; failure: number; partial: number };
  /** Emit buffer events on the bus. */
  bus?: EventBus;
}

const DEFAULTS: Required<Omit<ReplayBufferOptions, 'bus'>> = {
  capacity: 1000,
  priorityExponent: 1.0,
  decayFactor: 0.98,
  outcomeWeights: { success: 0.6, failure: 1.0, partial: 0.8 },
};

export class ExperienceReplayBuffer {
  private readonly opts: Required<Omit<ReplayBufferOptions, 'bus'>>;
  private readonly bus?: EventBus;
  private runningMeanReward = 0;
  private seen = 0;
  private totalReward = 0;

  constructor(
    private readonly store: ReplayStore,
    options: ReplayBufferOptions = {},
  ) {
    this.opts = { ...DEFAULTS, ...options };
    this.bus = options.bus;
  }

  /** Mean reward so far (used for surprise computation). */
  get meanReward(): number {
    return this.seen === 0 ? 0 : this.runningMeanReward;
  }

  /**
   * Push a finished episode as an experience entry. Priority:
   *   surprise = |reward - meanRewardPrior|
   *   priority = outcomeWeight(outcome) * surprise^exponent + outcomeFloor
   * The running mean is updated AFTER computing surprise (standard practice).
   */
  async push(episode: EpisodeRecord, signal?: AbortSignal): Promise<ExperienceEntry> {
    const reward = episode.reward ?? (episode.outcome === 'success' ? 1 : episode.outcome === 'failure' ? 0 : 0.5);
    const surprise = Math.abs(reward - this.meanReward);
    const weight = this.opts.outcomeWeights[episode.outcome];
    const priority = clamp(weight * Math.pow(surprise, this.opts.priorityExponent) + 0.05, 0, 10);
    this.seen++;
    this.totalReward += reward;
    this.runningMeanReward = this.totalReward / this.seen;

    // Decay existing priorities slightly (recompute-free EMA-style decay).
    const existing = await this.store.list(signal);
    for (const e of existing) {
      await this.store.update({ ...e, priority: e.priority * this.opts.decayFactor, epoch: e.epoch + 1 }, signal);
    }

    const entry: ExperienceEntry = {
      id: l1Id('exp'),
      episodeId: episode.id,
      taskType: episode.taskType,
      priority,
      surprise,
      reward,
      outcome: episode.outcome,
      transcriptHead: buildTranscriptHead(episode),
      lessons: [],
      sampleCount: 0,
      createdAt: nowIso(),
      epoch: 0,
    };
    await this.store.push(entry, signal);
    await this.enforceCapacity(signal);
    this.bus?.emit('l1.replay.pushed', { episodeId: episode.id, priority });
    return entry;
  }

  /** Attach lessons to an existing entry (from reflection). */
  async attachLessons(episodeId: string, lessons: string[], signal?: AbortSignal): Promise<boolean> {
    const all = await this.store.list(signal);
    const entry = all.find((e) => e.episodeId === episodeId);
    if (!entry) return false;
    await this.store.update(
      { ...entry, lessons: [...new Set([...entry.lessons, ...lessons])].slice(0, 20) },
      signal,
    );
    return true;
  }

  /**
   * Prioritized sampling (proportional to priority^alpha, alpha=1) with a
   * diversity guard: at most half from any single outcome class.
   * Increments sampleCount and decays sampled entries' priority slightly.
   */
  async sample(n: number, taskType?: string, signal?: AbortSignal): Promise<ExperienceEntry[]> {
    let entries = await this.store.list(signal);
    if (taskType) {
      const scoped = entries.filter((e) => e.taskType === taskType);
      if (scoped.length >= n) entries = scoped;
    }
    if (entries.length === 0) return [];
    const byOutcome = new Map<string, ExperienceEntry[]>();
    for (const e of entries) {
      const arr = byOutcome.get(e.outcome) ?? [];
      arr.push(e);
      byOutcome.set(e.outcome, arr);
    }
    const selected: ExperienceEntry[] = [];
    const capPerOutcome = Math.max(1, Math.ceil(n / 2));
    for (const [, arr] of byOutcome) {
      selected.push(...prioritizedSample(arr, Math.min(capPerOutcome, arr.length)));
    }
    const chosen = prioritizedSample(
      selected,
      Math.min(n, selected.length),
    );
    // bookkeeping
    for (const e of chosen) {
      await this.store.update(
        {
          ...e,
          sampleCount: e.sampleCount + 1,
          priority: Math.max(0.01, e.priority * 0.9),
        },
        signal,
      );
    }
    return chosen;
  }

  /** Capacity enforcement: drop lowest (priority / (1 + sampleCount)) entries. */
  private async enforceCapacity(signal?: AbortSignal): Promise<void> {
    const all = await this.store.list(signal);
    if (all.length <= this.opts.capacity) return;
    const ranked = [...all]
      .sort((a, b) => a.priority / (1 + a.sampleCount) - b.priority / (1 + b.sampleCount));
    const toRemove = all.length - this.opts.capacity;
    for (const victim of ranked.slice(0, toRemove)) {
      await this.store.delete(victim.id, signal);
    }
  }

  /** Buffer statistics. */
  async stats(signal?: AbortSignal): Promise<ReplayStats> {
    const all = await this.store.list(signal);
    const byOutcome: Record<string, number> = {};
    let prioritySum = 0;
    let sampledSum = 0;
    for (const e of all) {
      byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;
      prioritySum += e.priority;
      sampledSum += e.sampleCount;
    }
    return {
      size: all.length,
      capacity: this.opts.capacity,
      byOutcome,
      meanPriority: all.length === 0 ? 0 : prioritySum / all.length,
      meanSampleCount: all.length === 0 ? 0 : sampledSum / all.length,
      meanReward: this.meanReward,
    };
  }
}

export interface ReplayStats {
  size: number;
  capacity: number;
  byOutcome: Record<string, number>;
  meanPriority: number;
  meanSampleCount: number;
  meanReward: number;
}

/** Stochastic prioritized sampling without replacement (deterministic via sort when rng absent). */
function prioritizedSample(entries: ExperienceEntry[], n: number): ExperienceEntry[] {
  return [...entries]
    .sort((a, b) => b.priority - a.priority || (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, n);
}

/** Compact transcript head for guidance packs (first 8 steps, truncated). */
export function buildTranscriptHead(episode: EpisodeRecord, maxChars = 4000): string {
  const lines = episode.steps.slice(0, 8).map((s) => {
    const kind = s.kind.toUpperCase();
    const tool = s.toolName ? `(${s.toolName})` : '';
    const mark = s.verdict === 'error' ? '[ERROR]' : '';
    return `#${s.index} ${kind}${tool} ${s.content.slice(0, 300)} ${mark}`.trim();
  });
  return lines.join('\n').slice(0, maxChars);
}

/** Priority recompute helper for tests: recompute priorities after mean shifts. */
export async function recomputePriorities(store: ReplayStore, meanReward: number, exponent = 1.0, weights = DEFAULTS.outcomeWeights, signal?: AbortSignal): Promise<void> {
  const all = await store.list(signal);
  for (const e of all) {
    const surprise = Math.abs(e.reward - meanReward);
    await store.update(
      { ...e, surprise, priority: clamp(weights[e.outcome] * Math.pow(surprise, exponent) + 0.05, 0, 10) },
      signal,
    );
  }
}
