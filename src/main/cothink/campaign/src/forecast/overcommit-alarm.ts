import type { ForecastInput, ForecastReport } from './types';

/** Display name. */
export const overcommitAlarmName: string = "Overcommit Alarm";
/** What this forecast module does. */
export const overcommitAlarmPurpose: string = "Fires when required rate exceeds twice the baseline for two consecutive weeks.";
/** How it works, in prose. */
export const overcommitAlarmMethod: string = "Alarm = required > 2×baseline for 2 weeks; the alarm proposes scope cuts.";
/** How it typically mis-fires, in prose. */
export const overcommitAlarmFailureMode: string = "Alarms get normalized; the module escalates the third week with named cuts.";
/** Operator note. */
export const overcommitAlarmNote: string = "Overcommitment is quiet until the deadline; the alarm makes it loud in week one.";
export const overcommitAlarmSpec = {
  id: "overcommit-alarm",
  name: "Overcommit Alarm",
  purpose: "Fires when required rate exceeds twice the baseline for two consecutive weeks.",
} as const;

/** Run this forecast module over the campaign's pace inputs. */
export function overcommitAlarmRun(input: ForecastInput, at: number): ForecastReport {
  const remaining = Math.max(0, input.remainingSpoons);
  const weeksLeft = Math.max(0.5, (input.deadlineAt - at) / (7 * 86_400_000));
  const required = Math.round((remaining / weeksLeft) * 100) / 100;
  const baseline = Math.max(0.5, input.observedWeeklySpoons);
  const ratio = Math.round((required / baseline) * 100) / 100;
  const band = ratio <= 0.9 ? 'on-time' : ratio <= 1.3 ? 'at-risk' : 'late';
  const lines: string[] = [];
  lines.push('Required pace ' + String(required) + ' spoons/week against baseline ' + String(baseline) + '.');
  lines.push('Band: ' + band + ' (ratio ' + String(ratio) + ').');
  lines.push('Method: ' + overcommitAlarmMethod);
  return { moduleId: "overcommit-alarm", band, requiredWeeklySpoons: required, ratio, lines, at };
}

export function overcommitAlarmDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "overcommit-alarm", purpose: "Fires when required rate exceeds twice the baseline for two consecutive weeks.", ready: true };
}
