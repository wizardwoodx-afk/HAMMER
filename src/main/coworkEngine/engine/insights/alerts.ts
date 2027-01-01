// Threshold rule helpers for the insights module.
//
// A rule compares an aggregate against a threshold with one of five
// operators. Validation is explicit so a caller can surface the reason
// without catching exceptions.

import { SERIES_METRIC_LIST, type Millis, type SeriesMetric } from './types';

export const ALERT_OPS = Object.freeze(['>', '<', '>=', '<=', '=='] as const);
export type AlertOp = (typeof ALERT_OPS)[number];

export interface AlertRuleInput {
  readonly id?: string;
  readonly name: string;
  readonly metric: SeriesMetric;
  readonly op: AlertOp;
  readonly threshold: number;
  readonly windowMs: number;
  readonly dedupeMs: number;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

/** Apply an alert operator to a value and threshold. */
export function compareWithOp(op: AlertOp, value: number, threshold: number): boolean {
  switch (op) {
    case '>':
      return value > threshold;
    case '<':
      return value < threshold;
    case '>=':
      return value >= threshold;
    case '<=':
      return value <= threshold;
    case '==':
      return value === threshold;
  }
}

/** Stable dedupe identity for a rule; edits to the threshold keep it. */
export function ruleDedupeKey(ruleId: string): string {
  return `rule:${ruleId}`;
}

/** Validate a threshold rule input. */
export function validateAlertRule(
  input: AlertRuleInput,
): ValidationResult<Required<Omit<AlertRuleInput, 'id'>>> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0) return { ok: false, error: 'rule name must be a non-empty string' };
  if (!SERIES_METRIC_LIST.includes(input.metric)) {
    return {
      ok: false,
      error: `unknown metric "${String(input.metric)}" (expected one of: ${SERIES_METRIC_LIST.join(', ')})`,
    };
  }
  if (!ALERT_OPS.includes(input.op)) {
    return {
      ok: false,
      error: `unknown operator "${String(input.op)}" (expected one of: ${ALERT_OPS.join(', ')})`,
    };
  }
  if (typeof input.threshold !== 'number' || !Number.isFinite(input.threshold)) {
    return { ok: false, error: 'threshold must be a finite number' };
  }
  if (!Number.isFinite(input.windowMs) || input.windowMs < 1_000) {
    return { ok: false, error: 'windowMs must be a number >= 1000' };
  }
  if (!Number.isFinite(input.dedupeMs) || input.dedupeMs < 0) {
    return { ok: false, error: 'dedupeMs must be a number >= 0' };
  }
  return {
    ok: true,
    value: {
      name,
      metric: input.metric,
      op: input.op,
      threshold: input.threshold,
      windowMs: Math.floor(input.windowMs),
      dedupeMs: Math.floor(input.dedupeMs),
    },
  };
}

/** True when a fired-at timestamp is far enough past the last fire. */
export function dedupeAllows(lastFiredAt: Millis | null, now: Millis, dedupeMs: number): boolean {
  return lastFiredAt === null || now - lastFiredAt >= dedupeMs;
}
