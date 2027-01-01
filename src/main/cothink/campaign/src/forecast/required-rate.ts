import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const requiredRateName: string = "Required Rate";
/** What this forecast module does. */
export const requiredRatePurpose: string = "Computes the pace the deadline demands and states the gap in spoons per week.";
/** How it works, in prose. */
export const requiredRateMethod: string = "Required = remaining spoons / remaining weeks; gap = required minus baseline.";
/** How it typically mis-fires, in prose. */
export const requiredRateFailureMode: string = "Required-rate math scares people into denial; the module states the gap with options, not guilt.";
/** Operator note. */
export const requiredRateNote: string = "The deadline is a rate requirement wearing a date; this module does the division.";
export const requiredRateSpec = {
  id: "required-rate",
  name: "Required Rate",
  purpose: "Computes the pace the deadline demands and states the gap in spoons per week.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function requiredRateRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + requiredRateMethod);
  return { moduleId: "required-rate", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function requiredRateDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "required-rate", purpose: "Computes the pace the deadline demands and states the gap in spoons per week.", ready: true };
}
