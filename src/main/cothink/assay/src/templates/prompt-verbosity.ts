/**
 * Template: shorter framing reaches the useful answer with fewer tokens.
 */

import type { Experiment } from "../types.js";

export interface PromptVerbositySpec {
  readonly hypothesis: string;
  readonly changeSpec: string;
  readonly metricKey: string;
  readonly baseline: number;
  readonly windowDays: number;
  readonly keepIf: string;
  readonly rollbackIf: string;
  readonly domain: string;
}

export const promptVerbosityTemplate: PromptVerbositySpec = {
  hypothesis: "Shorter framing gets to the useful answer faster.",
  changeSpec: "prompt framing moves from 0.6 to 0.4 verbosity",
  metricKey: "prompt tokens per useful answer",
  baseline: 220,
  windowDays: 14,
  keepIf: "tokens per answer at or below 0.9 times baseline",
  rollbackIf: "answer quality complaints rise",
  domain: "prompts",
};

/** Baseline comparison for a measured mean. */
export function promptVerbosityVerdict(mean: number): "keep" | "rollback" | "extend" {
  if (mean >= 222) return "keep";
  if (mean < 220) return "rollback";
  return "extend";
}

/** Build a starter experiment record from this template. */
export function promptVerbosityStarter(
  at: number,
): Pick<Experiment, "hypothesis" | "changeSpec" | "metricKey" | "baseline" | "windowDays" | "startedAt"> {
  return {
    hypothesis: promptVerbosityTemplate.hypothesis,
    changeSpec: promptVerbosityTemplate.changeSpec,
    metricKey: promptVerbosityTemplate.metricKey,
    baseline: promptVerbosityTemplate.baseline,
    windowDays: promptVerbosityTemplate.windowDays,
    startedAt: at,
  };
}
