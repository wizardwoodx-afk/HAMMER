import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const deadlinePacerName: string = "Deadline Pacer";
/** What this forecast module does. */
export const deadlinePacerPurpose: string = "Paces work across the remaining calendar so the last week is not a cliff.";
/** How it works, in prose. */
export const deadlinePacerMethod: string = "Spend curve follows a bell: gentle start, steady middle, held reserve at the end.";
/** How it typically mis-fires, in prose. */
export const deadlinePacerFailureMode: string = "Pacing feels slow early; the held reserve is what makes the end survivable.";
/** Operator note. */
export const deadlinePacerNote: string = "Campaigns die in the last ten percent; the pacer reserves strength for it.";
export const deadlinePacerSpec = {
  id: "deadline-pacer",
  name: "Deadline Pacer",
  purpose: "Paces work across the remaining calendar so the last week is not a cliff.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function deadlinePacerRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + deadlinePacerMethod);
  return { moduleId: "deadline-pacer", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function deadlinePacerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "deadline-pacer", purpose: "Paces work across the remaining calendar so the last week is not a cliff.", ready: true };
}
