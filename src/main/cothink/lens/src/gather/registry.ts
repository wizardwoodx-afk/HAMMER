/**
 * The three gather policies with lookups, plus the cache and fetch ledger
 * factories and the failure taxonomy, re-exported for one front door.
 */


import { politePacing } from './polite-pacing';
import { researchDepth } from './research-depth';
import { quickLookup } from './quick-lookup';
import type { LensGatherPolicy } from '../types';

/** Every gather policy the family carries, from most polite to deepest. */
export const LENS_GATHER_POLICIES: readonly LensGatherPolicy[] = [
  politePacing,
  researchDepth,
  quickLookup,
];

/** Policy count, derived so the array stays the single truth. */
export const LENS_GATHER_COUNT: number = LENS_GATHER_POLICIES.length;

/** One gather policy by id. Pure. */
export function gatherPolicyById(id: string): LensGatherPolicy | undefined {
  return LENS_GATHER_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: pace, gap, breadth, depth, cache, failure stance. Pure. */
export function gatherPolicyLines(): readonly string[] {
  return LENS_GATHER_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — ' + String(policy.pacePerMinute) + ' fetches/min' +
      ', same-host gap ' + String(policy.sameHostGapMs) + ' ms' +
      ', breadth ' + String(policy.breadth) +
      ', depth ' + String(policy.depth) +
      ', cache ttl ' + String(policy.cacheTtlMs) + ' ms' +
      ', freshness ' + policy.freshness +
      ', on failure: ' + policy.onFailure +
      '. ' + policy.note
    );
  });
}

export { createCacheLedger } from './cache-ledger';
export { createFetchLedger } from './fetch-ledger';
export { classifyFailure } from './failure-taxonomy';
