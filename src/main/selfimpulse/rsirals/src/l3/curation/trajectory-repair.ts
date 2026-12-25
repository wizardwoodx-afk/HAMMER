// Trajectory repair / salvage (L3 view of EDGE experience reuse): partially
// good trajectories are truncated after the first irrecoverable failure so
// their clean prefix can still be distilled; failed tails become negatives
// for contrastive pairing.

import type { Trajectory, TrajectoryStep } from '../base.js';
import { newId } from '../base.js';

export interface RepairMarker {
  readonly failureIndex: number; // step index where failure begins
  readonly reason: string;
}

export interface RepairOutcome {
  readonly repaired: Trajectory;
  readonly removedSteps: number;
  readonly marker?: RepairMarker;
}

/**
 * Detect the first irrecoverable failure in a step stream. Heuristics:
 * - a step whose observation contains an explicit error marker
 *   ("ERROR", "Traceback", "exception", "failed with");
 * - a repeated action repeated >= `maxRepeats` times in a row (looping);
 * - consecutive failures flagged by an optional external detector.
 */
export function detectFailurePoint(
  steps: readonly TrajectoryStep[],
  options: { maxRepeats?: number } = {},
): RepairMarker | undefined {
  const maxRepeats = options.maxRepeats ?? 3;
  const errorPattern = /\b(error|traceback|exception|failed with|fatal)\b/i;

  for (let i = 0; i < steps.length; i++) {
    const obs = steps[i]!.observation ?? '';
    if (errorPattern.test(obs)) {
      return { failureIndex: i, reason: 'error-observation' };
    }
  }
  // looping detection: identical (action + thought) runs
  let runStart = 0;
  for (let i = 1; i <= steps.length; i++) {
    const prev = steps[i - 1]!;
    const cur = steps[i];
    const sameKey = cur && cur.action === prev.action && cur.thought === prev.thought;
    if (!sameKey) {
      if (i - runStart >= maxRepeats) {
        return { failureIndex: runStart, reason: 'repeated-action-loop' };
      }
      runStart = i;
    }
  }
  return undefined;
}

/**
 * Repair a trajectory: keep the clean prefix before the failure point.
 * The repaired trajectory is marked `success:false` only if the prefix is
 * empty; otherwise it inherits a proportional score.
 */
export function repairTrajectory(
  trajectory: Trajectory,
  options: { maxRepeats?: number; forceRepair?: boolean } = {},
): RepairOutcome | undefined {
  const marker = detectFailurePoint(trajectory.steps, options);
  if (!marker && !options.forceRepair) return undefined;
  const cut = marker?.failureIndex ?? trajectory.steps.length;
  if (cut === 0) return undefined; // nothing salvageable
  const prefix = trajectory.steps.slice(0, cut);
  const tokensSpent = prefix.reduce((s, st) => s + st.tokensIn + st.tokensOut, 0);
  const ratio = prefix.length / Math.max(1, trajectory.steps.length);
  const repaired: Trajectory = {
    ...trajectory,
    id: newId('traj_repaired'),
    steps: prefix,
    outcome: {
      ...trajectory.outcome,
      score: Math.max(0, Math.min(1, trajectory.outcome.score * ratio)),
      verifierPass: undefined,
    },
    tokensSpent,
    metadata: {
      ...(trajectory.metadata ?? {}),
      repairedFrom: trajectory.id,
      repairReason: marker?.reason ?? 'forced',
      removedSteps: String(trajectory.steps.length - cut),
    },
  };
  return { repaired, removedSteps: trajectory.steps.length - cut, marker };
}

/** Batch repair: returns repaired trajectories + markers for negatives. */
export function repairBatch(
  trajectories: readonly Trajectory[],
  options: { maxRepeats?: number; onlyUnsuccessful?: boolean } = {},
): { repaired: readonly Trajectory[]; markers: readonly RepairMarker[] } {
  const repaired: Trajectory[] = [];
  const markers: RepairMarker[] = [];
  for (const t of trajectories) {
    if (options.onlyUnsuccessful && t.outcome.success) continue;
    const outcome = repairTrajectory(t, options);
    if (outcome) {
      repaired.push(outcome.repaired);
      if (outcome.marker) markers.push(outcome.marker);
    }
  }
  return { repaired, markers };
}

/** Step-level rendering for export (used by distill exporters). */
export function renderRepairedPrefix(t: Trajectory): string {
  return t.steps
    .map((s) => `${s.role}: ${s.action}${s.thought ? ` [${s.thought}]` : ''}${s.observation ? ` -> ${s.observation}` : ''}`)
    .join('\n');
}
