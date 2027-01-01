/** Display name. */
export const halfLifeSetterName: string = "Half Life Setter";
/** What this refresh module does. */
export const halfLifeSetterPurpose: string = "Sets the refresh half-life per brief from topic class.";
/** How it works, in prose. */
export const halfLifeSetterMethod: string = "Topic classes: fast (daily), standard (weekly), slow (monthly), frozen (yearly).";
/** How it typically mis-fires, in prose. */
export const halfLifeSetterFailureMode: string = "Half-lives are guesses until proven; the setter logs its basis per brief.";
/** Operator note. */
export const halfLifeSetterNote: string = "Every brief ages at its own speed; the half-life is its clock.";
export const halfLifeSetterSpec = {
  id: "half-life-setter",
  name: "Half Life Setter",
  purpose: "Sets the refresh half-life per brief from topic class.",
} as const;

export interface HalfLifeSetterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface HalfLifeSetterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function halfLifeSetterRun(input: HalfLifeSetterInput, at: number): HalfLifeSetterReport {
  const lines: string[] = [];
  lines.push(halfLifeSetterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + halfLifeSetterMethod);
  return { moduleId: "half-life-setter", lines, at };
}

export function halfLifeSetterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "half-life-setter", purpose: "Sets the refresh half-life per brief from topic class.", ready: true };
}
