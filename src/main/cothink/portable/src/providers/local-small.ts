/**
 * Profile: an on-device provider for drafts and anything private.
 */

import type { ProviderProfile } from "../types.js";

export const localSmallProvider: ProviderProfile = {
  id: "local-small",
  name: "Local Small",
  vendor: "on-device",
  description: "The always-home provider: no network, no latency, no secrets leaving.",
  modalities: ["text", "local", "fast"],
  contextK: 16,
  costTier: 1,
  latencyTier: 1,
  locallyServable: true,
  note: "Drafts, redactions, and anything private by default.",
};

/** Whether this provider covers every required capability. */
export function localSmallFits(required: readonly string[]): boolean {
  const have = new Set<string>(localSmallProvider.modalities);
  return required.every((entry) => have.has(entry));
}

/** One-line routing note for this provider. */
export function localSmallRouteNote(workClass: string): string {
  return `${localSmallProvider.name} for ${workClass}: ${localSmallProvider.note}`;
}
