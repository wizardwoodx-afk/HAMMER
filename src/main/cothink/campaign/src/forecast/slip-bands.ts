import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const slipBandsName: string = "Slip Bands";
/** What this forecast module does. */
export const slipBandsPurpose: string = "Bands likely completion into on-time / at-risk / late from current pace variance.";
/** How it works, in prose. */
export const slipBandsMethod: string = "Variance of weekly velocity sets band widths; bands recompute weekly.";
/** How it typically mis-fires, in prose. */
export const slipBandsFailureMode: string = "Bands feel like judgment; they are arithmetic with stated assumptions.";
/** Operator note. */
export const slipBandsNote: string = "A forecast with bands is a forecast; a point estimate is a guess in a suit.";
export const slipBandsSpec = {
  id: "slip-bands",
  name: "Slip Bands",
  purpose: "Bands likely completion into on-time / at-risk / late from current pace variance.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function slipBandsRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + slipBandsMethod);
  return { moduleId: "slip-bands", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function slipBandsDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "slip-bands", purpose: "Bands likely completion into on-time / at-risk / late from current pace variance.", ready: true };
}
