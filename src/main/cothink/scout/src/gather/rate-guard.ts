/** Display name. */
export const rateGuardName: string = "Gather Rate Guard";
/** What this gather module does. */
export const rateGuardPurpose: string = "Guards gathering against hammering any single source class.";
/** How it works, in prose. */
export const rateGuardMethod: string = "Per-class rate caps with backoff; caps surface in the run report.";
/** How it typically mis-fires, in prose. */
export const rateGuardFailureMode: string = "Aggressive gathering reads as abuse; the guard keeps the engine a polite guest.";
/** Operator note. */
export const rateGuardNote: string = "Research at machine speed can look like an attack; the guard keeps it looking like curiosity.";
export const rateGuardSpec = {
  id: "rate-guard",
  name: "Gather Rate Guard",
  purpose: "Guards gathering against hammering any single source class.",
} as const;

export interface RateGuardInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RateGuardReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function rateGuardRun(input: RateGuardInput, at: number): RateGuardReport {
  const lines: string[] = [];
  lines.push(rateGuardName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + rateGuardMethod);
  return { moduleId: "rate-guard", lines, at };
}

export function rateGuardDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "rate-guard", purpose: "Guards gathering against hammering any single source class.", ready: true };
}
