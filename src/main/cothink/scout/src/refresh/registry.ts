import { halfLifeSetterDiagnostics } from './half-life-setter';
import { refreshSchedulerDiagnostics } from './refresh-scheduler';
import { deltaScannerDiagnostics } from './delta-scanner';
import { claimReverifierDiagnostics } from './claim-reverifier';
import { supersedeMarkerDiagnostics } from './supersede-marker';
import { refreshReportDiagnostics } from './refresh-report';
import { stalenessAlarmDiagnostics } from './staleness-alarm';
import { refreshBudgetDiagnostics } from './refresh-budget';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_REFRESH_MODULES: readonly string[] = [
  "half-life-setter",
  "refresh-scheduler",
  "delta-scanner",
  "claim-reverifier",
  "supersede-marker",
  "refresh-report",
  "staleness-alarm",
  "refresh-budget",
];

/** Diagnostics for every module. */
export function scoutRefreshDiagnostics() {
  return [
    halfLifeSetterDiagnostics(),
    refreshSchedulerDiagnostics(),
    deltaScannerDiagnostics(),
    claimReverifierDiagnostics(),
    supersedeMarkerDiagnostics(),
    refreshReportDiagnostics(),
    stalenessAlarmDiagnostics(),
    refreshBudgetDiagnostics(),
  ];
}
