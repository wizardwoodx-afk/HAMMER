/**
 * Eval comparator: compares two epochs' per-task eval outcomes with the
 * statistics layer (paired permutation test + Cohen's d + Wilson intervals)
 * and emits a go/no-go promotion recommendation consumed by the training
 * loop's eval hooks and by L4 benchmark gates.
 */
import { TrainingLoopError } from '../errors.js';
import { bootstrapMeanCI, cohensD, pairedPermutationTest, wilsonInterval } from '../metrics/statistics.js';

export interface EvalSample {
  /** Per-task binary/continuous eval outcomes keyed by taskId (matched pairs). */
  readonly outcomes: ReadonlyMap<string, number>;
  /** Epoch identifier for reporting. */
  readonly label: string;
}

export interface EvalComparison {
  readonly baselineLabel: string;
  readonly candidateLabel: string;
  readonly matchedTasks: number;
  readonly meanBaseline: number;
  readonly meanCandidate: number;
  readonly meanDifference: number;
  readonly pValue: number;
  readonly significant: boolean;
  readonly effectSize: number;
  readonly candidateCI: { lower: number; upper: number; level: number };
  /** Recommendation: promote only on significant positive difference. */
  readonly recommendation: 'promote' | 'hold' | 'regress';
}

/** Matches two eval samples on shared taskIds; throws when too few overlap. */
export function matchSamples(baseline: EvalSample, candidate: EvalSample, minOverlap = 2): { baseline: number[]; candidate: number[]; taskIds: string[] } {
  const taskIds = [...baseline.outcomes.keys()].filter((id) => candidate.outcomes.has(id)).sort();
  if (taskIds.length < minOverlap) {
    throw new TrainingLoopError(
      `eval comparison needs ≥ ${minOverlap} matched tasks, found ${taskIds.length}`,
    );
  }
  return {
    baseline: taskIds.map((id) => baseline.outcomes.get(id) as number),
    candidate: taskIds.map((id) => candidate.outcomes.get(id) as number),
    taskIds,
  };
}

export function compareEvals(
  baseline: EvalSample,
  candidate: EvalSample,
  options: { permutations?: number; rng?: () => number; ciLevel?: number } = {},
): EvalComparison {
  const matched = matchSamples(baseline, candidate);
  const test = pairedPermutationTest(matched.candidate, matched.baseline, {
    permutations: options.permutations,
    rng: options.rng,
  });
  const baselineValues = matched.baseline.filter((v) => v === 0 || v === 1);
  const isBinary = baselineValues.length === matched.baseline.length;
  const meanCandidate = matched.candidate.reduce((a, x) => a + x, 0) / matched.candidate.length;
  let candidateCI: EvalComparison['candidateCI'];
  if (isBinary) {
    const successes = matched.candidate.filter((v) => v === 1).length;
    const wilson = wilsonInterval(successes, matched.candidate.length, options.ciLevel ?? 0.95);
    candidateCI = { lower: wilson.lower, upper: wilson.upper, level: options.ciLevel ?? 0.95 };
  } else {
    const boot = bootstrapMeanCI(matched.candidate, { level: options.ciLevel ?? 0.95, rng: options.rng });
    candidateCI = { lower: boot.lower, upper: boot.upper, level: boot.level };
  }
  const meanBaseline = matched.baseline.reduce((a, x) => a + x, 0) / matched.baseline.length;
  const recommendation: EvalComparison['recommendation'] =
    test.significant && test.meanDifference > 0
      ? 'promote'
      : test.significant && test.meanDifference < 0
        ? 'regress'
        : 'hold';
  return {
    baselineLabel: baseline.label,
    candidateLabel: candidate.label,
    matchedTasks: matched.taskIds.length,
    meanBaseline,
    meanCandidate,
    meanDifference: test.meanDifference,
    pValue: test.pValue,
    significant: test.significant,
    effectSize: cohensD(matched.candidate, matched.baseline),
    candidateCI,
    recommendation,
  };
}

/**
 * Sliding-window eval history with best-so-far tracking — the early-stopping
 * layer consumes the "no improvement in N evals" signal from here.
 */
export class EvalHistory {
  private readonly entries: { label: string; mean: number }[] = [];
  private bestIndex = -1;
  private bestMean = Number.NEGATIVE_INFINITY;

  record(label: string, mean: number): { isBest: boolean; evalsSinceBest: number } {
    this.entries.push({ label, mean });
    const isBest = mean > this.bestMean;
    if (isBest) {
      this.bestMean = mean;
      this.bestIndex = this.entries.length - 1;
    }
    return { isBest, evalsSinceBest: this.entries.length - 1 - this.bestIndex };
  }

  evalsSinceBest(): number {
    return this.entries.length === 0 ? 0 : this.entries.length - 1 - Math.max(0, this.bestIndex);
  }

  bestMeanValue(): number {
    return this.bestMean === Number.NEGATIVE_INFINITY ? 0 : this.bestMean;
  }

  size(): number {
    return this.entries.length;
  }

  history(): readonly { label: string; mean: number }[] {
    return [...this.entries];
  }
}
