/**
 * A small representative set of tunable dimensions and reversible change
 * templates. Validators refuse values outside a safe range and steps that are
 * too large for a bounded loop; every template leaves the prior value intact.
 */

import type { EvolutionDimension } from "./types.js";

export const salienceWeightsDimension: EvolutionDimension = {
  id: "salience-weights",
  name: "Salience Weights",
  description: "How loudly each signal class speaks in ranking.",
  safeRange: { lo: 0.5, hi: 2.5 },
  current: 1,
  rateLimitPerWeek: 1,
  affects: ["attention budget", "capture triage"],
  assayMetric: "attention events caught before drift",
  rollbackNote: "Ranking returns to the prior weights; every derived list recomputes.",
};

export const nudgeTimingDimension: EvolutionDimension = {
  id: "nudge-timing",
  name: "Nudge Timing",
  description: "When during the day suggestions appear.",
  safeRange: { lo: 6, hi: 22 },
  current: 9,
  rateLimitPerWeek: 1,
  affects: ["proactive engine", "digest cadence"],
  assayMetric: "suggestions acted on per week",
  rollbackNote: "Restores the previous timing; the schedule reverts, not the history.",
};

export const digestLengthDimension: EvolutionDimension = {
  id: "digest-length",
  name: "Digest Length",
  description: "How long each briefing runs, in lines.",
  safeRange: { lo: 4, hi: 24 },
  current: 12,
  rateLimitPerWeek: 2,
  affects: ["briefing writer", "return summaries"],
  assayMetric: "digest read-to-end rate",
  rollbackNote: "The next digest returns to the shorter frame immediately.",
};

export const EVOLUTION_DIMENSIONS: readonly EvolutionDimension[] = [
  salienceWeightsDimension,
  nudgeTimingDimension,
  digestLengthDimension,
];

export const DIMENSION_REGISTRY: Readonly<Record<string, EvolutionDimension>> = {
  "salience-weights": salienceWeightsDimension,
  "nudge-timing": nudgeTimingDimension,
  "digest-length": digestLengthDimension,
};

export function dimensionByKey(key: string): EvolutionDimension | null {
  return DIMENSION_REGISTRY[key] ?? null;
}

type Validator = (
  to: number,
  hypothesis: string,
  at: number,
) => { ok: boolean; refusals: readonly string[] };

function validatorFor(dimension: EvolutionDimension, maxStepFraction: number): Validator {
  return (to: number, _hypothesis: string, _at: number) => {
    const refusals: string[] = [];
    if (to < dimension.safeRange.lo || to > dimension.safeRange.hi) {
      refusals.push(
        `${to} outside the safe range ${dimension.safeRange.lo}-${dimension.safeRange.hi}`,
      );
    }
    const span = dimension.safeRange.hi - dimension.safeRange.lo;
    if (Math.abs(to - dimension.current) > span * maxStepFraction) {
      refusals.push("step too large: bounded evolution moves in small steps, never leaps");
    }
    return { ok: refusals.length === 0, refusals };
  };
}

function effectFor(dimension: EvolutionDimension): (to: number) => string {
  return (to: number) => {
    const direction = to > dimension.current ? "raising" : "lowering";
    return `${direction} ${dimension.id} from ${dimension.current} to ${to} should move ${dimension.assayMetric}`;
  };
}

export const DIMENSION_VALIDATORS: Readonly<Record<string, Validator>> = {
  "salience-weights": validatorFor(salienceWeightsDimension, 0.3),
  "nudge-timing": validatorFor(nudgeTimingDimension, 0.3),
  "digest-length": validatorFor(digestLengthDimension, 0.3),
};

export const DIMENSION_EFFECTS: Readonly<Record<string, (to: number) => string>> = {
  "salience-weights": effectFor(salienceWeightsDimension),
  "nudge-timing": effectFor(nudgeTimingDimension),
  "digest-length": effectFor(digestLengthDimension),
};

export interface MutationTemplate {
  readonly name: string;
  readonly description: string;
  readonly appliesTo: readonly string[];
  readonly changeForm: string;
  readonly guardrails: readonly string[];
  readonly example: string;
  readonly reversible: boolean;
}

export const weightNudgeMutation: MutationTemplate = {
  name: "Weight Nudge",
  description: "Move one salience weight by a small step.",
  appliesTo: ["salience-weights"],
  changeForm: "one weight moves at most 20 percent of its range",
  guardrails: ["other weights stay fixed this change", "the move is inside the safe range"],
  example: "Nudging calendar signals from 1.0 to 1.2 in ranking.",
  reversible: true,
};

export const thresholdStepMutation: MutationTemplate = {
  name: "Threshold Step",
  description: "Move one intervention threshold by one step.",
  appliesTo: ["intervention-threshold"],
  changeForm: "one threshold moves one notch up or down",
  guardrails: ["the ladder order is untouched", "one quiet week of evidence precedes the move"],
  example: "Raising the guardian trigger from 0.15 to 0.20 drift.",
  reversible: true,
};

export const MUTATION_TEMPLATES: readonly MutationTemplate[] = [
  weightNudgeMutation,
  thresholdStepMutation,
];

export function templatesFor(dimensionId: string): readonly string[] {
  return MUTATION_TEMPLATES.filter((t) =>
    t.appliesTo.some((a) => a === "any" || dimensionId.includes(a)),
  ).map((t) => t.name);
}

type Drafter = (
  dimension: EvolutionDimension,
) => { dimensionId: string; changeForm: string; reversible: boolean } | null;

function drafterFor(template: MutationTemplate): Drafter {
  return (dimension: EvolutionDimension) => {
    const applies = template.appliesTo.some(
      (a) =>
        dimension.affects.join(" ").includes(a) || dimension.id.includes(a) || a === "any",
    );
    if (!applies) return null;
    return {
      dimensionId: dimension.id,
      changeForm: template.changeForm,
      reversible: true,
    };
  };
}

export const MUTATION_DRAFTERS: Readonly<Record<string, Drafter>> = {
  "weight-nudge": drafterFor(weightNudgeMutation),
  "threshold-step": drafterFor(thresholdStepMutation),
};
