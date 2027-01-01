/**
 * Capability self-model: a running per-task-type competence estimate built from
 * episode history. Used by the meta-skill gate (Skill∞: only reflect on
 * generating skills where the agent is neither saturated nor hopeless), the
 * curriculum sampler, and the improvement reporter to detect regressions.
 */
import type { EpisodeRecord } from '../schemas/episode.js';
import type { Competence, SelfModelSnapshot } from '../schemas/analysis.js';
import { clamp, nowIso } from '../utils.js';

export interface SelfModelOptions {
  /** EMA smoothing factor in (0,1]; smaller = slower updates. */
  alpha?: number;
  /** Episode count below which a task type is 'underobserved'. */
  minEpisodes?: number;
  /** Competence drop vs the previous estimate flagged as a regression. */
  regressionThreshold?: number;
  /** Reward weight blended with outcome success in the competence score. */
  rewardWeight?: number;
}

const DEFAULTS: Required<SelfModelOptions> = {
  alpha: 0.3,
  minEpisodes: 3,
  regressionThreshold: 0.15,
  rewardWeight: 0.3,
};

/** Observation that updates the model: one finished episode. */
export interface CompetenceObservation {
  taskType: string;
  outcome: EpisodeRecord['outcome'];
  reward?: number;
  durationMs?: number;
  at?: string;
}

/**
 * The CapabilitySelfModel maintains EMA competence per task type and detects
 * drift. Pure in-memory state; callers persist snapshots via the reporter.
 */
export class CapabilitySelfModel {
  private readonly opts: Required<SelfModelOptions>;
  private readonly state = new Map<string, Competence>();

  constructor(options: SelfModelOptions = {}) {
    this.opts = { ...DEFAULTS, ...options };
  }

  /** Update competence from one finished episode. */
  observe(obs: CompetenceObservation): Competence {
    const prior = this.state.get(obs.taskType);
    const signalValue =
      obs.outcome === 'success' ? 1 : obs.outcome === 'failure' ? 0 : 0.5;
    const blended = clamp(
      (1 - this.opts.rewardWeight) * signalValue +
        this.opts.rewardWeight * clamp(obs.reward ?? signalValue, 0, 1),
      0,
      1,
    );
    if (!prior) {
      const fresh: Competence = {
        taskType: obs.taskType,
        emaSuccess: blended,
        episodesSeen: 1,
        meanReward: clamp(obs.reward ?? signalValue, 0, 1),
        meanDurationMs: obs.durationMs ?? 0,
        currentFailureStreak: obs.outcome === 'failure' ? 1 : 0,
        updatedAt: obs.at ?? nowIso(),
      };
      this.state.set(obs.taskType, fresh);
      return fresh;
    }
    const a = this.opts.alpha;
    const updated: Competence = {
      taskType: obs.taskType,
      emaSuccess: clamp(prior.emaSuccess * (1 - a) + blended * a, 0, 1),
      episodesSeen: prior.episodesSeen + 1,
      meanReward:
        (prior.meanReward * prior.episodesSeen + clamp(obs.reward ?? signalValue, 0, 1)) /
        (prior.episodesSeen + 1),
      meanDurationMs:
        (prior.meanDurationMs * prior.episodesSeen + (obs.durationMs ?? 0)) /
        (prior.episodesSeen + 1),
      currentFailureStreak: obs.outcome === 'failure' ? prior.currentFailureStreak + 1 : 0,
      updatedAt: obs.at ?? nowIso(),
    };
    this.state.set(obs.taskType, updated);
    return updated;
  }

  /** Bulk backfill from episode history (recency order preserved by caller). */
  observeAll(episodes: EpisodeRecord[]): void {
    for (const e of episodes) {
      this.observe({
        taskType: e.taskType,
        outcome: e.outcome,
        reward: e.reward,
        durationMs: e.durationMs,
        at: e.endedAt ?? e.startedAt,
      });
    }
  }

  competenceFor(taskType: string): Competence | null {
    return this.state.get(taskType) ?? null;
  }

  all(): Competence[] {
    return [...this.state.values()].sort((a, b) => b.emaSuccess - a.emaSuccess);
  }

  /** Task types where the agent currently struggles (low EMA, long streak). */
  struggling(minEpisodes = this.opts.minEpisodes): Competence[] {
    return this.all().filter(
      (c) => c.episodesSeen >= minEpisodes && (c.emaSuccess < 0.4 || c.currentFailureStreak >= 3),
    );
  }

  /**
   * Skill∞ meta-reflection gate: generate new skills for a task type only when
   * the agent is neither saturated (≥0.85 EMA) nor hopeless (≤0.1 with ≥5
   * failures) — the improvement band where reflection has evidence to work with.
   */
  shouldReflectFor(taskType: string): { eligible: boolean; reason: string } {
    const c = this.state.get(taskType);
    if (!c) return { eligible: false, reason: 'no observations yet' };
    if (c.episodesSeen < this.opts.minEpisodes) {
      return { eligible: false, reason: `underobserved (${c.episodesSeen} < ${this.opts.minEpisodes})` };
    }
    if (c.emaSuccess >= 0.85) return { eligible: false, reason: 'saturated — little left to learn' };
    if (c.emaSuccess <= 0.1 && c.currentFailureStreak >= 5) {
      return { eligible: false, reason: 'persistent hard failure — needs L4 harness change, not skills' };
    }
    return { eligible: true, reason: `emaSuccess=${c.emaSuccess.toFixed(2)} in improvement band` };
  }

  /** Full snapshot with regression detection (compare vs previously emitted snapshot). */
  snapshot(previous?: SelfModelSnapshot | null): SelfModelSnapshot {
    const competencies = this.all();
    const total = competencies.reduce((s, c) => s + c.emaSuccess, 0);
    const overall = competencies.length === 0 ? 0 : total / competencies.length;
    const regressing: string[] = [];
    if (previous) {
      const prev = new Map(previous.competencies.map((c) => [c.taskType, c]));
      for (const c of competencies) {
        const p = prev.get(c.taskType);
        if (p && p.episodesSeen >= this.opts.minEpisodes && c.emaSuccess < p.emaSuccess - this.opts.regressionThreshold) {
          regressing.push(c.taskType);
        }
      }
    }
    return {
      generatedAt: nowIso(),
      competencies,
      overallSuccess: Number(overall.toFixed(3)),
      regressing,
      underobserved: competencies.filter((c) => c.episodesSeen < this.opts.minEpisodes).map((c) => c.taskType),
    };
  }

  /** Drop a task type (e.g., after harness evolution changes the taxonomy). */
  forget(taskType: string): boolean {
    return this.state.delete(taskType);
  }

  reset(): void {
    this.state.clear();
  }
}

/** Build a self model by replaying a full episode corpus (recency-ordered). */
export function selfModelFromEpisodes(
  episodes: EpisodeRecord[],
  options: SelfModelOptions = {},
): { model: CapabilitySelfModel; snapshot: SelfModelSnapshot } {
  const model = new CapabilitySelfModel(options);
  const ordered = [...episodes].sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
  model.observeAll(ordered);
  return { model, snapshot: model.snapshot() };
}
