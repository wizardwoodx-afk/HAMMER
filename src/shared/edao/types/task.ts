/**
 * shared/types/task.ts — Task intake and decomposition contracts
 * (capability 2: task-based agent spawning).
 */

import type { Iso8601, PrefixedId } from './ids';

/** Task execution states. */
export type TaskState =
  | 'submitted'
  | 'decomposing'
  | 'planned'
  | 'spawning'
  | 'executing'
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'budget_exceeded';

/** Platform priority bands. */
export type PriorityBand = 'P0' | 'P1' | 'P2' | 'P3';

/** Constraints attached at submission. */
export interface TaskConstraints {
  readonly deadlineAt: Iso8601 | null;
  readonly maxCost: number | null;
  readonly maxAgents: number | null;
  readonly allowedTemplateSlugs: readonly string[] | null;
  readonly acceptanceCriteria: readonly string[];
}

/** A submitted unit of work. */
export interface Task {
  readonly taskId: PrefixedId;
  readonly title: string;
  readonly brief: string;
  readonly priority: PriorityBand;
  readonly submittedBy: string;
  readonly tenantId: string;
  readonly state: TaskState;
  readonly constraints: TaskConstraints;
  readonly createdAt: Iso8601;
  readonly planId: PrefixedId | null;
  readonly agentIds: readonly PrefixedId[];
  readonly outcome: TaskOutcome | null;
}

/** Terminal bookkeeping. */
export interface TaskOutcome {
  readonly state: 'succeeded' | 'failed' | 'cancelled' | 'budget_exceeded';
  readonly at: Iso8601;
  readonly summary: string;
  readonly evidence: Readonly<Record<string, string>>;
  readonly costSpent: number;
}

/** How the decomposer wants a subtask staffed. */
export type StaffingHint =
  | { readonly kind: 'template'; readonly slug: string; readonly overridesNote?: string }
  | { readonly kind: 'capability'; readonly tags: readonly string[] }
  | { readonly kind: 'unstaffed' };

/** One step of a decomposition plan. */
export interface Subtask {
  readonly subtaskId: PrefixedId;
  readonly planId: PrefixedId;
  readonly taskId: PrefixedId;
  readonly order: number;
  readonly title: string;
  readonly instruction: string;
  readonly staffing: StaffingHint;
  readonly dependsOn: readonly PrefixedId[];
  readonly optional: boolean;
  readonly state: 'pending' | 'spawned' | 'running' | 'done' | 'failed' | 'skipped';
  readonly agentId: PrefixedId | null;
}

/** The full plan for a task. */
export interface DecompositionPlan {
  readonly planId: PrefixedId;
  readonly taskId: PrefixedId;
  readonly strategy: 'sequential' | 'parallel' | 'dag' | 'single_agent' | 'scatter_gather';
  readonly subtasks: readonly Subtask[];
  readonly rationale: string;
  readonly createdAt: Iso8601;
}

/** Why a decomposition was refused. */
export type DecompositionRejection =
  | { readonly kind: 'no_staffing'; readonly reason: string }
  | { readonly kind: 'constraint_conflict'; readonly reason: string }
  | { readonly kind: 'invalid_task'; readonly reason: string }
  | { readonly kind: 'decomposer_error'; readonly reason: string };

/** Result of running the decomposer over a task. */
export type DecompositionResult =
  | { readonly ok: true; readonly plan: DecompositionPlan }
  | { readonly ok: false; readonly rejection: DecompositionRejection };
