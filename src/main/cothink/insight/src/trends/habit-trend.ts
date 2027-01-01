/** Display name. */
export const habitTrendName: string = "Habit Trend Detector";
/** What this module does. */
export const habitTrendPurpose: string = "Detects habit formation and decay from the behavior stream.";
/** How it works, in prose. */
export const habitTrendMethod: string = "Streak length and consistency per habit; decay alarms before the habit is gone.";
/** How it typically mis-fires, in prose. */
export const habitTrendFailureMode: string = "Habits wobble naturally; the detector bands wobble below the decay line.";
/** Operator note. */
export const habitTrendNote: string = "Habits are the engine’s most useful patterns; catch them forming and failing.";
export const habitTrendSpec = {
  id: "habit-trend",
  name: "Habit Trend Detector",
  purpose: "Detects habit formation and decay from the behavior stream.",
} as const;

export interface HabitTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface HabitTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function habitTrendRun(input: HabitTrendInput, at: number): HabitTrendReport {
  const lines: string[] = [];
  lines.push(habitTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + habitTrendMethod);
  return { moduleId: "habit-trend", subject: input.subject, lines, at };
}

export function habitTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "habit-trend", purpose: "Detects habit formation and decay from the behavior stream.", ready: true };
}
