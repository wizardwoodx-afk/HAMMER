/**
 * The representative portability transforms, with contributions and pack
 * coverage checks.
 */

import {
  preferenceExportTransform,
  preferenceExportContribution,
  preferenceExportCoveredBy,
} from "./preference-export.js";
import { providerSwapTransform, providerSwapContribution, providerSwapCoveredBy } from "./provider-swap.js";

import type { PortabilityPack } from "../types.js";

export interface PortabilityTransform {
  readonly name: string;
  readonly description: string;
  readonly appliesTo: string;
  readonly steps: readonly string[];
  readonly inverseSteps: readonly string[];
  readonly note: string;
}

/** Every transform, in registry order. */
export const PORTABILITY_TRANSFORMS: readonly PortabilityTransform[] = [
  preferenceExportTransform,
  providerSwapTransform,
];

/** Contributions for a pack manifest. */
export const TRANSFORM_CONTRIBUTIONS: Readonly<Record<string, () => string>> = {
  "preference-export": preferenceExportContribution,
  "provider-swap": providerSwapContribution,
};

/** Coverage checks by key. */
export const TRANSFORM_COVERAGE: Readonly<Record<string, (pack: PortabilityPack) => boolean>> = {
  "preference-export": preferenceExportCoveredBy,
  "provider-swap": providerSwapCoveredBy,
};
