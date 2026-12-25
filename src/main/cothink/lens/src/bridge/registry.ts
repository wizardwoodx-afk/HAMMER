/**
 * The two bridge policies with a lookup, plus the port seam, the fetch
 * pipeline, the scout adapter, and the ledger factory, re-exported so other
 * systems have one front door into lens.
 */


import { standardBridgePolicy } from './bridge-policy-standard';
import { researchBridgePolicy } from './bridge-policy-research';
import type { LensBridgePolicy } from '../types';

/** Every bridge policy the family carries: standard serving, research serving. */
export const LENS_BRIDGE_POLICIES: readonly LensBridgePolicy[] = [
  standardBridgePolicy,
  researchBridgePolicy,
];

/** Policy count, derived so the array stays the single truth. */
export const LENS_BRIDGE_COUNT: number = LENS_BRIDGE_POLICIES.length;

/** One bridge policy by id. Pure. */
export function policyById(id: string): LensBridgePolicy | undefined {
  return LENS_BRIDGE_POLICIES.find((policy) => policy.id === id);
}

/** One line per policy: cache stance, byte ceiling, screening stance. Pure. */
export function bridgePolicyLines(): readonly string[] {
  return LENS_BRIDGE_POLICIES.map((policy) => {
    return (
      policy.id +
      ' — ' + policy.name +
      '; serve from cache ' + (policy.serveFromCache ? 'allowed' : 'refused') +
      ', max text ' + String(policy.maxTextBytes) + ' bytes' +
      ', screen first ' + (policy.screenFirst ? 'on' : 'off') +
      '. ' + policy.note
    );
  });
}

export { bindLensPort, NullLensPort } from './lens-port';
export { runFetch, createMemoryBridgeCache } from './fetch-pipeline';
export type { BridgeCache } from './fetch-pipeline';
export { scoutFetchFromLens } from './scout-adapter';
export { createBridgeLedger, bridgeReport } from './bridge-ledger';

// The standard bridge policy is the engine default; it joins the front door.
export { standardBridgePolicy } from './bridge-policy-standard';
