/**
 * Replanning contracts (blueprint §14.5): trigger taxonomy, patch model,
 * and repair budget rules. Replanning patches pending steps; verified work
 * is immutable and never regenerated.
 */

import { z } from "zod/v3";

export const REPLAN_TRIGGERS = [
  "failed-precondition",
  "invalidated-assumption",
  "changed-user-instruction",
  "missing-tool",
  "repeated-tool-failure",
  "verification-failure",
  "user-request",
] as const;
export type ReplanTrigger = (typeof REPLAN_TRIGGERS)[number];

export function isReplanTrigger(value: unknown): value is ReplanTrigger {
  return typeof value === "string" && (REPLAN_TRIGGERS as readonly string[]).includes(value);
}

export const ReplanPatchStepSchema = z
  .object({
    op: z.enum(["add", "replace", "remove", "skip"]),
    stepId: z.string().min(1).max(64),
    step: z
      .object({
        id: z.string().min(1).max(64),
        title: z.string().min(1).max(200),
        objective: z.string().min(1).max(2000),
        dependsOn: z.array(z.string().min(1)).max(20).default([]),
        optional: z.boolean().default(false),
        allowedTools: z.array(z.string().min(1)).max(15),
        expectedOutputs: z.array(z.string().min(1).max(500)).max(10),
        verification: z.array(z.string().min(1).max(500)).max(10),
        risk: z.enum(["read", "reversible-write", "external-write", "destructive"]),
      })
      .strict()
      .nullable()
      .optional(),
    reason: z.string().min(1).max(1000),
  })
  .strict();
export type ReplanPatchStep = z.infer<typeof ReplanPatchStepSchema>;

export const ReplanPatchSchema = z
  .object({
    trigger: z.enum(REPLAN_TRIGGERS),
    reason: z.string().min(1).max(4000),
    preservesVerified: z.literal(true),
    edits: z.array(ReplanPatchStepSchema).min(1).max(20),
  })
  .strict();
export type ReplanPatch = z.infer<typeof ReplanPatchSchema>;

/** Repair budgets (blueprint §14.5 defaults — configurable, not universal). */
export const REPLAN_DEFAULTS = {
  maxTopLevelSteps: 20,
  maxModelRepairsPerStep: 2,
  maxRepeatedEquivalentFailures: 3,
  reserveSummaryModelCalls: 1,
} as const;

export interface ReplanDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly trigger: ReplanTrigger;
  readonly repairsUsed: number;
  readonly repairsAllowed: number;
}

export function decideReplan(input: {
  trigger: ReplanTrigger;
  repairsUsed: number;
  maxRepairs: number;
  loopDetected: boolean;
}): ReplanDecision {
  if (input.loopDetected) {
    return {
      allowed: false,
      reason: "loop detected: the same failing action repeated beyond threshold; replanning will not bypass policy",
      trigger: input.trigger,
      repairsUsed: input.repairsUsed,
      repairsAllowed: input.maxRepairs,
    };
  }
  if (input.repairsUsed >= input.maxRepairs) {
    return {
      allowed: false,
      reason: `repair budget exhausted (${input.repairsUsed}/${input.maxRepairs}); pausing for user review`,
      trigger: input.trigger,
      repairsUsed: input.repairsUsed,
      repairsAllowed: input.maxRepairs,
    };
  }
  return {
    allowed: true,
    reason: `replan permitted for trigger ${input.trigger}`,
    trigger: input.trigger,
    repairsUsed: input.repairsUsed,
    repairsAllowed: input.maxRepairs,
  };
}

/**
 * Apply a validated patch to a plan definition, producing the next
 * definition. Only steps that are NOT verified may change; verified steps
 * are immutable history.
 */
export interface PatchApplicationResult {
  readonly next: PlanPatchTarget | null;
  readonly conflicts: readonly string[];
}

export interface PlanPatchTarget {
  readonly steps: ReplanPatchStepEditable[];
  readonly goal?: string;
  readonly assumptions?: readonly string[];
  readonly questionsForUser?: readonly string[];
  readonly workspaceScopes?: readonly string[];
  readonly completionCriteria?: readonly string[];
  readonly limits?: { maxToolCalls: number; maxWallTimeSeconds: number; maxModelCalls: number };
}

export interface ReplanPatchStepEditable {
  readonly id: string;
  readonly title: string;
  readonly objective: string;
  readonly dependsOn: readonly string[];
  readonly optional: boolean;
  readonly allowedTools: readonly string[];
  readonly expectedOutputs: readonly string[];
  readonly verification: readonly string[];
  readonly risk: "read" | "reversible-write" | "external-write" | "destructive";
}

export function applyReplanPatch(
  plan: PlanPatchTarget,
  patch: ReplanPatch,
  verifiedStepIds: ReadonlySet<string>,
): PatchApplicationResult {
  const conflicts: string[] = [];
  let steps: ReplanPatchStepEditable[] = plan.steps.map((step) => ({ ...step, dependsOn: [...step.dependsOn], allowedTools: [...step.allowedTools], expectedOutputs: [...step.expectedOutputs], verification: [...step.verification] }));

  for (const edit of patch.edits) {
    if (verifiedStepIds.has(edit.stepId) && edit.op !== "add") {
      conflicts.push(`step ${edit.stepId} is verified and cannot be ${edit.op}d`);
      continue;
    }
    switch (edit.op) {
      case "add": {
        if (edit.step === undefined || edit.step === null) {
          conflicts.push(`add edit for ${edit.stepId} is missing the step payload`);
          break;
        }
        const added = edit.step;
        if (steps.some((step) => step.id === added.id)) {
          conflicts.push(`step id ${added.id} already exists`);
          break;
        }
        steps = [...steps, added];
        break;
      }
      case "replace": {
        if (edit.step === undefined || edit.step === null) {
          conflicts.push(`replace edit for ${edit.stepId} is missing the step payload`);
          break;
        }
        const replacement = edit.step;
        const index = steps.findIndex((step) => step.id === edit.stepId);
        if (index < 0) {
          conflicts.push(`step ${edit.stepId} not found`);
          break;
        }
        steps = steps.map((step) => (step.id === edit.stepId ? replacement : step));
        break;
      }
      case "remove": {
        const dependents = steps.filter((step) => step.dependsOn.includes(edit.stepId) && !step.optional);
        if (dependents.length > 0) {
          conflicts.push(`step ${edit.stepId} has mandatory dependents: ${dependents.map((step) => step.id).join(", ")}`);
          break;
        }
        steps = steps.filter((step) => step.id !== edit.stepId);
        break;
      }
      case "skip": {
        steps = steps.map((step) => (step.id === edit.stepId ? { ...step, optional: true } : step));
        break;
      }
    }
  }

  if (conflicts.length > 0) {
    return { next: null, conflicts };
  }

  return {
    next: {
      ...plan,
      steps,
      ...(patch.trigger === "changed-user-instruction" ? {} : {}),
    },
    conflicts: [],
  };
}
