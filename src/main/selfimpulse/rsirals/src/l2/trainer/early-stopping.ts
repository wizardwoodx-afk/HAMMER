/**
 * Early stopping + eval-interval hooks for the SAGE training loop.
 * Tracks best eval success rate; stops after `patience` evals without
 * `minDelta` improvement (standard early-stopping, SAGE training recipe).
 */
export interface EvalResult {
  readonly epoch: number;
  readonly successRate: number;
  readonly meanReward: number;
  readonly evalTaskCount: number;
}

export interface EarlyStoppingState {
  evalsDone: number;
  evalsWithoutImprovement: number;
  bestSuccessRate: number;
  bestEpoch: number;
  stopped: boolean;
  stopReason?: string;
}

export class EarlyStopController {
  state: EarlyStoppingState = {
    evalsDone: 0,
    evalsWithoutImprovement: 0,
    bestSuccessRate: Number.NEGATIVE_INFINITY,
    bestEpoch: -1,
    stopped: false,
  };

  constructor(private readonly config: { enabled: boolean; patience: number; minDelta: number }) {}

  /** Records an eval and updates stop state. Returns current state. */
  recordEval(result: EvalResult): EarlyStoppingState {
    this.state.evalsDone += 1;
    const improvement = result.successRate - this.state.bestSuccessRate;
    if (improvement >= this.config.minDelta) {
      this.state.bestSuccessRate = result.successRate;
      this.state.bestEpoch = result.epoch;
      this.state.evalsWithoutImprovement = 0;
    } else {
      this.state.evalsWithoutImprovement += 1;
    }
    // Recomputed (not latched): a later improvement revives training, so
    // `stopped` reflects the current streak, not the worst one.
    if (this.config.enabled && this.state.evalsWithoutImprovement >= this.config.patience) {
      this.state.stopped = true;
      this.state.stopReason =
        `no eval improvement ≥ ${this.config.minDelta} for ${this.state.evalsWithoutImprovement} consecutive evals ` +
        `(best ${this.state.bestSuccessRate.toFixed(3)} @ epoch ${this.state.bestEpoch})`;
    } else {
      this.state.stopped = false;
      this.state.stopReason = undefined;
    }
    return { ...this.state };
  }

  shouldStop(): boolean {
    return this.config.enabled && this.state.stopped;
  }

  /** Eval-interval predicate: run eval when epoch % N === 0. */
  static isEvalEpoch(epoch: number, evalEveryNEpochs: number): boolean {
    return epoch % evalEveryNEpochs === 0;
  }
}

/**
 * Eval-interval hook registry: callbacks invoked at eval epochs (e.g. L4
 * benchmark gates, canary deployment checks). Failures in hooks are surfaced
 * but never silently swallowed.
 */
export class EvalHookRegistry {
  private readonly hooks = new Map<string, (result: EvalResult) => Promise<void> | void>();

  register(id: string, hook: (result: EvalResult) => Promise<void> | void): void {
    this.hooks.set(id, hook);
  }

  unregister(id: string): boolean {
    return this.hooks.delete(id);
  }

  async runAll(result: EvalResult): Promise<{ id: string; error?: string }[]> {
    const outcomes: { id: string; error?: string }[] = [];
    for (const [id, hook] of this.hooks) {
      try {
        await hook(result);
        outcomes.push({ id });
      } catch (err) {
        outcomes.push({ id, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return outcomes;
  }

  list(): readonly string[] {
    return [...this.hooks.keys()];
  }
}
