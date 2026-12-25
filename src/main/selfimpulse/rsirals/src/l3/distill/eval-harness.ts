// Distillation evaluation harness: pre/post distillation comparison with
// paired bootstrap significance testing and a promote/rollback verdict.

import type { Task } from '../base.js';
import type { RolloutEngine, RolloutOptions } from '../ports.js';
import { checkAbort, mean, seededRandom } from '../base.js';
import { headToHead } from '../search/rating.js';

export interface EvalHarnessOptions {
  readonly bootstrapSamples?: number; // default 1000
  readonly significanceLevel?: number; // default 0.05
  readonly seed?: number;
  readonly rolloutOptions?: RolloutOptions;
}

export interface EvalComparison {
  readonly baselineScore: number;
  readonly candidateScore: number;
  readonly meanDelta: number;
  readonly pValue: number; // bootstrap one-sided p for the observed delta direction
  readonly significant: boolean;
  readonly verdict: 'promote' | 'rollback' | 'inconclusive';
  readonly samples: number;
}

export class DistillEvalHarness {
  private readonly options: Required<EvalHarnessOptions>;

  constructor(options: EvalHarnessOptions = {}) {
    this.options = {
      bootstrapSamples: options.bootstrapSamples ?? 1000,
      significanceLevel: options.significanceLevel ?? 0.05,
      seed: options.seed ?? Date.now() >>> 0,
      rolloutOptions: options.rolloutOptions ?? {},
    };
  }

  /** Evaluate both configurations on the same task batch (paired). */
  async compare(
    baselineEngine: RolloutEngine,
    candidateEngine: RolloutEngine,
    tasks: readonly Task[],
    signal?: AbortSignal,
  ): Promise<EvalComparison> {
    checkAbort(signal);
    const baseline = await baselineEngine.runBatch(tasks, this.options.rolloutOptions, signal);
    const candidate = await candidateEngine.runBatch(tasks, { ...this.options.rolloutOptions, workflowId: 'distilled' }, signal);
    const baselineScores = baseline.map((t) => t.outcome.score);
    const candidateScores = candidate.map((t) => t.outcome.score);
    return this.compareScores(baselineScores, candidateScores);
  }

  /** Paired bootstrap comparison over pre-computed scores. */
  compareScores(baselineScores: readonly number[], candidateScores: readonly number[]): EvalComparison {
    const n = Math.min(baselineScores.length, candidateScores.length);
    const deltas: number[] = [];
    for (let i = 0; i < n; i++) deltas.push(candidateScores[i] - baselineScores[i]);
    const meanDelta = mean(deltas);

    const rng = seededRandom(this.options.seed);
    let exceed = 0;
    if (n === 0) {
      return { baselineScore: 0, candidateScore: 0, meanDelta: 0, pValue: 1, significant: false, verdict: 'inconclusive', samples: 0 };
    }
    for (let b = 0; b < this.options.bootstrapSamples; b++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += deltas[Math.floor(rng() * n)];
      if (sum / n > 0) exceed++;
    }
    // Two one-sided bootstrap tails: pUpper is evidence that delta > 0,
    // pLower evidence that delta < 0. The reported pValue is the tail for the
    // observed direction, so a clearly better candidate gets p ≈ 0 (not ≈ 1).
    const pUpper = (this.options.bootstrapSamples - exceed) / this.options.bootstrapSamples;
    const pLower = exceed / this.options.bootstrapSamples;
    const pValue = meanDelta >= 0 ? pUpper : pLower;
    const significant = pValue < this.options.significanceLevel;
    const verdict: EvalComparison['verdict'] = significant && meanDelta > 0
      ? 'promote'
      : significant && meanDelta < 0
        ? 'rollback'
        : 'inconclusive';
    return {
      baselineScore: mean(baselineScores.slice(0, n)),
      candidateScore: mean(candidateScores.slice(0, n)),
      meanDelta,
      pValue,
      significant,
      verdict,
      samples: n,
    };
  }

  /** Non-paired convenience: compare against a scalar baseline. */
  compareAgainstScalar(candidateScores: readonly number[], baseline: number): EvalComparison {
    return this.compareScores(candidateScores.map(() => baseline), candidateScores);
  }

  /** Head-to-head sign-test summary as a secondary signal. */
  headToHeadSummary(baselineScores: readonly number[], candidateScores: readonly number[]) {
    return headToHead(candidateScores, baselineScores);
  }
}
