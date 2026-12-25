import { weeklyReviewDiagnostics } from './weekly-review';
import { milestoneCloseDiagnostics } from './milestone-close';
import { riskRecomputeDiagnostics } from './risk-recompute';
import { scopePruneDiagnostics } from './scope-prune';
import { stakeUpdateDiagnostics } from './stake-update';
import { decisionLedgerDiagnostics } from './decision-ledger';
import { energyCheckDiagnostics } from './energy-check';
import { seasonCloseDiagnostics } from './season-close';

/** Module catalog: the ids this family ships, in registration order. */
export const ROLLUP_MODULES: readonly string[] = [
  "weekly-review",
  "milestone-close",
  "risk-recompute",
  "scope-prune",
  "stake-update",
  "decision-ledger",
  "energy-check",
  "season-close",
];

/** Diagnostics for every module. */
export function rollupDiagnostics() {
  return [
    weeklyReviewDiagnostics(),
    milestoneCloseDiagnostics(),
    riskRecomputeDiagnostics(),
    scopePruneDiagnostics(),
    stakeUpdateDiagnostics(),
    decisionLedgerDiagnostics(),
    energyCheckDiagnostics(),
    seasonCloseDiagnostics(),
  ];
}
