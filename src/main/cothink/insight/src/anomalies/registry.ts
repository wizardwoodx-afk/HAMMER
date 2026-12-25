import { scoreScribeDiagnostics } from './score-scribe';
import { latencyScribeDiagnostics } from './latency-scribe';
import { anomalySurgeScribeDiagnostics } from './anomaly-surge-scribe';
import { budgetScribeDiagnostics } from './budget-scribe';
import { driftScribeDiagnostics } from './drift-scribe';
import { outageScribeDiagnostics } from './outage-scribe';
import { quietScribeDiagnostics } from './quiet-scribe';
import { correlationScribeDiagnostics } from './correlation-scribe';

/** Module catalog: the ids this family ships, in registration order. */
export const DISTILLERY_ANOMALIES_MODULES: readonly string[] = [
  "score-scribe",
  "latency-scribe",
  "anomaly-surge-scribe",
  "budget-scribe",
  "drift-scribe",
  "outage-scribe",
  "quiet-scribe",
  "correlation-scribe",
];

/** Diagnostics for every module. */
export function distilleryAnomaliesDiagnostics() {
  return [
    scoreScribeDiagnostics(),
    latencyScribeDiagnostics(),
    anomalySurgeScribeDiagnostics(),
    budgetScribeDiagnostics(),
    driftScribeDiagnostics(),
    outageScribeDiagnostics(),
    quietScribeDiagnostics(),
    correlationScribeDiagnostics(),
  ];
}
