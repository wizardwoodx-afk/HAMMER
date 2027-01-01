/**
 * The two watch policies with a lookup, plus the diff engine and the watch
 * book factory, re-exported so the family has one front door.
 */


import { standardWatch } from './watch-policy-standard';
import { alertWatch } from './watch-policy-alert';
import type { LensWatchPolicy } from '../types';

/** Every watch policy the family carries: standard cadence, alert cadence. */
export const LENS_WATCH_POLICIES: readonly LensWatchPolicy[] = [
  standardWatch,
  alertWatch,
];

/** Policy count, derived so the array stays the single truth. */
export const LENS_WATCH_COUNT: number = LENS_WATCH_POLICIES.length;

/** One watch policy by id. Pure. */
export function watchPolicyById(id: string): LensWatchPolicy | undefined {
  return LENS_WATCH_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: cadence, quiet hours, change floor, summarize stance. Pure. */
export function watchPolicyLines(): readonly string[] {
  return LENS_WATCH_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — check every ' + String(policy.checkEveryMinutes) + ' min' +
      ', quiet hours ' + (policy.quietHours ? 'honored' : 'ignored') +
      ', minimum change ' + String(policy.minChangeChars) + ' chars' +
      ', summarize ' + (policy.summarize ? 'on' : 'off') +
      '. ' + policy.note
    );
  });
}

export { computeDiff } from './change-diff';
export { createWatchBook } from './watch-book';
