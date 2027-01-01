/**
 * Profile: the balanced default when nothing special is needed.
 */

import type { ProviderProfile } from "../types.js";

export const workhorseProvider: ProviderProfile = {
  id: "workhorse",
  name: "Workhorse",
  vendor: "routing tier one",
  description: "The default for most turns: balanced, boring, reliable.",
  modalities: ["text", "tools"],
  contextK: 128,
  costTier: 2,
  latencyTier: 1,
  locallyServable: false,
  note: "The provider the router trusts when nothing special is asked for.",
};

/** Whether this provider covers every required capability. */
export function workhorseFits(required: readonly string[]): boolean {
  const have = new Set<string>(workhorseProvider.modalities);
  return required.every((entry) => have.has(entry));
}

/** One-line routing note for this provider. */
export function workhorseRouteNote(workClass: string): string {
  return `${workhorseProvider.name} for ${workClass}: ${workhorseProvider.note}`;
}
