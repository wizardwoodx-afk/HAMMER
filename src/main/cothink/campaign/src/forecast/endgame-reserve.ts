import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const endgameReserveName: string = "Endgame Reserve";
/** What this forecast module does. */
export const endgameReservePurpose: string = "Reserves the final week’s capacity for integration and surprise, not for features.";
/** How it works, in prose. */
export const endgameReserveMethod: string = "Reserve = final week’s spoons held out of the plan by default.";
/** How it typically mis-fires, in prose. */
export const endgameReserveFailureMode: string = "Reserves get raided by enthusiasm; the module requires a named decision to spend them.";
/** Operator note. */
export const endgameReserveNote: string = "The last week is where campaigns are won; reserve it or lose it.";
export const endgameReserveSpec = {
  id: "endgame-reserve",
  name: "Endgame Reserve",
  purpose: "Reserves the final week’s capacity for integration and surprise, not for features.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function endgameReserveRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + endgameReserveMethod);
  return { moduleId: "endgame-reserve", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function endgameReserveDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "endgame-reserve", purpose: "Reserves the final week’s capacity for integration and surprise, not for features.", ready: true };
}
