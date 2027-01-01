/** Display name. */
export const entityPlanName: string = "Entity Planner";
/** What this planner module does. */
export const entityPlanPurpose: string = "Plans per-entity queries when the brief names several subjects.";
/** How it works, in prose. */
export const entityPlanMethod: string = "One query cluster per named entity; clusters share the brief’s facets.";
/** How it typically mis-fires, in prose. */
export const entityPlanFailureMode: string = "Entity queries multiply fast; the planner caps clusters by budget.";
/** Operator note. */
export const entityPlanNote: string = "Each named thing deserves its own look; cap the looks to the budget.";
export const entityPlanSpec = {
  id: "entity-plan",
  name: "Entity Planner",
  purpose: "Plans per-entity queries when the brief names several subjects.",
} as const;

export interface EntityPlanInput {
  readonly items: readonly string[];
  readonly at: number;
}

export interface EntityPlanReport {
  readonly moduleId: string;
  readonly lines: readonly string[];
  readonly at: number;
}

/** Run this module over its inputs. */
export function entityPlanRun(input: EntityPlanInput, at: number): EntityPlanReport {
  const lines: string[] = [];
  lines.push(entityPlanName + ': ' + String(input.items.length) + ' item(s) considered.');
  for (const item of input.items) {
    lines.push('- ' + item);
  }
  lines.push('Method: ' + entityPlanMethod);
  return { moduleId: "entity-plan", lines, at };
}

export function entityPlanDiagnostics(): { module: string; purpose: string; ready: boolean } {
  return { module: "entity-plan", purpose: "Plans per-entity queries when the brief names several subjects.", ready: true };
}
