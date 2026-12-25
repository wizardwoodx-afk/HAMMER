/**
 * A small starter set of defaults for the self-improvement loop. Callers can
 * replace the localization rules when they construct an engine.
 */

import {
  BottleneckLayer,
  DAY_MS,
  type LocalizationRule,
} from "./types.js";

/** How often a failure must repeat before a change is drafted. */
export const DEFAULT_REPEAT_THRESHOLD = 3;

/** Number of cycles used to judge whether a verified change holds. */
export const DEFAULT_VERIFICATION_SAMPLE_SIZE = 10;

/** How long a rejected idea stays out of the proposal stream. */
export const REJECTION_COOLDOWN_MS = 30 * DAY_MS;

/** Localization used when no rule matches a cluster. */
export const FALLBACK_LOCALIZATION = {
  layer: BottleneckLayer.Model,
  reasoning:
    "no structural pattern found; the model-level prompt for this subsystem is the default suspect",
  confidence: 0.45,
} as const;

/** Ordered rules for mapping a repeated failure to a layer. */
export const DEFAULT_LOCALIZATION_RULES: readonly LocalizationRule[] = [
  {
    signaturePattern: /tool|exec|action|invoke/i,
    detailPattern: /tool (failed|error|missing)/i,
    layer: BottleneckLayer.Tool,
    reasoning:
      "failures name tools directly; the tool binding or its preconditions are the bottleneck",
    confidence: 0.75,
  },
  {
    signaturePattern: /rule|policy|gate|denied/i,
    detailPattern: /denied|policy/i,
    layer: BottleneckLayer.Rule,
    reasoning:
      "failures cluster around policy decisions; a rule is mis-calibrated for this user",
    confidence: 0.7,
  },
  {
    signaturePattern: /plan|step|order|missing/i,
    detailPattern: /plan|step order/i,
    layer: BottleneckLayer.Plan,
    reasoning:
      "plans consistently miss a step or order steps badly; the planning template is the bottleneck",
    confidence: 0.65,
  },
  {
    signaturePattern: /memory|recall|forgot/i,
    detailPattern: /forgot|did not remember/i,
    layer: BottleneckLayer.Memory,
    reasoning:
      "the engine repeatedly lacked context it should have recalled; memory extraction is the bottleneck",
    confidence: 0.6,
  },
  {
    detailPattern: /context|window|truncat/i,
    layer: BottleneckLayer.Context,
    reasoning:
      "context assembly is dropping relevant segments; the window builder is the bottleneck",
    confidence: 0.6,
  },
];
