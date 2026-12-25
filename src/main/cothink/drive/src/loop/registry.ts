/**
 * -----------------------------------------------------
 *
 * The loop policy row with a lookup, plus the tick pipeline, the three gates,
 * and the phase table, re-exported so the family has one front door.
 *
 */


import { neverStopPolicy } from './never-stop';
import type { DriveLoopPolicy } from '../types';

/** Every loop policy the drive family carries: the never-stop contract. */
export const DRIVE_LOOP_POLICIES: readonly DriveLoopPolicy[] = [
  neverStopPolicy,
];

/** Policy count, derived so the array stays the single truth. */
export const DRIVE_LOOP_COUNT: number = DRIVE_LOOP_POLICIES.length;

/** One loop policy by id. Pure. */
export function loopPolicyById(id: string): DriveLoopPolicy | undefined {
  return DRIVE_LOOP_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: actions per tick, announce stance, verify stance, ask threshold. Pure. */
export function loopPolicyLines(): readonly string[] {
  return DRIVE_LOOP_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — ' + policy.name +
      '; ' + String(policy.actionsPerTick) + ' actions per tick' +
      ', announce pauses ' + (policy.announcePauses ? 'always' : 'never') +
      ', verify before receipt ' + (policy.verifyBeforeReceipt ? 'yes' : 'no') +
      ', ask after ' + String(policy.stallAskAfter) + ' stall attempts' +
      '. ' + policy.note
    );
  });
}

export { tickSession, TICK_PHASES } from './tick-pipeline';
export type { TickResult } from './tick-pipeline';
export { verifyCriteria } from './verification-gate';
export { budgetGate } from './budget-gate';
export { safetyGate } from './safety-gate';

// The never-stop policy joins the front door; the policies table above
// already binds it, so the binding is re-exported as-is.
export { neverStopPolicy };
