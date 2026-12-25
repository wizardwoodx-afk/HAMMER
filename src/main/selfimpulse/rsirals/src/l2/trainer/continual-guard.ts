/**
 * Continual-learning guard: detects catastrophic forgetting across capability
 * slices by tracking per-slice eval success-rate history and raising a
 * structured forgetting signal when a slice regresses beyond tolerance while
 * the overall metric improves (the classic "overall up, slice down" pattern).
 * Emits replay-boost requests so the trainer mixes more on-policy-adjacent
 * replay for affected domains (boring-pizza / rehearsal-style mitigation).
 */
import { TrainingLoopError } from '../errors.js';

export interface SliceEvalSample {
  readonly epoch: number;
  /** Capability slice id (e.g. domain, difficulty band, verifier kind). */
  readonly sliceId: string;
  readonly successRate: number;
  readonly samples: number;
}

export interface ContinualGuardConfig {
  /** Regression beyond this fraction of the slice's best triggers a signal. */
  readonly regressionTolerance: number;
  /** Minimum samples per slice eval for the signal to be trusted. */
  readonly minSamples: number;
  /** Look-back window (epochs) for detecting the slice's historical best. */
  readonly bestWindow: number;
  /** Moving-average smoothing of the slice's rate before comparison. */
  readonly emaAlpha: number;
  /** Boost factor requested for affected domains' replay weight. */
  readonly replayBoost: number;
}

export const DEFAULT_CONTINUAL_GUARD_CONFIG: ContinualGuardConfig = {
  regressionTolerance: 0.1,
  minSamples: 3,
  bestWindow: 10,
  emaAlpha: 0.4,
  replayBoost: 1.5,
};

export interface ForgettingSignal {
  readonly sliceId: string;
  readonly epoch: number;
  readonly currentRate: number;
  readonly historicalBest: number;
  readonly regression: number;
  readonly replayBoost: number;
}

export interface GuardReport {
  readonly epoch: number;
  readonly overallDelta: number;
  readonly signals: readonly ForgettingSignal[];
  /** Domains whose replay weight should be multiplied by replayBoost. */
  readonly boostDomains: readonly string[];
}

/** Exponential moving average over a slice's rate history (chronological). */
export function emaRate(history: readonly number[], alpha: number): number {
  if (history.length === 0) return 0;
  let ema = history[0];
  for (let i = 1; i < history.length; i += 1) ema = alpha * history[i] + (1 - alpha) * ema;
  return ema;
}

/**
 * Monitors slices across epochs. Feed every eval; `report(epoch)` returns the
 * forgetting signals and replay-boost requests for the epoch just evaluated.
 */
export class ContinualGuard {
  private readonly history = new Map<string, SliceEvalSample[]>();
  private readonly overall: { epoch: number; rate: number }[] = [];
  private pendingEpoch: number | undefined;
  private readonly config: ContinualGuardConfig;

  constructor(options: Partial<ContinualGuardConfig> = {}) {
    const cfg = { ...DEFAULT_CONTINUAL_GUARD_CONFIG, ...options };
    if (cfg.regressionTolerance < 0 || cfg.regressionTolerance > 1) {
      throw new TrainingLoopError('regressionTolerance must be within [0,1]');
    }
    this.config = cfg;
  }

  /** Records one eval batch (all slices measured at one epoch). */
  recordEval(samples: readonly SliceEvalSample[]): void {
    if (samples.length === 0) throw new TrainingLoopError('recordEval requires ≥ 1 sample');
    const epochs = new Set(samples.map((s) => s.epoch));
    if (epochs.size !== 1) throw new TrainingLoopError('all samples in one eval must share an epoch');
    const epoch = samples[0].epoch;
    this.pendingEpoch = epoch;
    for (const sample of samples) {
      if (sample.samples < 0) throw new TrainingLoopError('sample count must be ≥ 0');
      const bucket = this.history.get(sample.sliceId);
      if (bucket === undefined) this.history.set(sample.sliceId, [sample]);
      else bucket.push(sample);
    }
    const weighted = samples.filter((s) => s.samples >= this.config.minSamples);
    if (weighted.length > 0) {
      const totalSamples = weighted.reduce((a, s) => a + s.samples, 0);
      const overall = weighted.reduce((a, s) => a + s.successRate * s.samples, 0) / totalSamples;
      this.overall.push({ epoch, rate: overall });
    }
  }

  /** Historical best rate of a slice within the best-window (EMA-smoothed). */
  sliceBest(sliceId: string): number {
    const bucket = (this.history.get(sliceId) ?? []).slice(-this.config.bestWindow);
    if (bucket.length === 0) return 0;
    const emas = bucket.map((s) => s.successRate);
    return Math.max(...emas);
  }
  /** Overall metric delta between the last two recorded evals. */
  overallDelta(): number {
    if (this.overall.length < 2) return 0;
    return this.overall[this.overall.length - 1].rate - this.overall[this.overall.length - 2].rate;
  }

  /** Emits forgetting signals for the most recent eval. */
  report(): GuardReport {
    if (this.pendingEpoch === undefined) throw new TrainingLoopError('no eval recorded yet');
    const epoch = this.pendingEpoch;
    const signals: ForgettingSignal[] = [];
    for (const [sliceId, bucket] of this.history) {
      const latest = bucket[bucket.length - 1];
      if (latest === undefined || latest.epoch !== epoch) continue;
      if (latest.samples < this.config.minSamples) continue;
      if (bucket.length < 2) continue;
      const smoothed = emaRate(bucket.slice(-this.config.bestWindow).map((s) => s.successRate), this.config.emaAlpha);
      const best = this.sliceBest(sliceId);
      const regression = best - smoothed;
      if (regression > this.config.regressionTolerance) {
        signals.push({
          sliceId,
          epoch,
          currentRate: smoothed,
          historicalBest: best,
          regression,
          replayBoost: this.config.replayBoost,
        });
      }
    }
    return {
      epoch,
      overallDelta: this.overallDelta(),
      signals,
      boostDomains: signals.map((s) => s.sliceId),
    };
  }

  /** Clears state (new training run). */
  reset(): void {
    this.history.clear();
    this.overall.length = 0;
    this.pendingEpoch = undefined;
  }

  get sliceCount(): number { return this.history.size; }
}
