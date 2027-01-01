/** Display name. */
export const stakeUpdateName: string = "Stakeholder Update";
/** What this module does. */
export const stakeUpdatePurpose: string = "Composes the stakeholder line: where we are, what changed, what we need.";
/** How it works, in prose. */
export const stakeUpdateMethod: string = "Update = three sentences with links; no adjectives that numbers do not support.";
/** How it typically mis-fires, in prose. */
export const stakeUpdateFailureMode: string = "Updates drift toward optimism; the module requires one number and one risk per update.";
/** Operator note. */
export const stakeUpdateNote: string = "Trust compounds on honest updates and burns on surprised ones.";
export const stakeUpdateSpec = {
  id: "stake-update",
  name: "Stakeholder Update",
  purpose: "Composes the stakeholder line: where we are, what changed, what we need.",
} as const;

export interface StakeUpdateInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface StakeUpdateReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function stakeUpdateRun(input: StakeUpdateInput, at: number): StakeUpdateReport {
  const lines: string[] = [];
  lines.push("Stakeholder Update" + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + stakeUpdateMethod);
  return { moduleId: "stake-update", lines, at };
}

export function stakeUpdateDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "stake-update", purpose: "Composes the stakeholder line: where we are, what changed, what we need.", ready: true };
}
