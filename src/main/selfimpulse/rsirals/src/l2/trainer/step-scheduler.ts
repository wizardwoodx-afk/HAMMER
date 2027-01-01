/**
 * Step/LR schedule + adaptive KL controller for the L2 training loop.
 * LR schedules: warmup → linear decay | cosine (standard PPO/GRPO recipes).
 * KL controller: proportional control of the reference-penalty coefficient β
 * toward a target KL (Ziegler et al. 2019, arXiv:1909.08593).
 */
import { TrainingLoopError } from '../errors.js';

export type LRScheduleKind = 'constant' | 'linear-decay' | 'cosine';

export interface StepSchedulerConfig {
  readonly kind: LRScheduleKind;
  readonly baseLearningRate: number;
  readonly warmupSteps: number;
  readonly totalSteps: number;
  /** Floor fraction of the base LR at the end of decay (linear/cosine). */
  readonly minLrFraction: number;
}

export const DEFAULT_STEP_SCHEDULER_CONFIG: StepSchedulerConfig = {
  kind: 'linear-decay',
  baseLearningRate: 1e-5,
  warmupSteps: 10,
  totalSteps: 1000,
  minLrFraction: 0.1,
};

/**
 * Deterministic LR at step t ∈ [0, totalSteps):
 *   t < warmup:                lr = base · (t+1)/warmup
 *   linear-decay:              lr = base · (1 − progress·(1−minFrac))
 *   cosine:                    lr = min + (base−min)·0.5·(1+cos(π·progress))
 */
export function learningRateAt(config: StepSchedulerConfig, step: number): number {
  if (config.warmupSteps < 0 || config.totalSteps <= 0) {
    throw new TrainingLoopError('invalid step scheduler config: totalSteps must be > 0');
  }
  if (step < 0) throw new TrainingLoopError('step must be ≥ 0');
  if (config.warmupSteps > 0 && step < config.warmupSteps) {
    return config.baseLearningRate * ((step + 1) / config.warmupSteps);
  }
  const progress = Math.min(1, (step - config.warmupSteps) / Math.max(1, config.totalSteps - config.warmupSteps));
  const minLr = config.baseLearningRate * config.minLrFraction;
  switch (config.kind) {
    case 'constant':
      return config.baseLearningRate;
    case 'linear-decay':
      return config.baseLearningRate * (1 - progress * (1 - config.minLrFraction));
    case 'cosine':
      return minLr + (config.baseLearningRate - minLr) * 0.5 * (1 + Math.cos(Math.PI * progress));
    default: {
      const exhaustive: never = config.kind;
      throw new TrainingLoopError(`unknown LR schedule kind: ${String(exhaustive)}`);
    }
  }
}

export interface KLControllerState {
  /** Current β (reference-penalty coefficient). */
  readonly beta: number;
  /** Most recent observed KL (nats/token). */
  readonly lastKl: number;
  readonly targetKl: number;
  readonly updates: number;
}

/**
 * Adaptive KL controller (Ziegler et al. 2019): β ← β·(1 + k·(KL/target − 1))
 * with hysteresis clamp so β stays finite and positive; β=0 disables the
 * reference penalty until the first KL observation arrives.
 */
export class AdaptiveKLController {
  private beta: number;
  private lastKl = 0;
  private updates = 0;

  constructor(
    private readonly targetKl: number,
    private readonly proportionalGain = 2.0,
    initialBeta = 0.02,
    private readonly minBeta = 1e-4,
    private readonly maxBeta = 20,
  ) {
    if (targetKl <= 0) throw new TrainingLoopError('target KL must be positive');
    this.beta = initialBeta;
  }

  /** Observes the batch KL and updates β by proportional control. */
  observe(kl: number): KLControllerState {
    if (!Number.isFinite(kl) || kl < 0) {
      throw new TrainingLoopError(`invalid KL observation: ${String(kl)}`);
    }
    this.lastKl = kl;
    this.updates += 1;
    const error = kl / this.targetKl - 1;
    const scaled = this.beta * (1 + this.proportionalGain * error);
    this.beta = Math.min(this.maxBeta, Math.max(this.minBeta, scaled));
    return this.state();
  }

  /** Freezes β when KL is in-band (|error| < 10%): hysteresis to avoid oscillation. */
  observeWithHysteresis(kl: number, band = 0.1): KLControllerState {
    const inBand = Math.abs(kl / this.targetKl - 1) < band;
    if (inBand) {
      this.lastKl = kl;
      this.updates += 1;
      return this.state();
    }
    return this.observe(kl);
  }

  get currentBeta(): number {
    return this.beta;
  }

  state(): KLControllerState {
    return { beta: this.beta, lastKl: this.lastKl, targetKl: this.targetKl, updates: this.updates };
  }
}

/**
 * Epoch-countdown helper: maps "N optimization steps per epoch" onto the
 * global step counter and exposes LR + schedule progress for checkpoints.
 */
export class StepTracker {
  private step = 0;

  constructor(private readonly config: StepSchedulerConfig) {}

  /** Advances by n steps and returns the LR effective for those steps. */
  advance(n = 1): { step: number; learningRate: number; progress: number } {
    const lr = learningRateAt(this.config, this.step);
    this.step += n;
    return {
      step: this.step,
      learningRate: lr,
      progress: Math.min(1, this.step / this.config.totalSteps),
    };
  }

  currentLR(): number {
    return learningRateAt(this.config, this.step);
  }

  currentStep(): number {
    return this.step;
  }

  finished(): boolean {
    return this.step >= this.config.totalSteps;
  }

  exportState(): { step: number } {
    return { step: this.step };
  }

  importState(state: { step?: number }): void {
    this.step = state.step ?? 0;
  }
}
