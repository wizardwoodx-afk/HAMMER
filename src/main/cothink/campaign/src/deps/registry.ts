import { topoOrderDiagnostics } from './topo-order';
import { criticalPathDiagnostics } from './critical-path';
import { cycleNamerDiagnostics } from './cycle-namer';
import { waitAccountantDiagnostics } from './wait-accountant';
import { bottleneckFlagDiagnostics } from './bottleneck-flag';
import { orphanDetectorDiagnostics } from './orphan-detector';
import { handoffMinimizerDiagnostics } from './handoff-minimizer';
import { parallelWindowDiagnostics } from './parallel-window';
import { slackDistributorDiagnostics } from './slack-distributor';
import { replanDifferDiagnostics } from './replan-differ';

/** Module catalog: the ids this family ships, in registration order. */
export const DEPS_MODULES: readonly string[] = [
  "topo-order",
  "critical-path",
  "cycle-namer",
  "wait-accountant",
  "bottleneck-flag",
  "orphan-detector",
  "handoff-minimizer",
  "parallel-window",
  "slack-distributor",
  "replan-differ",
];

/** Diagnostics for every module. */
export function depsDiagnostics() {
  return [
    topoOrderDiagnostics(),
    criticalPathDiagnostics(),
    cycleNamerDiagnostics(),
    waitAccountantDiagnostics(),
    bottleneckFlagDiagnostics(),
    orphanDetectorDiagnostics(),
    handoffMinimizerDiagnostics(),
    parallelWindowDiagnostics(),
    slackDistributorDiagnostics(),
    replanDifferDiagnostics(),
  ];
}
