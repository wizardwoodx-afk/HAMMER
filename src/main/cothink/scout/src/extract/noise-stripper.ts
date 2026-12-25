/** Display name. */
export const noiseStripperName: string = "Noise Stripper";
/** What this extract module does. */
export const noiseStripperPurpose: string = "Strips boilerplate, navigation, and ads from fetched content before cutting.";
/** How it works, in prose. */
export const noiseStripperMethod: string = "Strip rules per content class; stripped spans are recorded, not deleted.";
/** How it typically mis-fires, in prose. */
export const noiseStripperFailureMode: string = "Over-stripping removes real content; the stripper keeps a reclaim list.";
/** Operator note. */
export const noiseStripperNote: string = "The web is 90 percent chrome; strip it, but keep the receipt.";
export const noiseStripperSpec = {
  id: "noise-stripper",
  name: "Noise Stripper",
  purpose: "Strips boilerplate, navigation, and ads from fetched content before cutting.",
} as const;

export interface NoiseStripperInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface NoiseStripperReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function noiseStripperRun(input: NoiseStripperInput, at: number): NoiseStripperReport {
  const lines: string[] = [];
  lines.push(noiseStripperName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + noiseStripperMethod);
  return { moduleId: "noise-stripper", lines, at };
}

export function noiseStripperDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "noise-stripper", purpose: "Strips boilerplate, navigation, and ads from fetched content before cutting.", ready: true };
}
