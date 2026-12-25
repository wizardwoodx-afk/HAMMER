/**
 * Template: a shorter digest is read to the end more often.
 */

import type { Experiment } from "../types.js";

export interface DigestLengthSpec {
  readonly hypothesis: string;
  readonly changeSpec: string;
  readonly metricKey: string;
  readonly baseline: number;
  readonly windowDays: number;
  readonly keepIf: string;
  readonly rollbackIf: string;
  readonly domain: string;
}

export const digestLengthTemplate: DigestLengthSpec = {
  hypothesis: "A 10-line digest gets read to the end more often than a 20-line one.",
  changeSpec: "digest budget moves from 20 to 10 lines",
  metricKey: "read-to-end rate",
  baseline: 0.55,
  windowDays: 14,
  keepIf: "read-to-end rate at or above baseline + 0.1",
  rollbackIf: "read-to-end flat while complaints stay flat too",
  domain: "briefings",
};

/** Baseline comparison for a measured mean. */
export function digestLengthVerdict(mean: number): "keep" | "rollback" | "extend" {
  if (mean >= 0.6) return "keep";
  if (mean < 0.55) return "rollback";
  return "extend";
}

/** Build a starter experiment record from this template. */
export function digestLengthStarter(
  at: number,
): Pick<Experiment, "hypothesis" | "changeSpec" | "metricKey" | "baseline" | "windowDays" | "startedAt"> {
  return {
    hypothesis: digestLengthTemplate.hypothesis,
    changeSpec: digestLengthTemplate.changeSpec,
    metricKey: digestLengthTemplate.metricKey,
    baseline: digestLengthTemplate.baseline,
    windowDays: digestLengthTemplate.windowDays,
    startedAt: at,
  };
}
