/** Display name. */
export const yearAssemblyName: string = "Year Assembly Composer";
/** What this module does. */
export const yearAssemblyPurpose: string = "Composes the year assembly from twelve monthly shapes and the narrative arc.";
/** How it works, in prose. */
export const yearAssemblyMethod: string = "Assembly = seasons, pursuit arcs, and the year’s three decisions.";
/** How it typically mis-fires, in prose. */
export const yearAssemblyFailureMode: string = "Year assemblies pretend coherence; the composer states the year’s messes plainly.";
/** Operator note. */
export const yearAssemblyNote: string = "A year reviewed honestly is a year owned; the assembly draws it whole.";
export const yearAssemblySpec = {
  id: "year-assembly",
  name: "Year Assembly Composer",
  purpose: "Composes the year assembly from twelve monthly shapes and the narrative arc.",
} as const;

export interface YearAssemblyInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface YearAssemblyReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function yearAssemblyRun(input: YearAssemblyInput, at: number): YearAssemblyReport {
  const lines: string[] = [];
  lines.push(yearAssemblyName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + yearAssemblyMethod);
  return { moduleId: "year-assembly", subject: input.subject, lines, at };
}

export function yearAssemblyDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "year-assembly", purpose: "Composes the year assembly from twelve monthly shapes and the narrative arc.", ready: true };
}
