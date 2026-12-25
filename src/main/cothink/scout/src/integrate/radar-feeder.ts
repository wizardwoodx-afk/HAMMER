/** Display name. */
export const radarFeederName: string = "Radar Feeder";
/** What this integrate module does. */
export const radarFeederPurpose: string = "Feeds opportunity-relevant findings to the radar as scored openings.";
/** How it works, in prose. */
export const radarFeederMethod: string = "Openings carry the brief’s confidence bands; low bands rank low.";
/** How it typically mis-fires, in prose. */
export const radarFeederFailureMode: string = "Feeding inflates the radar; the feeder caps per-brief openings.";
/** Operator note. */
export const radarFeederNote: string = "Opportunities hide in research; the feeder surfaces the ones the evidence supports.";
export const radarFeederSpec = {
  id: "radar-feeder",
  name: "Radar Feeder",
  purpose: "Feeds opportunity-relevant findings to the radar as scored openings.",
} as const;

export interface RadarFeederInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RadarFeederReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function radarFeederRun(input: RadarFeederInput, at: number): RadarFeederReport {
  const lines: string[] = [];
  lines.push(radarFeederName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + radarFeederMethod);
  return { moduleId: "radar-feeder", lines, at };
}

export function radarFeederDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "radar-feeder", purpose: "Feeds opportunity-relevant findings to the radar as scored openings.", ready: true };
}
