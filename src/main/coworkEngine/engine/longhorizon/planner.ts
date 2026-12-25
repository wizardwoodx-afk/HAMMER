// Deterministic goal decomposition for the long-horizon module.
//
// A free-form goal is turned into a dependency-safe DAG of task drafts using
// text heuristics only. Every dependsOnIndex points backwards, so the caller
// can resolve indices to generated ids in insertion order.

import type { LhTaskKind } from './types';

/** One drafted node before ids exist. */
export interface PlannerTaskSpec {
  readonly title: string;
  readonly description: string;
  readonly kind: LhTaskKind;
  readonly dependsOnIndex: readonly number[];
}

/** Cap on the goal text feeding the decomposition. */
const GOAL_CAP = 2_000;
/** Execution clauses per goal, guarding against pathological fan-out. */
const MAX_CLAUSES = 5;
/** Minimum clause length worth its own node. */
const MIN_CLAUSE_LENGTH = 8;

/** Split a goal into execution clauses deterministically. */
export function goalClauses(goal: string): readonly string[] {
  const parts = goal
    .split(/(?<=[.;!?])\s+|\s+(?:,\s*)?(?:and then|then|after that|next)\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length >= MIN_CLAUSE_LENGTH);
  const unique: string[] = [];
  for (const part of parts) {
    if (!unique.includes(part)) unique.push(part);
    if (unique.length >= MAX_CLAUSES) break;
  }
  return unique.length > 0 ? Object.freeze(unique) : Object.freeze([goal.trim()]);
}

/**
 * Draft the DAG for a goal. The result is ordered so all dependencies are
 * already present when a node is created.
 */
export function decomposeGoal(goalInput: string): readonly PlannerTaskSpec[] {
  const goal = goalInput.trim().slice(0, GOAL_CAP);
  const clauses = goalClauses(goal);
  const specs: PlannerTaskSpec[] = [];

  specs.push({
    title: `Gather inputs and context for ${goal}`.slice(0, 300),
    description: `Collect every input, reference and constraint needed to advance: ${goal}`.slice(0, 4_000),
    kind: 'run',
    dependsOnIndex: [],
  });

  const draftIndex = specs.length;
  specs.push({
    title: `Draft the approach for ${goal}`.slice(0, 300),
    description: 'Produce a bounded numbered approach before execution starts.',
    kind: 'reason',
    dependsOnIndex: [draftIndex - 1],
  });

  const executionIndices: number[] = [];
  for (const clause of clauses) {
    executionIndices.push(specs.length);
    specs.push({
      title: `Advance: ${clause}`.slice(0, 300),
      description: 'Carry out the agreed approach for this clause of the goal.',
      kind: 'run',
      dependsOnIndex: [draftIndex],
    });
  }

  const reviewIndex = specs.length;
  specs.push({
    title: `Human review of ${goal}`.slice(0, 300),
    description: 'Review the combined outcome of the execution wave and decide what to adjust.',
    kind: 'human',
    dependsOnIndex: [...executionIndices],
  });

  const applyIndex = specs.length;
  specs.push({
    title: `Apply approved adjustments for ${goal}`.slice(0, 300),
    description: 'Apply the adjustments approved during review.',
    kind: 'run',
    dependsOnIndex: [reviewIndex],
  });

  specs.push({
    title: `Reflect on outcomes of ${goal}`.slice(0, 300),
    description: 'Capture what worked, what failed and what the next horizon should adopt.',
    kind: 'reflection',
    dependsOnIndex: [applyIndex],
  });

  return Object.freeze(specs);
}

/** Derive a wrapper title: an explicit title wins over the generated one. */
export function missionTitleForGoal(goal: string, explicit?: string): string {
  const title = explicit !== undefined ? explicit.trim() : `Plan: ${goal.trim()}`;
  return title.slice(0, 200);
}
