/** Display name. */
export const riskRegisterName: string = "Campaign Risk Register";
/** What this module does. */
export const riskRegisterPurpose: string = "Keeps the campaign’s risks with triggers, responses, and owners.";
/** How it works, in prose. */
export const riskRegisterMethod: string = "Register rows: risk, trigger condition, pre-agreed response, owner, review date.";
/** How it typically mis-fires, in prose. */
export const riskRegisterFailureMode: string = "Registers become lists of fears; trigger conditions keep every row actionable.";
/** Operator note. */
export const riskRegisterNote: string = "A risk without a trigger is a worry; a risk with a trigger is a plan.";
export const riskRegisterSpec = {
  id: "risk-register",
  name: "Campaign Risk Register",
  purpose: "Keeps the campaign’s risks with triggers, responses, and owners.",
} as const;

export interface RiskRegisterInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface RiskRegisterReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function riskRegisterRun(input: RiskRegisterInput, at: number): RiskRegisterReport {
  const lines: string[] = [];
  lines.push("Campaign Risk Register" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + riskRegisterMethod);
  return { moduleId: "risk-register", lines, at };
}

export function riskRegisterDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "risk-register", purpose: "Keeps the campaign’s risks with triggers, responses, and owners.", ready: true };
}
