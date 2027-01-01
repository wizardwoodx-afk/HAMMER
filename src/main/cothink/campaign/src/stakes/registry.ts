import { riskRegisterDiagnostics } from './risk-register';
import { unknownLedgerDiagnostics } from './unknown-ledger';
import { dependencyOutsideDiagnostics } from './dependency-outside';
import { energyRiskDiagnostics } from './energy-risk';
import { reversibilityMapDiagnostics } from './reversibility-map';
import { premortemPassDiagnostics } from './premortem-pass';
import { triggerDrillDiagnostics } from './trigger-drill';
import { riskReviewBeatDiagnostics } from './risk-review-beat';

/** Module catalog: the ids this family ships, in registration order. */
export const STAKES_MODULES: readonly string[] = [
  "risk-register",
  "unknown-ledger",
  "dependency-outside",
  "energy-risk",
  "reversibility-map",
  "premortem-pass",
  "trigger-drill",
  "risk-review-beat",
];

/** Diagnostics for every module. */
export function stakesDiagnostics() {
  return [
    riskRegisterDiagnostics(),
    unknownLedgerDiagnostics(),
    dependencyOutsideDiagnostics(),
    energyRiskDiagnostics(),
    reversibilityMapDiagnostics(),
    premortemPassDiagnostics(),
    triggerDrillDiagnostics(),
    riskReviewBeatDiagnostics(),
  ];
}
