/** Display name. */
export const ledgerCompactName: string = "Ledger Compactor";
/** What this ledger module does. */
export const ledgerCompactPurpose: string = "Compacts closed briefs’ ledger rows into digests.";
/** How it works, in prose. */
export const ledgerCompactMethod: string = "Digests keep claim ids and verdicts; raw spans go to cold storage.";
/** How it typically mis-fires, in prose. */
export const ledgerCompactFailureMode: string = "Compaction breaks re-verification; compacts only closed briefs past their refresh window.";
/** Operator note. */
export const ledgerCompactNote: string = "A ledger that never compacts becomes unreadable; one that compacts carelessly becomes unverifiable.";
export const ledgerCompactSpec = {
  id: "ledger-compact",
  name: "Ledger Compactor",
  purpose: "Compacts closed briefs’ ledger rows into digests.",
} as const;

export interface LedgerCompactInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface LedgerCompactReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function ledgerCompactRun(input: LedgerCompactInput, at: number): LedgerCompactReport {
  const lines: string[] = [];
  lines.push(ledgerCompactName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + ledgerCompactMethod);
  return { moduleId: "ledger-compact", lines, at };
}

export function ledgerCompactDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "ledger-compact", purpose: "Compacts closed briefs’ ledger rows into digests.", ready: true };
}
