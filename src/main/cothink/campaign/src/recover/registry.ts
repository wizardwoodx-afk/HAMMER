import { stallTriageDiagnostics } from './stall-triage';
import { resumePlanDiagnostics } from './resume-plan';
import { debtAuditDiagnostics } from './debt-audit';
import { momentumRebuildDiagnostics } from './momentum-rebuild';
import { scopeTriageDiagnostics } from './scope-triage';
import { deadlineRenegotiationDiagnostics } from './deadline-renegotiation';
import { focusGuardReturnDiagnostics } from './focus-guard-return';
import { postmortemLightDiagnostics } from './postmortem-light';

/** Module catalog: the ids this family ships, in registration order. */
export const RECOVER_MODULES: readonly string[] = [
  "stall-triage",
  "resume-plan",
  "debt-audit",
  "momentum-rebuild",
  "scope-triage",
  "deadline-renegotiation",
  "focus-guard-return",
  "postmortem-light",
];

/** Diagnostics for every module. */
export function recoverDiagnostics() {
  return [
    stallTriageDiagnostics(),
    resumePlanDiagnostics(),
    debtAuditDiagnostics(),
    momentumRebuildDiagnostics(),
    scopeTriageDiagnostics(),
    deadlineRenegotiationDiagnostics(),
    focusGuardReturnDiagnostics(),
    postmortemLightDiagnostics(),
  ];
}
