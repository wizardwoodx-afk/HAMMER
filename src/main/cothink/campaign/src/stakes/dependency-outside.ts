/** Display name. */
export const dependencyOutsideName: string = "Outside Dependency Watch";
/** What this module does. */
export const dependencyOutsidePurpose: string = "Watches dependencies the campaign does not control, with fallback plans.";
/** How it works, in prose. */
export const dependencyOutsideMethod: string = "Each outside dependency carries a fallback and a check date.";
/** How it typically mis-fires, in prose. */
export const dependencyOutsideFailureMode: string = "Outside dependencies feel untouchable; the watch treats them as risks with phone numbers.";
/** Operator note. */
export const dependencyOutsideNote: string = "The dependencies you cannot control pace your campaign; watch them or be paced.";
export const dependencyOutsideSpec = {
  id: "dependency-outside",
  name: "Outside Dependency Watch",
  purpose: "Watches dependencies the campaign does not control, with fallback plans.",
} as const;

export interface DependencyOutsideInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface DependencyOutsideReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function dependencyOutsideRun(input: DependencyOutsideInput, at: number): DependencyOutsideReport {
  const lines: string[] = [];
  lines.push("Outside Dependency Watch" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + dependencyOutsideMethod);
  return { moduleId: "dependency-outside", lines, at };
}

export function dependencyOutsideDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "dependency-outside", purpose: "Watches dependencies the campaign does not control, with fallback plans.", ready: true };
}
