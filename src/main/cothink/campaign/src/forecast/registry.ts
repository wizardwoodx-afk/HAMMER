import { velocityBaselineDiagnostics } from './velocity-baseline';
import { requiredRateDiagnostics } from './required-rate';
import { slipBandsDiagnostics } from './slip-bands';
import { deadlinePacerDiagnostics } from './deadline-pacer';
import { milestoneEtaDiagnostics } from './milestone-eta';
import { overcommitAlarmDiagnostics } from './overcommit-alarm';
import { recoveryPaceDiagnostics } from './recovery-pace';
import { forecastHonestyDiagnostics } from './forecast-honesty';
import { scopeTriangleDiagnostics } from './scope-triangle';
import { endgameReserveDiagnostics } from './endgame-reserve';

/** Module catalog: the ids this family ships, in registration order. */
export const FORECAST_MODULES: readonly string[] = [
  "velocity-baseline",
  "required-rate",
  "slip-bands",
  "deadline-pacer",
  "milestone-eta",
  "overcommit-alarm",
  "recovery-pace",
  "forecast-honesty",
  "scope-triangle",
  "endgame-reserve",
];

/** Diagnostics for every module. */
export function forecastDiagnostics() {
  return [
    velocityBaselineDiagnostics(),
    requiredRateDiagnostics(),
    slipBandsDiagnostics(),
    deadlinePacerDiagnostics(),
    milestoneEtaDiagnostics(),
    overcommitAlarmDiagnostics(),
    recoveryPaceDiagnostics(),
    forecastHonestyDiagnostics(),
    scopeTriangleDiagnostics(),
    endgameReserveDiagnostics(),
  ];
}
