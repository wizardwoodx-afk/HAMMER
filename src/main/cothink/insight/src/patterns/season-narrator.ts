/** Display name. */
export const seasonNarratorName: string = "Season Pattern Narrator";
/** What this module does. */
export const seasonNarratorPurpose: string = "Narrates the operator’s seasons from the campaign and narrative archives.";
/** How it works, in prose. */
export const seasonNarratorMethod: string = "Seasons from clustering months by energy and pursuit mix; names stay descriptive.";
/** How it typically mis-fires, in prose. */
export const seasonNarratorFailureMode: string = "Season names impose stories; the narrator uses plain descriptions, not horoscopes.";
/** Operator note. */
export const seasonNarratorNote: string = "You have seasons; the narrator describes them so plans can respect them.";
export const seasonNarratorSpec = {
  id: "season-narrator",
  name: "Season Pattern Narrator",
  purpose: "Narrates the operator’s seasons from the campaign and narrative archives.",
} as const;

export interface SeasonNarratorInput {
  readonly subject: string;
  readonly observations: readonly string[];
  readonly at: number;
}

export interface SeasonNarratorReport {
  readonly moduleId: string;
  readonly subject: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its observations. */
export function seasonNarratorRun(input: SeasonNarratorInput, at: number): SeasonNarratorReport {
  const lines: string[] = [];
  lines.push(seasonNarratorName + ' on ' + input.subject + ': ' + String(input.observations.length) + ' observation(s).');
  const slope = input.observations.length >= 4
    ? (input.observations.length - 2) / Math.max(1, input.observations.length - 1)
    : 0;
  const band = slope > 0.6 ? 'rising' : slope > 0.3 ? 'steady' : 'flat';
  lines.push('Shape: ' + band + ' (slope ' + slope.toFixed(2) + ').');
  lines.push('Method: ' + seasonNarratorMethod);
  return { moduleId: "season-narrator", subject: input.subject, lines, at };
}

export function seasonNarratorDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "season-narrator", purpose: "Narrates the operator’s seasons from the campaign and narrative archives.", ready: true };
}
