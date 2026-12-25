/** Display name. */
export const freshnessSifterName: string = "Freshness Sifter";
/** What this gather module does. */
export const freshnessSifterPurpose: string = "Sifts results by publication and update recency against the brief’s half-life.";
/** How it works, in prose. */
export const freshnessSifterMethod: string = "Half-life comes from the recency plan; older-than-half-life sources drop a band.";
/** How it typically mis-fires, in prose. */
export const freshnessSifterFailureMode: string = "Evergreen sources get unfairly aged; the sifter keeps an evergreen class exempt.";
/** Operator note. */
export const freshnessSifterNote: string = "For moving topics, yesterday’s answer is this week’s rumor; sift by time.";
export const freshnessSifterSpec = {
  id: "freshness-sifter",
  name: "Freshness Sifter",
  purpose: "Sifts results by publication and update recency against the brief’s half-life.",
} as const;

export interface FreshnessSifterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface FreshnessSifterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function freshnessSifterRun(input: FreshnessSifterInput, at: number): FreshnessSifterReport {
  const lines: string[] = [];
  lines.push(freshnessSifterName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + freshnessSifterMethod);
  return { moduleId: "freshness-sifter", lines, at };
}

export function freshnessSifterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "freshness-sifter", purpose: "Sifts results by publication and update recency against the brief’s half-life.", ready: true };
}
