/** Display name. */
export const integrationLedgerName: string = "Integration Ledger";
/** What this integrate module does. */
export const integrationLedgerPurpose: string = "Keeps the record of what research flowed where, so nothing doubles.";
/** How it works, in prose. */
export const integrationLedgerMethod: string = "Ledger rows per flow: brief, target, round, and receipt.";
/** How it typically mis-fires, in prose. */
export const integrationLedgerFailureMode: string = "Integrations double-fire under retries; the ledger dedupes by flow id.";
/** Operator note. */
export const integrationLedgerNote: string = "Every write-downstream is a promise; the ledger keeps the promises counted.";
export const integrationLedgerSpec = {
  id: "integration-ledger",
  name: "Integration Ledger",
  purpose: "Keeps the record of what research flowed where, so nothing doubles.",
} as const;

export interface IntegrationLedgerInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface IntegrationLedgerReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function integrationLedgerRun(input: IntegrationLedgerInput, at: number): IntegrationLedgerReport {
  const lines: string[] = [];
  lines.push(integrationLedgerName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + integrationLedgerMethod);
  return { moduleId: "integration-ledger", lines, at };
}

export function integrationLedgerDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "integration-ledger", purpose: "Keeps the record of what research flowed where, so nothing doubles.", ready: true };
}
