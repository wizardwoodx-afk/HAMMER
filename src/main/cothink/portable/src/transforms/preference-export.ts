/**
 * Transform: move preferences and bounds first so a fresh workspace refuses
 * the same things.
 */

import type { PortabilityPack } from "../types.js";

export interface PreferenceExportTransform {
  readonly name: string;
  readonly description: string;
  readonly appliesTo: string;
  readonly steps: readonly string[];
  readonly inverseSteps: readonly string[];
  readonly note: string;
}

export const preferenceExportTransform: PreferenceExportTransform = {
  name: "Preference Export",
  description: "Move user preferences and bounds first, before anything else.",
  appliesTo: "selfevolve bounds, preferences surface",
  steps: ["collect bounds", "collect frozen dimensions", "checksum"],
  inverseSteps: ["re-apply bounds before any enactment"],
  note: "Bounds move first so a fresh instance refuses the same things.",
};

/** What this transform contributes to a pack manifest. */
export function preferenceExportContribution(): string {
  return `${preferenceExportTransform.appliesTo}: ${preferenceExportTransform.steps.length} steps, ${preferenceExportTransform.inverseSteps.length} inverse steps`;
}

/** Verify a pack covers this transform. */
export function preferenceExportCoveredBy(pack: PortabilityPack): boolean {
  return (
    pack.includes.includes(preferenceExportTransform.appliesTo) &&
    !pack.excludes.includes(preferenceExportTransform.appliesTo)
  );
}
