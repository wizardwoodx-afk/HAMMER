/**
 * Postcondition verification for executed tool steps.
 *
 * A failed check never counts as a plain success: it produces a failing verdict
 * and a step update that marks `verification_failed` with concrete recovery
 * suggestions. Passing checks still persist their full verdict payload. The
 * rollup helper aggregates the per-step statuses for the verification phase.
 */

import type { ToolExecOutput, ToolPostcondition } from './tools/shared';

// ---------------------------------------------------------------------------
// Contracts
// ---------------------------------------------------------------------------

/** Full verdict returned for one executed step. */
export interface StepVerification {
  readonly passed: boolean;
  readonly postcondition: ToolPostcondition | null;
  readonly recovery: ReadonlyArray<string>;
  readonly postconditionJson: string | null;
  /** Set when the optional step-update sink rejected the verdict write. */
  readonly persistenceError?: string;
}

/** Aggregated counts for the verification phase. */
export interface VerifyRollup {
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly verificationFailed: number;
  readonly skipped: number;
  readonly pending: number;
  readonly overallPassed: boolean;
}

/** Minimal step shape the verifier needs. */
export interface VerifiedStepRow {
  readonly id: string;
  readonly runId: string;
  readonly toolName: string;
  readonly status: string;
  readonly title: string;
}

/** Snapshot summary offered as a rollback option. Pass newest first. */
export interface SnapshotRef {
  readonly id: string;
  readonly reason: string;
}

/** Persisted update handed to the caller of `verifyToolStep`. */
export interface StepUpdate {
  readonly stepId: string;
  readonly runId: string;
  readonly postconditionJson: string;
  /** Non-null only when the step must be flipped to a failing status. */
  readonly status: string | null;
}

/** Optional side effects; the verdict is returned whether or not they run. */
export interface VerifyDeps {
  readonly snapshots?: ReadonlyArray<SnapshotRef>;
  readonly onStepUpdate?: (update: StepUpdate) => void;
}

/** Normalize a rejected sink write into a bounded, caller-visible message. */
function persistenceFailureMessage(thrown: unknown): string {
  const text = thrown instanceof Error ? thrown.message : String(thrown);
  return text.slice(0, 300);
}

function recoverySuggestions(snapshots: ReadonlyArray<SnapshotRef> | undefined): string[] {
  const suggestions: string[] = [
    'Re-read the target with fs.read to inspect its current state before retrying.',
    'Retry the step with corrected arguments after inspecting the evidence.',
  ];
  if (snapshots === undefined) return suggestions;
  const latest = snapshots[0];
  if (latest) {
    suggestions.push(`Roll back via snapshot ${latest.id} (${latest.reason}) through restoreSnapshot.`);
  } else {
    suggestions.push('No snapshot is available for rollback — the mutation predated snapshotting.');
  }
  return suggestions;
}

/** Evaluate one step's postcondition and hand a persistence update to the caller. */
export async function verifyToolStep(
  step: VerifiedStepRow,
  result: ToolExecOutput,
  deps: VerifyDeps = {},
): Promise<StepVerification> {
  if (result.postcondition === null) {
    return { passed: true, postcondition: null, recovery: [], postconditionJson: null };
  }

  const postcondition = result.postcondition;
  if (postcondition.passed) {
    const payload = JSON.stringify({
      check: postcondition.check,
      passed: true,
      evidence: postcondition.evidence,
      recovery: [],
    });
    let persistenceError: string | undefined;
    try {
      deps.onStepUpdate?.({
        stepId: step.id,
        runId: step.runId,
        postconditionJson: payload,
        status: null,
      });
    } catch (thrown) {
      // The verdict still stands, but the caller must see that persistence failed.
      persistenceError = persistenceFailureMessage(thrown);
    }
    return { passed: true, postcondition, recovery: [], postconditionJson: payload, persistenceError };
  }

  const recovery = recoverySuggestions(deps.snapshots);
  const payload = JSON.stringify({
    check: postcondition.check,
    passed: false,
    evidence: postcondition.evidence,
    recovery,
  });
  let persistenceError: string | undefined;
  try {
    deps.onStepUpdate?.({
      stepId: step.id,
      runId: step.runId,
      postconditionJson: payload,
      status: 'verification_failed',
    });
  } catch (thrown) {
    // Surfacing the failure prevents a failed verification from being quietly
    // recorded as a success when the sink rejects the status update.
    persistenceError = persistenceFailureMessage(thrown);
  }
  return { passed: false, postcondition, recovery, postconditionJson: payload, persistenceError };
}

/** Aggregate step statuses into one verification rollup. */
export function verifyRollup(steps: ReadonlyArray<{ readonly status: string }>): VerifyRollup {
  let succeeded = 0;
  let failed = 0;
  let verificationFailed = 0;
  let skipped = 0;
  let pending = 0;
  for (const step of steps) {
    switch (step.status) {
      case 'succeeded':
        succeeded += 1;
        break;
      case 'failed':
        failed += 1;
        break;
      case 'verification_failed':
        verificationFailed += 1;
        break;
      case 'skipped':
      case 'rolled_back':
        skipped += 1;
        break;
      default:
        pending += 1;
        break;
    }
  }
  return {
    total: steps.length,
    succeeded,
    failed,
    verificationFailed,
    skipped,
    pending,
    overallPassed: failed === 0 && verificationFailed === 0 && pending === 0,
  };
}

/** Human summary line for the verification phase. */
export function rollupSummary(rollup: VerifyRollup): string {
  const parts = [
    `${rollup.total} steps: ${rollup.succeeded} succeeded`,
    `${rollup.verificationFailed} verification-failed`,
    `${rollup.failed} failed`,
    `${rollup.skipped} skipped`,
  ];
  if (rollup.pending > 0) parts.push(`${rollup.pending} pending`);
  return parts.join(', ');
}
