import { qualityScorerDiagnostics } from './quality-scorer';
import { freshnessTrackerDiagnostics } from './freshness-tracker';
import { independenceGraphDiagnostics } from './independence-graph';
import { gapRecorderDiagnostics } from './gap-recorder';
import { provenanceChainDiagnostics } from './provenance-chain';
import { licenseNoterDiagnostics } from './license-noter';
import { conflictHistoryDiagnostics } from './conflict-history';
import { ledgerCompactDiagnostics } from './ledger-compact';
import { exportWriterDiagnostics } from './export-writer';
import { ledgerStatsDiagnostics } from './ledger-stats';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_LEDGER_MODULES: readonly string[] = [
  "quality-scorer",
  "freshness-tracker",
  "independence-graph",
  "gap-recorder",
  "provenance-chain",
  "license-noter",
  "conflict-history",
  "ledger-compact",
  "export-writer",
  "ledger-stats",
];

/** Diagnostics for every module. */
export function scoutLedgerDiagnostics() {
  return [
    qualityScorerDiagnostics(),
    freshnessTrackerDiagnostics(),
    independenceGraphDiagnostics(),
    gapRecorderDiagnostics(),
    provenanceChainDiagnostics(),
    licenseNoterDiagnostics(),
    conflictHistoryDiagnostics(),
    ledgerCompactDiagnostics(),
    exportWriterDiagnostics(),
    ledgerStatsDiagnostics(),
  ];
}
