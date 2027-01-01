/**
 * -----------------------------------------------------
 *
 * The checkpoint policy row with a lookup, plus the builder, the store
 * factory, and the crash recovery walk, re-exported for one front door.
 *
 */


import { standardCheckpoints } from './checkpoint-policy';
import type { DriveCheckpointPolicy } from '../types';

/** Every checkpoint policy the drive family carries: the standard cadence. */
export const DRIVE_CHECKPOINT_POLICIES: readonly DriveCheckpointPolicy[] = [
  standardCheckpoints,
];

/** Policy count, derived so the array stays the single truth. */
export const DRIVE_CHECKPOINT_COUNT: number = DRIVE_CHECKPOINT_POLICIES.length;

/** One checkpoint policy by id. Pure. */
export function checkpointPolicyById(id: string): DriveCheckpointPolicy | undefined {
  return DRIVE_CHECKPOINT_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: cadence, risky-step stance, idempotency keys. Pure. */
export function checkpointPolicyLines(): readonly string[] {
  return DRIVE_CHECKPOINT_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — ' + policy.name +
      '; checkpoint every ' + String(policy.everySteps) + ' completed steps' +
      ', before risky steps ' + (policy.beforeRisky ? 'yes' : 'no') +
      ', idempotency keys ' + (policy.idempotencyKeys ? 'on resume cards' : 'off') +
      '. ' + policy.note
    );
  });
}

export { buildCheckpoint } from './checkpoint-build';
export { createCheckpointStore } from './checkpoint-store';
export { recoverFromCrash } from './crash-recovery';
