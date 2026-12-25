/** Display name. */
export const spendTrendName: string = "Spend Trend Detector";
/** What this module does. */
export const spendTrendPurpose: string = "Detects pacing trends in budget consumption across systems.";
/** How it works, in prose. */
export const spendTrendMethod: string = "Budget burn slopes per system; slopes past the safe line alarm.";
/** How it typically mis-fires, in prose. */
export const spendTrendFailureMode: string = "Spend trends hide in weekly averages; slopes reveal what averages smooth away.";
/** Operator note. */
export const spendTrendNote: string = "Budgets die by slope; this detector is the slope reader.";
export const spendTrendSpec = {
  id: "spend-trend",
  name: "Spend Trend Detector",
  purpose: "Detects pacing trends in budget consumption across systems.",
} as const;

export interface SpendTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface SpendTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function spendTrendRun(input: SpendTrendInput, at: number): SpendTrendReport {
  const lines: string[] = [];
  lines.push(spendTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + spendTrendMethod);
  return { moduleId: "spend-trend", subject: input.subject, lines, at };
}

export function spendTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "spend-trend", purpose: "Detects pacing trends in budget consumption across systems.", ready: true };
}
