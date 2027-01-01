/** Display name. */
export const supersedeMarkerName: string = "Supersede Marker";
/** What this refresh module does. */
export const supersedeMarkerPurpose: string = "Marks claims superseded by newer evidence while keeping the history.";
/** How it works, in prose. */
export const supersedeMarkerMethod: string = "Superseded claims stay readable with their old band and a pointer.";
/** How it typically mis-fires, in prose. */
export const supersedeMarkerFailureMode: string = "Supersession tempts deletion; the marker refuses: history is evidence.";
/** Operator note. */
export const supersedeMarkerNote: string = "A brief that forgets what it used to say cannot explain what it says now.";
export const supersedeMarkerSpec = {
  id: "supersede-marker",
  name: "Supersede Marker",
  purpose: "Marks claims superseded by newer evidence while keeping the history.",
} as const;

export interface SupersedeMarkerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface SupersedeMarkerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function supersedeMarkerRun(input: SupersedeMarkerInput, at: number): SupersedeMarkerReport {
  const lines: string[] = [];
  lines.push(supersedeMarkerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + supersedeMarkerMethod);
  return { moduleId: "supersede-marker", lines, at };
}

export function supersedeMarkerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "supersede-marker", purpose: "Marks claims superseded by newer evidence while keeping the history.", ready: true };
}
