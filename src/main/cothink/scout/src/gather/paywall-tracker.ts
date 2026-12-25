/** Display name. */
export const paywallTrackerName: string = "Paywall Tracker";
/** What this gather module does. */
export const paywallTrackerPurpose: string = "Tracks which sources are inaccessible and records what was missed.";
/** How it works, in prose. */
export const paywallTrackerMethod: string = "Inaccessible sources land in the ledger as gaps with expected content class.";
/** How it typically mis-fires, in prose. */
export const paywallTrackerFailureMode: string = "Paywalls are not failures; unrecorded gaps are failures, so the tracker writes them down.";
/** Operator note. */
export const paywallTrackerNote: string = "Know what you could not read; it is part of what you know.";
export const paywallTrackerSpec = {
  id: "paywall-tracker",
  name: "Paywall Tracker",
  purpose: "Tracks which sources are inaccessible and records what was missed.",
} as const;

export interface PaywallTrackerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface PaywallTrackerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function paywallTrackerRun(input: PaywallTrackerInput, at: number): PaywallTrackerReport {
  const lines: string[] = [];
  lines.push(paywallTrackerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + paywallTrackerMethod);
  return { moduleId: "paywall-tracker", lines, at };
}

export function paywallTrackerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "paywall-tracker", purpose: "Tracks which sources are inaccessible and records what was missed.", ready: true };
}
