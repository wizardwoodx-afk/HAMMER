/**
 * The representative experiment templates, with verdict rules and starters.
 */

import { digestLengthTemplate, digestLengthVerdict, digestLengthStarter } from "./digest-length.js";
import { promptVerbosityTemplate, promptVerbosityVerdict, promptVerbosityStarter } from "./prompt-verbosity.js";

export interface AssayTemplate {
  readonly hypothesis: string;
  readonly changeSpec: string;
  readonly metricKey: string;
  readonly baseline: number;
  readonly windowDays: number;
  readonly keepIf: string;
  readonly rollbackIf: string;
  readonly domain: string;
}

/** Every template, in registry order. */
export const ASSAY_TEMPLATES: readonly AssayTemplate[] = [digestLengthTemplate, promptVerbosityTemplate];

/** Templates by domain. */
export function templatesByDomain(domain: string): readonly string[] {
  return ASSAY_TEMPLATES.filter((entry) => entry.domain === domain).map((entry) => entry.hypothesis);
}

/** Verdict functions by key. */
export const TEMPLATE_VERDICTS: Readonly<Record<string, (mean: number) => "keep" | "rollback" | "extend">> = {
  "digest-length": digestLengthVerdict,
  "prompt-verbosity": promptVerbosityVerdict,
};

/** Starter builders by key. */
export const TEMPLATE_STARTERS: Readonly<
  Record<string, (at: number) => Pick<AssayTemplate, "hypothesis" | "changeSpec" | "metricKey" | "baseline" | "windowDays"> & { startedAt: number }>
> = {
  "digest-length": digestLengthStarter,
  "prompt-verbosity": promptVerbosityStarter,
};
