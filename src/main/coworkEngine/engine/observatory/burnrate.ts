/**
 * Error-budget and burn-rate math for the SLO engine.
 *
 * An SLO targets a fraction `target` of good events. The error budget over
 * the objective window is `(1 - target) * total` bad events. The burn rate
 * compares observed badness to allowed badness: `burn = badFraction / (1 - target)`.
 * A burn of 1 consumes the budget exactly on schedule. Multi-window alerting
 * requires every configured window to breach, which suppresses both brief
 * spikes and slow burns that a single window misses.
 *
 * Every function is pure and total. Zero traffic and zero budget map to a
 * burn of zero rather than infinity.
 */

/** Input for an error-budget computation. */
export interface ErrorBudgetInput {
  readonly target: number;
  readonly totalEvents: number;
  readonly badEvents: number;
}

/** Result of an error-budget computation. */
export interface ErrorBudgetResult {
  readonly budgetTotal: number;
  readonly budgetUsed: number;
  readonly consumedFraction: number;
  readonly remainingFraction: number;
  readonly exhausted: boolean;
}

function clampTarget(target: number): number {
  return Math.min(1, Math.max(0.01, Number.isFinite(target) ? target : 0.99));
}

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Compute the error budget. The target is clamped to [0.01, 1] so every
 * objective has a finite budget; a consumed fraction is capped at 10 to
 * stay JSON-safe.
 */
export function computeErrorBudget(input: ErrorBudgetInput): ErrorBudgetResult {
  const target = clampTarget(input.target);
  const total = finiteNonNegative(input.totalEvents);
  const bad = Math.min(total, finiteNonNegative(input.badEvents));
  const budgetTotal = (1 - target) * total;
  const consumedFraction = budgetTotal > 0
    ? Math.min(10, bad / budgetTotal)
    : bad > 0 ? 10 : 0;
  return {
    budgetTotal,
    budgetUsed: bad,
    consumedFraction,
    remainingFraction: Math.max(0, 1 - consumedFraction),
    exhausted: budgetTotal > 0 ? bad >= budgetTotal : bad > 0,
  };
}

/** Input for a single-window burn rate. */
export interface BurnRateInput {
  readonly target: number;
  readonly totalEvents: number;
  readonly badEvents: number;
}

/** Result of a single-window burn rate. */
export interface BurnRateResult {
  readonly burnRate: number;
  readonly badFraction: number;
  readonly totalEvents: number;
  readonly badEvents: number;
}

/** Burn rate for one window; zero when there is no traffic or no budget. */
export function computeBurnRate(input: BurnRateInput): BurnRateResult {
  const total = finiteNonNegative(input.totalEvents);
  const bad = Math.min(total, finiteNonNegative(input.badEvents));
  const badFraction = total > 0 ? bad / total : 0;
  const allowedFraction = 1 - clampTarget(input.target);
  const burnRate = allowedFraction > 0 && total > 0 ? badFraction / allowedFraction : 0;
  return { burnRate, badFraction, totalEvents: total, badEvents: bad };
}

/** One configured window's observed counts. */
export interface BurnWindowSnapshot {
  readonly windowMs: number;
  readonly factor: number;
  readonly totalEvents: number;
  readonly badEvents: number;
}

/** Evaluated window with its burn rate and breach flag. */
export interface EvaluatedBurnWindow {
  readonly windowMs: number;
  readonly factor: number;
  readonly totalEvents: number;
  readonly badEvents: number;
  readonly badFraction: number;
  readonly burnRate: number;
  readonly breached: boolean;
  readonly bucketCount: number;
}

/** Verdict over all configured windows. */
export interface MultiWindowVerdict {
  readonly windows: readonly EvaluatedBurnWindow[];
  readonly multiWindowBreach: boolean;
  readonly recovered: boolean;
  readonly maxBurnRate: number;
  readonly minBurnRate: number;
  readonly bucketCount: number;
}

/**
 * Evaluate every configured window and combine them. A breach requires
 * every window to breach with traffic; recovery requires every window to be
 * calm, so the slow window must heal before a page resolves.
 */
export function evaluateMultiWindow(
  target: number,
  windows: readonly BurnWindowSnapshot[],
  recoveryFactor: number,
  bucketCounts: readonly number[] = [],
): MultiWindowVerdict {
  const recovery = Math.min(1, Math.max(0.01, Number.isFinite(recoveryFactor) ? recoveryFactor : 0.5));
  const evaluated: EvaluatedBurnWindow[] = windows.map((window, index) => {
    const burn = computeBurnRate({
      target,
      totalEvents: window.totalEvents,
      badEvents: window.badEvents,
    });
    return {
      windowMs: window.windowMs,
      factor: window.factor,
      totalEvents: burn.totalEvents,
      badEvents: burn.badEvents,
      badFraction: burn.badFraction,
      burnRate: burn.burnRate,
      breached: burn.totalEvents > 0 && burn.burnRate >= window.factor,
      bucketCount: bucketCounts[index] ?? 0,
    };
  });

  const withTraffic = evaluated.filter((window) => window.totalEvents > 0);
  const multiWindowBreach =
    evaluated.length > 0 &&
    evaluated.every((window) => window.breached) &&
    withTraffic.length === evaluated.length;
  const recovered =
    evaluated.length > 0 &&
    evaluated.every(
      (window) => window.totalEvents === 0 || window.burnRate <= window.factor * recovery,
    );
  const rates = withTraffic.map((window) => window.burnRate);
  return {
    windows: evaluated,
    multiWindowBreach,
    recovered,
    maxBurnRate: rates.length > 0 ? Math.max(...rates) : 0,
    minBurnRate: rates.length > 0 ? Math.min(...rates) : 0,
    bucketCount: evaluated.reduce((sum, window) => sum + window.bucketCount, 0),
  };
}

/**
 * Estimate time to budget exhaustion under the current burn rate. Null means
 * the budget never exhausts at this rate or the inputs are degenerate.
 */
export function projectExhaustionMs(
  budgetRemainingFraction: number,
  budgetTotal: number,
  burnRate: number,
  windowMs: number,
): number | null {
  if (!Number.isFinite(burnRate) || burnRate <= 0) return null;
  if (!Number.isFinite(budgetTotal) || budgetTotal <= 0) return null;
  const remainingFraction = Number.isFinite(budgetRemainingFraction)
    ? Math.min(1, Math.max(0, budgetRemainingFraction))
    : 0;
  const remainingBadEvents = remainingFraction * budgetTotal;
  if (remainingBadEvents <= 0) return 0;
  if (!Number.isFinite(windowMs) || windowMs <= 0) return null;
  const consumptionPerMs = (burnRate * budgetTotal) / windowMs;
  if (consumptionPerMs <= 0) return null;
  return Math.max(0, Math.round(remainingBadEvents / consumptionPerMs));
}
