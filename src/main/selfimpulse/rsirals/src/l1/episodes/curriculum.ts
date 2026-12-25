/**
 * Task-difficulty estimation and difficulty-band curriculum sampling derived
 * from L1 episode history. Bridges the episode index to the L2 curriculum
 * scheduler: bands tasks into easy/medium/hard from observed success rates and
 * step counts, and proposes the next task type to practice (learning-progress
 * bandit: maximize predicted gain = difficulty × headroom).
 */
import type { EpisodeRecord } from '../schemas/episode.js';
import { clamp, nowIso } from '../utils.js';

export type DifficultyBand = 'easy' | 'medium' | 'hard' | 'unknown';

export interface TaskDifficulty {
  taskType: string;
  band: DifficultyBand;
  /** Observed success rate over the sample window. */
  successRate: number;
  /** Mean step count (normalized in [0,1] against maxSteps). */
  normalizedSteps: number;
  /** Confidence in the estimate: saturates with sample size. */
  confidence: number;
  samples: number;
}

export interface CurriculumOptions {
  /** Window of recent episodes per task type used for estimation. */
  window?: number;
  /** Step count treated as the hard ceiling for normalization. */
  maxSteps?: number;
  /** Minimum samples before a band is assigned (below → 'unknown'). */
  minSamples?: number;
  /** Success-rate thresholds separating easy/medium/hard. */
  easyBelow?: number; // successRate < easyBelow → hard side
  hardAbove?: number; // successRate ≥ hardAbove → easy side
}

const DEFAULTS: Required<CurriculumOptions> = {
  window: 20,
  maxSteps: 40,
  minSamples: 3,
  easyBelow: 0.4,
  hardAbove: 0.85,
};

/**
 * Estimate difficulty for every task type present in the episode set.
 * Band rules: successRate ≥ hardAbove → 'easy'; ≤ easyBelow → 'hard';
 * otherwise 'medium'. Low-step failures bump difficulty one notch.
 */
export function estimateDifficulties(episodes: EpisodeRecord[], options: CurriculumOptions = {}): TaskDifficulty[] {
  const opts = { ...DEFAULTS, ...options };
  const byType = new Map<string, EpisodeRecord[]>();
  for (const e of episodes) {
    const arr = byType.get(e.taskType) ?? [];
    arr.push(e);
    byType.set(e.taskType, arr);
  }
  const out: TaskDifficulty[] = [];
  for (const [taskType, all] of byType) {
    const recent = [...all]
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
      .slice(0, opts.window);
    const n = recent.length;
    const successes = recent.filter((r) => r.outcome === 'success').length;
    const successRate = n === 0 ? 0 : successes / n;
    const meanSteps = recent.reduce((s, r) => s + r.steps.length, 0) / Math.max(1, n);
    const normalizedSteps = clamp(meanSteps / opts.maxSteps, 0, 1);
    const confidence = clamp(n / (opts.minSamples * 3), 0, 1);
    let band: DifficultyBand = 'unknown';
    if (n >= opts.minSamples) {
      band = successRate >= opts.hardAbove ? 'easy' : successRate <= opts.easyBelow ? 'hard' : 'medium';
      // High step count pushes medium → hard (long unsuccessful struggles).
      if (band === 'medium' && normalizedSteps > 0.75 && successRate < 0.6) band = 'hard';
    }
    out.push({ taskType, band, successRate, normalizedSteps, confidence, samples: n });
  }
  return out.sort((a, b) => a.successRate - b.successRate);
}

/** Curriculum proposal: which task type should the agent practice next? */
export interface CurriculumProposal {
  taskType: string;
  reason: string;
  /** Predicted improvement gain in [0,1]. */
  predictedGain: number;
  band: DifficultyBand;
}

export interface CurriculumSamplerOptions extends CurriculumOptions {
  /** Minimum estimated gain for a type to be proposed (else 'diversify'). */
  minGain?: number;
}

/**
 * Learning-progress bandit over difficulty estimates (classic curriculum RL
 * heuristic): gain ≈ headroom(1−successRate) × difficultyWeight × confidence.
 * Hard tasks get a small floor so the agent never fully abandons them; easy
 * saturated types are excluded.
 */
export class CurriculumSampler {
  private readonly opts: Required<CurriculumSamplerOptions>;
  constructor(options: CurriculumSamplerOptions = {}) {
    this.opts = { ...DEFAULTS, minGain: 0.15, ...options };
  }

  /** Propose the next task type to practice from current episode history. */
  propose(episodes: EpisodeRecord[]): CurriculumProposal | null {
    const difficulties = estimateDifficulties(episodes, this.opts);
    if (difficulties.length === 0) return null;
    let best: { d: TaskDifficulty; gain: number } | null = null;
    for (const d of difficulties) {
      if (d.band === 'unknown') continue;
      const headroom = 1 - d.successRate;
      const difficultyWeight = d.band === 'hard' ? 0.9 : d.band === 'medium' ? 1.0 : 0.4;
      const gain = clamp(headroom * difficultyWeight * d.confidence, 0, 1);
      if (d.band === 'easy' && d.successRate >= this.opts.hardAbove && d.confidence >= 1) continue;
      if (!best || gain > best.gain) best = { d, gain };
    }
    if (!best) return null;
    if (best.gain < this.opts.minGain) {
      // Nothing to learn locally — diversify to the least-sampled known type.
      const least = difficulties
        .filter((d) => d.band !== 'unknown')
        .sort((a, b) => a.samples - b.samples)[0];
      if (!least) return null;
      return {
        taskType: least.taskType,
        band: least.band,
        predictedGain: best.gain,
        reason: `diversify: lowest sample count (${least.samples}) among known types`,
      };
    }
    return {
      taskType: best.d.taskType,
      band: best.d.band,
      predictedGain: Number(best.gain.toFixed(3)),
      reason: `${best.d.band} band with successRate=${best.d.successRate.toFixed(2)}, confidence=${best.d.confidence.toFixed(2)}`,
    };
  }

  /** Full band histogram for telemetry. */
  bandHistogram(episodes: EpisodeRecord[]): Record<DifficultyBand, number> {
    const histogram: Record<DifficultyBand, number> = { easy: 0, medium: 0, hard: 0, unknown: 0 };
    for (const d of estimateDifficulties(episodes, this.opts)) histogram[d.band]++;
    return histogram;
  }
}

/**
 * Few-shot picker that samples successful exemplars spread across difficulty
 * bands (one easy anchor + up to two hard/medium exemplars) so prompts contain
 * both achievable and challenging demonstrations.
 */
export function pickBandedFewShot(
  episodes: EpisodeRecord[],
  k = 3,
  options: CurriculumOptions = {},
): EpisodeRecord[] {
  const difficulties = new Map(estimateDifficulties(episodes, options).map((d) => [d.taskType, d]));
  const successful = episodes.filter((e) => e.outcome === 'success');
  const byBand = new Map<DifficultyBand, EpisodeRecord[]>();
  for (const e of successful) {
    const band = difficulties.get(e.taskType)?.band ?? 'unknown';
    const arr = byBand.get(band) ?? [];
    arr.push(e);
    byBand.set(band, arr);
  }
  const picked: EpisodeRecord[] = [];
  const order: DifficultyBand[] = ['hard', 'medium', 'easy', 'unknown'];
  const quota = [Math.ceil(k / 2), Math.floor(k / 2), 0, 0];
  for (let i = 0; i < order.length && picked.length < k; i++) {
    const take = i < 2 ? quota[i] : Math.max(0, k - picked.length);
    const pool = (byBand.get(order[i]) ?? []).sort(
      (a, b) => (b.reward ?? 0) - (a.reward ?? 0),
    );
    picked.push(...pool.slice(0, take));
  }
  return picked.slice(0, k);
}

/** Snapshot record of the curriculum state (persisted by the reporter). */
export interface CurriculumSnapshot {
  generatedAt: string;
  difficulties: TaskDifficulty[];
  proposal: CurriculumProposal | null;
}

export function curriculumSnapshot(episodes: EpisodeRecord[], options: CurriculumSamplerOptions = {}): CurriculumSnapshot {
  const sampler = new CurriculumSampler(options);
  return {
    generatedAt: nowIso(),
    difficulties: estimateDifficulties(episodes, options),
    proposal: sampler.propose(episodes),
  };
}
