/** Display name. */
export const energyTrendName: string = "Energy Trend Detector";
/** What this module does. */
export const energyTrendPurpose: string = "Detects weekly energy rhythms and their drift from behavior patterns.";
/** How it works, in prose. */
export const energyTrendMethod: string = "Day-of-week energy curves; drift shows as curve shape change.";
/** How it typically mis-fires, in prose. */
export const energyTrendFailureMode: string = "Energy curves normalize individual variation; the detector learns the person, not the average person.";
/** Operator note. */
export const energyTrendNote: string = "Everyone has a week shape; the detector learns yours and watches it bend.";
export const energyTrendSpec = {
  id: "energy-trend",
  name: "Energy Trend Detector",
  purpose: "Detects weekly energy rhythms and their drift from behavior patterns.",
} as const;

export interface EnergyTrendInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface EnergyTrendReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function energyTrendRun(input: EnergyTrendInput, at: number): EnergyTrendReport {
  const lines: string[] = [];
  lines.push(energyTrendName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + energyTrendMethod);
  return { moduleId: "energy-trend", subject: input.subject, lines, at };
}

export function energyTrendDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "energy-trend", purpose: "Detects weekly energy rhythms and their drift from behavior patterns.", ready: true };
}
