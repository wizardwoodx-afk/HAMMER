/**
 * Transform: re-point routing rules at a different provider set by
 * capability, without changing logic.
 */

import type { PortabilityPack } from "../types.js";

export interface ProviderSwapTransform {
  readonly name: string;
  readonly description: string;
  readonly appliesTo: string;
  readonly steps: readonly string[];
  readonly inverseSteps: readonly string[];
  readonly note: string;
}

export const providerSwapTransform: ProviderSwapTransform = {
  name: "Provider Swap",
  description: "Re-point every route rule at a new provider set without touching logic.",
  appliesTo: "router rules",
  steps: ["map old providers to new by capability", "rewrite chains", "keep tier choices"],
  inverseSteps: ["swap back by inverting the map"],
  note: "The map is by capability, not by name; a smaller provider set compresses chains.",
};

/** What this transform contributes to a pack manifest. */
export function providerSwapContribution(): string {
  return `${providerSwapTransform.appliesTo}: ${providerSwapTransform.steps.length} steps, ${providerSwapTransform.inverseSteps.length} inverse steps`;
}

/** Verify a pack covers this transform. */
export function providerSwapCoveredBy(pack: PortabilityPack): boolean {
  return (
    pack.includes.includes(providerSwapTransform.appliesTo) && !pack.excludes.includes(providerSwapTransform.appliesTo)
  );
}
