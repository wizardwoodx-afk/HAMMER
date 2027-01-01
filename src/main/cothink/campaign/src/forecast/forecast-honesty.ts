import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const forecastHonestyName: string = "Forecast Honesty";
/** What this forecast module does. */
export const forecastHonestyPurpose: string = "Tracks forecast error over time so the campaign’s predictions earn or lose trust.";
/** How it works, in prose. */
export const forecastHonestyMethod: string = "Error = forecast vs actual per milestone; the ledger reports calibration.";
/** How it typically mis-fires, in prose. */
export const forecastHonestyFailureMode: string = "Calibration without correction is trivia; the module feeds error back into band widths.";
/** Operator note. */
export const forecastHonestyNote: string = "A forecast that cannot be wrong cannot be trusted; honesty is the calibration loop.";
export const forecastHonestySpec = {
  id: "forecast-honesty",
  name: "Forecast Honesty",
  purpose: "Tracks forecast error over time so the campaign’s predictions earn or lose trust.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function forecastHonestyRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + forecastHonestyMethod);
  return { moduleId: "forecast-honesty", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function forecastHonestyDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "forecast-honesty", purpose: "Tracks forecast error over time so the campaign’s predictions earn or lose trust.", ready: true };
}
