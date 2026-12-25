// Service-level objective definitions and burn-rate evaluation.
//
// An objective watches one series metric over a trailing window against a
// target. `lte` objectives expect the metric at or under the target; `gte`
// objectives expect it at or above. Burn rates follow the multi-window
// practice: a fast window catches spikes, a slow window catches creeping
// degradation. Both are capped at a JSON-safe ceiling.

import {
  SERIES_METRIC_LIST,
  type InsightsConfig,
  type Millis,
  type SeriesMetric,
} from './types';

/** JSON-safe ceiling for a burn rate (Infinity would break serialization). */
export const MAX_BURN = 9999;

export interface ObjectiveDefinition {
  readonly id?: string;
  readonly name: string;
  readonly metric: SeriesMetric;
  readonly target: number;
  readonly comparison: 'lte' | 'gte';
  readonly windowMs: number;
}

export interface ObjectiveRecord extends ObjectiveDefinition {
  readonly id: string;
  readonly current: number;
  readonly errorBudgetRemaining: number;
  readonly burnRate: number;
  readonly healthy: boolean;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** Validate a definition without throwing. */
export function validateObjective(
  definition: ObjectiveDefinition,
): ValidationResult<Required<Omit<ObjectiveDefinition, 'id'>>> {
  const name = typeof definition.name === 'string' ? definition.name.trim() : '';
  if (name.length === 0) return { ok: false, error: 'objective name must be a non-empty string' };
  if (!SERIES_METRIC_LIST.includes(definition.metric)) {
    return {
      ok: false,
      error: `unknown metric "${String(definition.metric)}" (expected one of: ${SERIES_METRIC_LIST.join(', ')})`,
    };
  }
  if (
    typeof definition.target !== 'number' ||
    !Number.isFinite(definition.target) ||
    definition.target < 0
  ) {
    return { ok: false, error: 'target must be a finite number >= 0' };
  }
  if (definition.comparison !== 'lte' && definition.comparison !== 'gte') {
    return {
      ok: false,
      error: `comparison must be "lte" or "gte" (got "${String(definition.comparison)}")`,
    };
  }
  const windowMs = Math.floor(definition.windowMs);
  if (!Number.isFinite(windowMs) || windowMs < 1_000) {
    return { ok: false, error: 'windowMs must be a number >= 1000' };
  }
  return {
    ok: true,
    value: {
      name,
      metric: definition.metric,
      target: definition.target,
      comparison: definition.comparison,
      windowMs,
    },
  };
}

/** Fast/slow burn computation for one evaluation. */
export function computeBurnRates(input: {
  readonly comparison: 'lte' | 'gte';
  readonly target: number;
  readonly current: number;
  readonly fastValue: number;
  readonly slowValue: number;
  readonly windowMs: number;
  readonly burnFastMs: number;
  readonly burnSlowMs: number;
}): { readonly fast: number; readonly slow: number } {
  const fastFraction = input.windowMs > 0 ? input.burnFastMs / input.windowMs : 0;
  const slowFraction = input.windowMs > 0 ? input.burnSlowMs / input.windowMs : 0;
  if (input.comparison === 'lte') {
    const budget = input.target;
    if (budget <= 0) {
      const anyBad = input.current > 0 || input.fastValue > 0 || input.slowValue > 0;
      return { fast: anyBad ? MAX_BURN : 0, slow: anyBad ? MAX_BURN : 0 };
    }
    const allowedFast = budget * fastFraction;
    const allowedSlow = budget * slowFraction;
    return {
      fast: Math.min(MAX_BURN, allowedFast > 0 ? input.fastValue / allowedFast : 0),
      slow: Math.min(MAX_BURN, allowedSlow > 0 ? input.slowValue / allowedSlow : 0),
    };
  }
  const expectedFast = input.target * fastFraction;
  const expectedSlow = input.target * slowFraction;
  const deficitFast = Math.max(0, expectedFast - input.fastValue);
  const deficitSlow = Math.max(0, expectedSlow - input.slowValue);
  return {
    fast: Math.min(
      MAX_BURN,
      expectedFast > 0
        ? deficitFast / expectedFast
        : input.current < input.target
          ? MAX_BURN
          : 0,
    ),
    slow: Math.min(
      MAX_BURN,
      expectedSlow > 0
        ? deficitSlow / expectedSlow
        : input.current < input.target
          ? MAX_BURN
          : 0,
    ),
  };
}

/** Aggregate function the evaluator pulls from (metric + window bounds). */
export type AggregateOf = (metric: SeriesMetric, from: Millis, to: Millis) => number;

/**
 * Evaluate a validated definition at `now`. The returned `burnRate` is the
 * fast burn, rounded to four decimals.
 */
export function evaluateObjective(
  definition: Required<Omit<ObjectiveDefinition, 'id'>>,
  id: string,
  aggregateOf: AggregateOf,
  config: Readonly<InsightsConfig>,
  now: Millis,
): ObjectiveRecord {
  const windowMs = Math.max(1_000, Math.floor(definition.windowMs));
  const from = Math.max(0, now - windowMs);
  const current = aggregateOf(definition.metric, from, now);
  const healthy =
    definition.comparison === 'lte'
      ? current <= definition.target
      : current >= definition.target;
  const errorBudgetRemaining =
    definition.comparison === 'lte'
      ? definition.target - current
      : current - definition.target;

  const fastFrom = Math.max(0, now - config.burnFastMs);
  const slowFrom = Math.max(0, now - config.burnSlowMs);
  const burns = computeBurnRates({
    comparison: definition.comparison,
    target: definition.target,
    current,
    fastValue: aggregateOf(definition.metric, fastFrom, now),
    slowValue: aggregateOf(definition.metric, slowFrom, now),
    windowMs,
    burnFastMs: config.burnFastMs,
    burnSlowMs: config.burnSlowMs,
  });
  return {
    id,
    name: definition.name,
    metric: definition.metric,
    target: definition.target,
    comparison: definition.comparison,
    windowMs,
    current,
    errorBudgetRemaining: round4(errorBudgetRemaining),
    burnRate: round4(burns.fast),
    healthy,
  };
}

/** True when an objective is currently breached. */
export function isBreached(record: ObjectiveRecord): boolean {
  return !record.healthy || record.burnRate >= 1;
}
