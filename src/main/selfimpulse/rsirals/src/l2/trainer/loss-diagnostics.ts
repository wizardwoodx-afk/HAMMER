/**
 * PPO/loss health diagnostics: monitors sequences of PPOStepStats for the
 * classic instability signatures — approximate-KL spikes (z-score over an EWMA
 * baseline), clipped-fraction trends (arXiv:1707.06347 early-stopping
 * heuristic), entropy collapse, and value-loss divergence. Emits a structured
 * health report with recommended actions (halve LR, shrink clip range, stop
 * early) that the TrainingLoop surfaces on PolicyUpdate metrics.
 */
import type { PPOStepStats } from '../types.js';
import { TrainingLoopError } from '../errors.js';

export interface LossDiagnosticsConfig {
  /** Z-score above which an approximate-KL step is a "spike". */
  readonly klSpikeZ: number;
  /** Clipped fraction above which the clip range is considered too wide. */
  readonly clippedFractionWarn: number;
  /** Entropy bonus below which the policy is flagged as collapsing. */
  readonly entropyFloor: number;
  /** EWMA smoothing for baselines (0..1). */
  readonly ewmaAlpha: number;
  /** Consecutive spikes before recommending an LR cut. */
  readonly spikeStreakForLrCut: number;
}

export const DEFAULT_LOSS_DIAGNOSTICS_CONFIG: LossDiagnosticsConfig = {
  klSpikeZ: 3,
  clippedFractionWarn: 0.4,
  entropyFloor: 0.01,
  ewmaAlpha: 0.2,
  spikeStreakForLrCut: 2,
};

export type HealthAction = 'none' | 'halve-lr' | 'shrink-clip' | 'stop-early' | 'increase-entropy-bonus';

export interface LossHealthFinding {
  readonly kind: 'kl-spike' | 'clipped-fraction' | 'entropy-collapse' | 'value-divergence';
  readonly stepIndex: number;
  readonly value: number;
  readonly threshold: number;
  readonly message: string;
}

export interface LossHealthReport {
  readonly stepsAnalyzed: number;
  readonly findings: readonly LossHealthFinding[];
  /** Running means over the analyzed window. */
  readonly means: { ratioMean: number; approximateKl: number; clippedFraction: number; entropyBonus: number; valueLoss: number; policyLoss: number };
  /** Recommended action given the findings (dominant severity wins). */
  readonly recommendedAction: HealthAction;
}

function ewma(values: readonly number[], alpha: number): number {
  if (values.length === 0) return 0;
  let e = values[0];
  for (let i = 1; i < values.length; i += 1) e = alpha * values[i] + (1 - alpha) * e;
  return e;
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

function populationStd(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length);
}

/**
 * Streaming health monitor. Feed each training step's stats; `report()`
 * analyzes the buffered window and produces findings + a recommended action.
 */
export class LossDiagnosticsMonitor {
  private readonly buffer: PPOStepStats[] = [];
  private readonly cfg: LossDiagnosticsConfig;
  private spikeStreak = 0;

  constructor(config: Partial<LossDiagnosticsConfig> = {}) {
    const cfg = { ...DEFAULT_LOSS_DIAGNOSTICS_CONFIG, ...config };
    if (cfg.ewmaAlpha <= 0 || cfg.ewmaAlpha > 1) throw new TrainingLoopError('ewmaAlpha must lie in (0,1]');
    if (cfg.klSpikeZ <= 0) throw new TrainingLoopError('klSpikeZ must be positive');
    this.cfg = cfg;
  }

  /** Records one or more step stats (per trajectory) for a training step. */
  record(stats: readonly PPOStepStats[]): void {
    for (const s of stats) {
      if (!Number.isFinite(s.totalLoss) || !Number.isFinite(s.approximateKl)) {
        throw new TrainingLoopError(`non-finite PPO stats for trajectory ${s.trajectoryId}`);
      }
    }
    this.buffer.push(...stats);
  }

  /** Clears the analysis window (call after each optimizer step). */
  reset(): void {
    this.buffer.length = 0;
  }

  /** Analyzes the current window. */
  report(): LossHealthReport {
    if (this.buffer.length === 0) {
      return { stepsAnalyzed: 0, findings: [], means: { ratioMean: 0, approximateKl: 0, clippedFraction: 0, entropyBonus: 0, valueLoss: 0, policyLoss: 0 }, recommendedAction: 'none' };
    }
    const findings: LossHealthFinding[] = [];
    const kls = this.buffer.map((s) => s.approximateKl);
    const klBaseline = ewma(kls, this.cfg.ewmaAlpha);
    const klStd = populationStd(kls);

    kls.forEach((kl, i) => {
      const z = klStd > 0 ? (kl - klBaseline) / klStd : 0;
      if (z >= this.cfg.klSpikeZ) {
        findings.push({ kind: 'kl-spike', stepIndex: i, value: kl, threshold: this.cfg.klSpikeZ, message: `approximate KL ${kl.toFixed(4)} is ${z.toFixed(1)}σ above the EWMA baseline` });
      }
    });
    // Spike streak across the tail of the window (recent instability).
    let recentSpikes = 0;
    for (let i = kls.length - 1; i >= 0; i -= 1) {
      const z = klStd > 0 ? (kls[i] - klBaseline) / klStd : 0;
      if (z >= this.cfg.klSpikeZ) recentSpikes += 1;
      else break;
    }
    this.spikeStreak = recentSpikes;

    this.buffer.forEach((s, i) => {
      if (s.clippedFraction > this.cfg.clippedFractionWarn) {
        findings.push({ kind: 'clipped-fraction', stepIndex: i, value: s.clippedFraction, threshold: this.cfg.clippedFractionWarn, message: `clipped fraction ${(s.clippedFraction * 100).toFixed(1)}% exceeds warning threshold` });
      }
      if (s.entropyBonus < this.cfg.entropyFloor) {
        findings.push({ kind: 'entropy-collapse', stepIndex: i, value: s.entropyBonus, threshold: this.cfg.entropyFloor, message: `entropy bonus ${s.entropyBonus.toFixed(5)} below floor — policy may be collapsing` });
      }
      if (s.valueLoss > 10 * Math.max(1e-6, mean(this.buffer.map((x) => x.valueLoss)))) {
        findings.push({ kind: 'value-divergence', stepIndex: i, value: s.valueLoss, threshold: 10 * mean(this.buffer.map((x) => x.valueLoss)), message: 'value loss is an outlier vs the window mean' });
      }
    });

    const means = {
      ratioMean: mean(this.buffer.map((s) => s.ratioMean)),
      approximateKl: mean(kls),
      clippedFraction: mean(this.buffer.map((s) => s.clippedFraction)),
      entropyBonus: mean(this.buffer.map((s) => s.entropyBonus)),
      valueLoss: mean(this.buffer.map((s) => s.valueLoss)),
      policyLoss: mean(this.buffer.map((s) => s.policyLoss)),
    };

    let action: HealthAction = 'none';
    if (recentSpikes >= this.cfg.spikeStreakForLrCut) action = 'halve-lr';
    else if (means.clippedFraction > this.cfg.clippedFractionWarn) action = 'shrink-clip';
    else if (means.entropyBonus < this.cfg.entropyFloor) action = 'increase-entropy-bonus';
    if (findings.some((f) => f.kind === 'kl-spike') && means.approximateKl > 0 && klBaseline > 4 * (means.approximateKl || 1)) {
      // Sustained KL blowup: strongest signal.
      action = 'stop-early';
    }
    return { stepsAnalyzed: this.buffer.length, findings, means, recommendedAction: action };
  }

  /** Consecutive recent KL spikes (for external early-stopping hooks). */
  get recentKlSpikeStreak(): number { return this.spikeStreak; }
}
