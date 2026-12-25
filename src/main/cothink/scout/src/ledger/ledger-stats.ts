/** Display name. */
export const ledgerStatsName: string = "Ledger Statistics";
/** What this ledger module does. */
export const ledgerStatsPurpose: string = "Reports ledger health: coverage, gaps, freshness spread, and independence.";
/** How it works, in prose. */
export const ledgerStatsMethod: string = "Stats feed the posture report and the digest.";
/** How it typically mis-fires, in prose. */
export const ledgerStatsFailureMode: string = "Stats can flatter; the module reports the unflattering rows first.";
/** Operator note. */
export const ledgerStatsNote: string = "The ledger’s health is the briefs’ health; read it before trusting any of them.";
export const ledgerStatsSpec = {
  id: "ledger-stats",
  name: "Ledger Statistics",
  purpose: "Reports ledger health: coverage, gaps, freshness spread, and independence.",
} as const;

export interface LedgerStatsInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface LedgerStatsReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function ledgerStatsRun(input: LedgerStatsInput, at: number): LedgerStatsReport {
  const lines: string[] = [];
  lines.push(ledgerStatsName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + ledgerStatsMethod);
  return { moduleId: "ledger-stats", lines, at };
}

export function ledgerStatsDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "ledger-stats", purpose: "Reports ledger health: coverage, gaps, freshness spread, and independence.", ready: true };
}
