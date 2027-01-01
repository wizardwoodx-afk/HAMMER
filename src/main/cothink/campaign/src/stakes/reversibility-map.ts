/** Display name. */
export const reversibilityMapName: string = "Reversibility Map";
/** What this module does. */
export const reversibilityMapPurpose: string = "Maps which campaign decisions are reversible and which are one-way doors.";
/** How it works, in prose. */
export const reversibilityMapMethod: string = "Decisions classified reversible / costly-to-reverse / one-way; one-way doors slow down.";
/** How it typically mis-fires, in prose. */
export const reversibilityMapFailureMode: string = "Classification drifts; the map re-stamps at milestones.";
/** Operator note. */
export const reversibilityMapNote: string = "Speed is safe in reversible territory and fatal at one-way doors; the map says where you are.";
export const reversibilityMapSpec = {
  id: "reversibility-map",
  name: "Reversibility Map",
  purpose: "Maps which campaign decisions are reversible and which are one-way doors.",
} as const;

export interface ReversibilityMapInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface ReversibilityMapReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function reversibilityMapRun(input: ReversibilityMapInput, at: number): ReversibilityMapReport {
  const lines: string[] = [];
  lines.push("Reversibility Map" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + reversibilityMapMethod);
  return { moduleId: "reversibility-map", lines, at };
}

export function reversibilityMapDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "reversibility-map", purpose: "Maps which campaign decisions are reversible and which are one-way doors.", ready: true };
}
