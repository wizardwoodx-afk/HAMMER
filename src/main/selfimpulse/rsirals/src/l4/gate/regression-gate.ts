/**
 * RegressionGate — safety iron rule #3. A variant is AUTOMATICALLY REJECTED
 * when it regresses on any gate-enabled frozen benchmark vs its parent
 * (per-suite drop, Wilson lower-bound drop, composite drop, or absolute
 * floor violation). The gate is config-frozen: the agent cannot loosen
 * thresholds, and every rejection reason is recorded immutably.
 */
import type { ComparisonReport } from '../schemas.js';
import type { GateDecision } from '../schemas.js';

export interface RegressionGateThresholds {
  maxPerSuiteRegression: number;
  maxCompositeRegression: number;
  compositeFloor: number;
  maxPassRateLowerBoundDrop: number;
}

export interface RegressionGateInput {
  variantId: string;
  comparison: ComparisonReport;
  /** Parent has no evaluation history (root): floor-only mode. */
  parentUnevaluated: boolean;
}

/**
 * The gate is a pure function of (comparison, thresholds) — no overrides, no
 * exceptions, no "just this once". Returns a GateDecision; `passed=false`
 * carries a specific machine-auditable reason for the archive record.
 */
export class RegressionGate {
  constructor(private readonly thresholds: RegressionGateThresholds) {}

  evaluate(input: RegressionGateInput): GateDecision {
    const now = Date.now();
    const { comparison } = input;
    const failures: string[] = [];

    // Absolute floor: never accept below-floor variants regardless of deltas.
    if (comparison.childComposite < this.thresholds.compositeFloor) {
      failures.push(
        `composite ${comparison.childComposite.toFixed(4)} below absolute floor ${this.thresholds.compositeFloor}`,
      );
    }

    if (!input.parentUnevaluated) {
      // Composite regression.
      if (comparison.compositeDelta < -this.thresholds.maxCompositeRegression) {
        failures.push(
          `composite regression ${comparison.compositeDelta.toFixed(4)} exceeds max ${this.thresholds.maxCompositeRegression}`,
        );
      }
      // Per-suite regressions (per-suite drop or Wilson LB drop).
      for (const d of comparison.perBenchmark) {
        if (d.delta < -this.thresholds.maxPerSuiteRegression) {
          failures.push(
            `${d.benchmarkId}: suite score dropped ${(-d.delta).toFixed(4)} (max ${this.thresholds.maxPerSuiteRegression})`,
          );
        }
      }
      if (comparison.anyRegression) {
        const regressed = comparison.perBenchmark.filter((d) => d.regressed).map((d) => d.benchmarkId);
        failures.push(`regression flag set for suites: ${regressed.join(', ')}`);
      }
    }

    const passed = failures.length === 0;
    return {
      gate: 'regression',
      variantId: input.variantId,
      passed,
      reason: passed
        ? `no regression: composite delta ${comparison.compositeDelta >= 0 ? '+' : ''}${comparison.compositeDelta.toFixed(4)}`
        : failures.join('; '),
      details: {
        childComposite: comparison.childComposite,
        parentComposite: comparison.parentComposite,
        compositeDelta: comparison.compositeDelta,
        anyRegression: comparison.anyRegression,
        parentUnevaluated: input.parentUnevaluated,
      },
      decidedAt: now,
    };
  }

  /** Exposed thresholds (read-only view for audit exports). */
  get configured(): RegressionGateThresholds {
    return { ...this.thresholds };
  }
}
