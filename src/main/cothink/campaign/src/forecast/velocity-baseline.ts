import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const velocityBaselineName: string = "Velocity Baseline";
/** What this forecast module does. */
export const velocityBaselinePurpose: string = "Learns the campaign’s real pace from finished steps, not from estimates.";
/** How it works, in prose. */
export const velocityBaselineMethod: string = "Velocity = spoons finished per week, rolling four weeks; estimates yield to observations.";
/** How it typically mis-fires, in prose. */
export const velocityBaselineFailureMode: string = "Early velocity is noisy; the baseline needs three data points before it speaks.";
/** Operator note. */
export const velocityBaselineNote: string = "Estimates are wishes; baselines are receipts.";
export const velocityBaselineSpec = {
  id: "velocity-baseline",
  name: "Velocity Baseline",
  purpose: "Learns the campaign’s real pace from finished steps, not from estimates.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function velocityBaselineRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + velocityBaselineMethod);
  return { moduleId: "velocity-baseline", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function velocityBaselineDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "velocity-baseline", purpose: "Learns the campaign’s real pace from finished steps, not from estimates.", ready: true };
}
