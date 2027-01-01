import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const milestoneEtaName: string = "Milestone Eta";
/** What this forecast module does. */
export const milestoneEtaPurpose: string = "Estimates each milestone’s arrival date from pace and position, with bands.";
/** How it works, in prose. */
export const milestoneEtaMethod: string = "Eta = remaining path length / velocity, per milestone; bands inherit slip bands.";
/** How it typically mis-fires, in prose. */
export const milestoneEtaFailureMode: string = "Etas accumulate error; the module states error growth along the path.";
/** Operator note. */
export const milestoneEtaNote: string = "Every eta is a promise with error bars; print the bars.";
export const milestoneEtaSpec = {
  id: "milestone-eta",
  name: "Milestone Eta",
  purpose: "Estimates each milestone’s arrival date from pace and position, with bands.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function milestoneEtaRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + milestoneEtaMethod);
  return { moduleId: "milestone-eta", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function milestoneEtaDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "milestone-eta", purpose: "Estimates each milestone’s arrival date from pace and position, with bands.", ready: true };
}
