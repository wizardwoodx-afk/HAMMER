/**
 * The two bookmark policies with a lookup, plus the bookmark store factory,
 * re-exported so the family has one front door.
 */


import { standardBookmarkPolicy, researchBookmarkPolicy } from './bookmark-policies';
import type { LensBookmarkPolicy } from '../types';

/** Every bookmark policy the family carries: standard, research. */
export const LENS_BOOKMARK_POLICIES: readonly LensBookmarkPolicy[] = [
  standardBookmarkPolicy,
  researchBookmarkPolicy,
];

/** Policy count, derived so the array stays the single truth. */
export const LENS_BOOKMARK_COUNT: number = LENS_BOOKMARK_POLICIES.length;

/** One bookmark policy by id. Pure. */
export function bookmarkPolicyById(id: string): LensBookmarkPolicy | undefined {
  return LENS_BOOKMARK_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: sweep stance, stale window, tag rules. Pure. */
export function bookmarkPolicyLines(): readonly string[] {
  return LENS_BOOKMARK_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — ' + policy.name +
      '; stale sweep ' + (policy.sweepStale ? 'on' : 'off') +
      ', stale after ' + String(policy.staleAfterDays) + ' days' +
      ', tag rules: ' + (policy.tagRules.length > 0 ? policy.tagRules.join(', ') : 'none') +
      '. ' + policy.note
    );
  });
}

export { BookmarkStore } from './bookmark-store';
