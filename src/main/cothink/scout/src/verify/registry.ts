import { agreementScorerDiagnostics } from './agreement-scorer';
import { contradictionFlagDiagnostics } from './contradiction-flag';
import { primaryCheckDiagnostics } from './primary-check';
import { datingAuditDiagnostics } from './dating-audit';
import { independenceCheckDiagnostics } from './independence-check';
import { confidenceBandDiagnostics } from './confidence-band';
import { figureCheckDiagnostics } from './figure-check';
import { claimCensusDiagnostics } from './claim-census';
import { corroborationLedgerDiagnostics } from './corroboration-ledger';
import { reviewEscalatorDiagnostics } from './review-escalator';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_VERIFY_MODULES: readonly string[] = [
  "agreement-scorer",
  "contradiction-flag",
  "primary-check",
  "dating-audit",
  "independence-check",
  "confidence-band",
  "figure-check",
  "claim-census",
  "corroboration-ledger",
  "review-escalator",
];

/** Diagnostics for every module. */
export function scoutVerifyDiagnostics() {
  return [
    agreementScorerDiagnostics(),
    contradictionFlagDiagnostics(),
    primaryCheckDiagnostics(),
    datingAuditDiagnostics(),
    independenceCheckDiagnostics(),
    confidenceBandDiagnostics(),
    figureCheckDiagnostics(),
    claimCensusDiagnostics(),
    corroborationLedgerDiagnostics(),
    reviewEscalatorDiagnostics(),
  ];
}
