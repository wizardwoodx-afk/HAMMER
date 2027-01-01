import { stepCheckpointDiagnostics } from './step-checkpoint';
import { alignedSnapshotDiagnostics } from './aligned-snapshot';
import { rollbackWindowDiagnostics } from './rollback-window';
import { resumeCardDiagnostics } from './resume-card';
import { truthRowDiagnostics } from './truth-row';
import { interruptionLogDiagnostics } from './interruption-log';
import { journalCompactDiagnostics } from './journal-compact';
import { verifyOnReadDiagnostics } from './verify-on-read';
import { stepPointerDiagnostics } from './step-pointer';
import { coldResumeDiagnostics } from './cold-resume';

/** Module catalog: the ids this family ships, in registration order. */
export const JOURNAL_MODULES: readonly string[] = [
  "step-checkpoint",
  "aligned-snapshot",
  "rollback-window",
  "resume-card",
  "truth-row",
  "interruption-log",
  "journal-compact",
  "verify-on-read",
  "step-pointer",
  "cold-resume",
];

/** Diagnostics for every module. */
export function journalDiagnostics() {
  return [
    stepCheckpointDiagnostics(),
    alignedSnapshotDiagnostics(),
    rollbackWindowDiagnostics(),
    resumeCardDiagnostics(),
    truthRowDiagnostics(),
    interruptionLogDiagnostics(),
    journalCompactDiagnostics(),
    verifyOnReadDiagnostics(),
    stepPointerDiagnostics(),
    coldResumeDiagnostics(),
  ];
}
