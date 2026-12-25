import { interruptionNarratorDiagnostics } from './interruption-narrator';
import { procrastinationNarratorDiagnostics } from './procrastination-narrator';
import { peakNarratorDiagnostics } from './peak-narrator';
import { switchCostNarratorDiagnostics } from './switch-cost-narrator';
import { seasonNarratorDiagnostics } from './season-narrator';
import { trustNarratorDiagnostics } from './trust-narrator';
import { collaborationNarratorDiagnostics } from './collaboration-narrator';
import { learningNarratorDiagnostics } from './learning-narrator';

/** Module catalog: the ids this family ships, in registration order. */
export const DISTILLERY_PATTERNS_MODULES: readonly string[] = [
  "interruption-narrator",
  "procrastination-narrator",
  "peak-narrator",
  "switch-cost-narrator",
  "season-narrator",
  "trust-narrator",
  "collaboration-narrator",
  "learning-narrator",
];

/** Diagnostics for every module. */
export function distilleryPatternsDiagnostics() {
  return [
    interruptionNarratorDiagnostics(),
    procrastinationNarratorDiagnostics(),
    peakNarratorDiagnostics(),
    switchCostNarratorDiagnostics(),
    seasonNarratorDiagnostics(),
    trustNarratorDiagnostics(),
    collaborationNarratorDiagnostics(),
    learningNarratorDiagnostics(),
  ];
}
