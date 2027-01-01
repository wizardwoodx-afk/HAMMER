/** Display name. */
export const stalenessAlarmName: string = "Staleness Alarm";
/** What this refresh module does. */
export const stalenessAlarmPurpose: string = "Alarms when a brief passes two half-lives without a successful refresh.";
/** How it works, in prose. */
export const stalenessAlarmMethod: string = "Alarm escalates to the approval inbox with the brief’s age stated.";
/** How it typically mis-fires, in prose. */
export const stalenessAlarmFailureMode: string = "Alarms get snoozed into noise; the alarm escalates by age, not repetition.";
/** Operator note. */
export const stalenessAlarmNote: string = "Stale briefs do not look stale; the alarm is the smell test.";
export const stalenessAlarmSpec = {
  id: "staleness-alarm",
  name: "Staleness Alarm",
  purpose: "Alarms when a brief passes two half-lives without a successful refresh.",
} as const;

export interface StalenessAlarmInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface StalenessAlarmReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function stalenessAlarmRun(input: StalenessAlarmInput, at: number): StalenessAlarmReport {
  const lines: string[] = [];
  lines.push(stalenessAlarmName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + stalenessAlarmMethod);
  return { moduleId: "staleness-alarm", lines, at };
}

export function stalenessAlarmDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "staleness-alarm", purpose: "Alarms when a brief passes two half-lives without a successful refresh.", ready: true };
}
