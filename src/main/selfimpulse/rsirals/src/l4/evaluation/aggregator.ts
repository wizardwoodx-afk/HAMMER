/**
 * Score aggregation + regression detection vs parent (ReHarness
 * arXiv:2610.12668 §"guardrailed self-retraining"; DGM arXiv:2505.22954
 * selection by benchmark performance). Composite = weighted mean over
 * gate-enabled suites; regression = per-suite or composite drop beyond the
 * config-frozen thresholds.
 */
import { type SuiteEvalReport, type ComparisonReport, type RegressionDelta } from '../schemas.js';

export interface AggregatorOptions {
  /** Suite weights (normalized here); missing suites get equal weight. */
  suiteWeights?: Record<string, number>;
  maxPerSuiteRegression: number;
  maxCompositeRegression: number;
  compositeFloor: number;
  maxPassRateLowerBoundDrop: number;
  /** Optional passRateLowerBound drop reference from the parent's stats. */
}

/** Weighted composite over reports; weights normalized across present suites. */
export function compositeScore(reports: readonly SuiteEvalReport[], weights?: Record<string, number>): number {
  if (reports.length === 0) return 0;
  const w = reports.map((r) => {
    const explicit = weights?.[r.benchmarkId];
    return explicit !== undefined && explicit > 0 ? explicit : 1;
  });
  const total = w.reduce((a, x) => a + x, 0);
  if (total <= 0) return 0;
  return w.reduce((acc, wi, i) => acc + wi * reports[i]!.stats.meanScore, 0) / total;
}

/** Build per-suite regression deltas between child and parent reports. */
export function regressionDeltas(
  child: readonly SuiteEvalReport[],
  parent: readonly SuiteEvalReport[],
  maxPerSuiteRegression: number,
  maxPassRateLowerBoundDrop: number,
): RegressionDelta[] {
  const parentById = new Map(parent.map((r) => [r.benchmarkId, r]));
  return child.map((c) => {
    const p = parentById.get(c.benchmarkId);
    const parentScore = p ? p.stats.meanScore : 0;
    const delta = c.stats.meanScore - parentScore;
    const regressed =
      delta < -maxPerSuiteRegression ||
      (p !== undefined && p.stats.passRateLowerBound - c.stats.passRateLowerBound > maxPassRateLowerBoundDrop);
    return {
      benchmarkId: c.benchmarkId,
      parentScore,
      childScore: c.stats.meanScore,
      delta,
      regressed,
    };
  });
}

/**
 * Full comparison: child vs parent. A parent with no evaluation history
 * (root) is scored as 0 on every suite — the first variant only needs to
 * clear the absolute floor, not beat an imaginary baseline.
 */
export function compareWithParent(input: {
  variantId: string;
  parentId: string;
  childReports: readonly SuiteEvalReport[];
  parentReports: readonly SuiteEvalReport[];
  options: AggregatorOptions;
}): ComparisonReport {
  const { options } = input;
  const perBenchmark = regressionDeltas(
    input.childReports,
    input.parentReports,
    options.maxPerSuiteRegression,
    options.maxPassRateLowerBoundDrop,
  );
  const childComposite = compositeScore(input.childReports, options.suiteWeights);
  const parentComposite = compositeScore(input.parentReports, options.suiteWeights);
  const anyRegression = perBenchmark.some((d) => d.regressed);
  const compositeDelta = childComposite - parentComposite;
  return {
    variantId: input.variantId,
    parentId: input.parentId,
    compositeDelta,
    childComposite,
    parentComposite,
    perBenchmark,
    improved: compositeDelta > 0 && !anyRegression,
    anyRegression,
  };
}

/**
 * ScoreAggregator: stateless helpers bound to one config snapshot, plus
 * variant-record score projection used by the archive.
 */
export class ScoreAggregator {
  private readonly options: AggregatorOptions;

  constructor(options: AggregatorOptions) {
    this.options = options;
  }

  composite(reports: readonly SuiteEvalReport[]): number {
    return compositeScore(reports, this.options.suiteWeights);
  }

  compare(input: { variantId: string; parentId: string; childReports: readonly SuiteEvalReport[]; parentReports: readonly SuiteEvalReport[] }): ComparisonReport {
    return compareWithParent({ ...input, options: this.options });
  }

  /** Project reports into archive-record BenchmarkScore entries. */
  toBenchmarkScores(reports: readonly SuiteEvalReport[]): Array<{
    benchmarkId: string;
    score: number;
    passRate: number;
    suiteHash: string;
    taskCount: number;
    evaluatedAt: number;
  }> {
    return reports.map((r) => ({
      benchmarkId: r.benchmarkId,
      score: r.stats.meanScore,
      passRate: r.stats.passRate,
      suiteHash: r.suiteHash,
      taskCount: r.stats.n,
      evaluatedAt: r.evaluatedAt,
    }));
  }

  /**
   * Weakness extraction for the proposer feedback loop: suites below floor
   * or regressed vs parent, with per-task failure families.
   */
  extractWeaknesses(reports: readonly SuiteEvalReport[]): string[] {
    const weaknesses: string[] = [];
    for (const r of reports) {
      if (r.stats.meanScore < this.options.compositeFloor) {
        weaknesses.push(`${r.benchmarkId}: mean score ${r.stats.meanScore.toFixed(3)} below floor ${this.options.compositeFloor}`);
      }
      const failedFamilies = new Map<string, number>();
      for (const o of r.outcomes) {
        if (!o.success) {
          const family = o.taskId.split('/')[0] ?? o.taskId;
          failedFamilies.set(family, (failedFamilies.get(family) ?? 0) + 1);
        }
      }
      for (const [family, count] of failedFamilies) {
        if (count >= 2) weaknesses.push(`${r.benchmarkId}: ${count} failures in family '${family}'`);
      }
      for (const o of r.outcomes) {
        for (const w of o.warnings) {
          if (!weaknesses.includes(`${r.benchmarkId}: ${w}`)) weaknesses.push(`${r.benchmarkId}: ${w}`);
        }
      }
    }
    return weaknesses.slice(0, 20);
  }
}
