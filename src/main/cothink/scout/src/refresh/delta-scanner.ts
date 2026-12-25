/** Display name. */
export const deltaScannerName: string = "Delta Scanner";
/** What this refresh module does. */
export const deltaScannerPurpose: string = "Scans re-fetched sources for changed content since the last round.";
/** How it works, in prose. */
export const deltaScannerMethod: string = "Deltas by content hash per source; changes spawn claim updates.";
/** How it typically mis-fires, in prose. */
export const deltaScannerFailureMode: string = "Delta noise from boilerplate; the scanner hashes stripped content, not raw.";
/** Operator note. */
export const deltaScannerNote: string = "The web moves quietly; deltas are how the brief hears it move.";
export const deltaScannerSpec = {
  id: "delta-scanner",
  name: "Delta Scanner",
  purpose: "Scans re-fetched sources for changed content since the last round.",
} as const;

export interface DeltaScannerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface DeltaScannerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function deltaScannerRun(input: DeltaScannerInput, at: number): DeltaScannerReport {
  const lines: string[] = [];
  lines.push(deltaScannerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + deltaScannerMethod);
  return { moduleId: "delta-scanner", lines, at };
}

export function deltaScannerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "delta-scanner", purpose: "Scans re-fetched sources for changed content since the last round.", ready: true };
}
