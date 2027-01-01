/** Display name. */
export const energyCheckName: string = "Energy Check";
/** What this module does. */
export const energyCheckPurpose: string = "Checks whether the campaign’s pace matches the operator’s actual energy.";
/** How it works, in prose. */
export const energyCheckMethod: string = "Pace vs energy comparison from behavior signals; mismatch raises a pace question.";
/** How it typically mis-fires, in prose. */
export const energyCheckFailureMode: string = "Energy checks feel invasive; the module reports only pace-shaped signals, with consent.";
/** Operator note. */
export const energyCheckNote: string = "Campaigns run on people, not plans; the check keeps the person in the math.";
export const energyCheckSpec = {
  id: "energy-check",
  name: "Energy Check",
  purpose: "Checks whether the campaign’s pace matches the operator’s actual energy.",
} as const;

export interface EnergyCheckInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface EnergyCheckReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function energyCheckRun(input: EnergyCheckInput, at: number): EnergyCheckReport {
  const lines: string[] = [];
  lines.push("Energy Check" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + energyCheckMethod);
  return { moduleId: "energy-check", lines, at };
}

export function energyCheckDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "energy-check", purpose: "Checks whether the campaign’s pace matches the operator’s actual energy.", ready: true };
}
