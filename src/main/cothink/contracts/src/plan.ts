/**
 * Plan model: intent, not execution.
 *
 * A plan step is a desired outcome with declared tools, outputs, checks and
 * risk — never a trusted executable capability (blueprint §14.1). Two
 * schemas exist:
 *  - PlanGenerationSchema: what the model may produce (no status field).
 *  - PlanSnapshotSchema: what the UI sees (status is derived from events).
 */

import { z } from "zod/v3";
import { RiskClassSchema, type RiskClass } from "./risk.js";

export const PLAN_SCHEMA_VERSION = 2;

export const STEP_RISKS = ["read", "reversible-write", "external-write", "destructive"] as const;
export type StepRisk = (typeof STEP_RISKS)[number];

const StepBase = {
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/u, "step id must be lowercase kebab"),
  title: z.string().min(1).max(200),
  objective: z.string().min(1).max(2000),
  dependsOn: z.array(z.string().min(1)).max(20).default([]),
  optional: z.boolean().default(false),
  allowedTools: z.array(z.string().min(1)).max(15),
  expectedOutputs: z.array(z.string().min(1).max(500)).max(10),
  verification: z.array(z.string().min(1).max(500)).max(10),
  risk: RiskClassSchema,
} as const;

/** What the model generates. Deterministic validation runs afterwards. */
export const StepGenerationSchema = z.object(StepBase).strict();
export type StepGeneration = z.infer<typeof StepGenerationSchema>;

export const PlanGenerationSchema = z
  .object({
    goal: z.string().min(1).max(20_000),
    assumptions: z.array(z.string().min(1).max(1000)).max(10),
    questionsForUser: z.array(z.string().min(1).max(1000)).max(10),
    workspaceScopes: z.array(z.string().min(1).max(4096)).max(20),
    steps: z.array(StepGenerationSchema).min(1).max(20),
    completionCriteria: z.array(z.string().min(1).max(1000)).min(1).max(10),
    limits: z
      .object({
        maxToolCalls: z.number().int().positive().max(10_000),
        maxWallTimeSeconds: z.number().int().positive().max(86_400),
        maxModelCalls: z.number().int().positive().max(10_000),
      })
      .strict(),
  })
  .strict();
export type PlanGeneration = z.infer<typeof PlanGenerationSchema>;

/**
 * Completion predicate vocabulary (blueprint §14.4). A generated check is
 * untrusted until validated against a registered verifier and the relevant
 * scope; unknown kinds are rejected by the schema itself.
 */
export const CompletionCheckSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file-exists"), artifactId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("content-hash"), artifactId: z.string().min(1), sha256: z.string().min(8) }).strict(),
  z.object({ kind: z.literal("json-schema"), artifactId: z.string().min(1), schemaId: z.string().min(1) }).strict(),
  z
    .object({ kind: z.literal("table-constraints"), artifactId: z.string().min(1), constraintsId: z.string().min(1) })
    .strict(),
  z
    .object({
      kind: z.literal("remote-state"),
      connectorId: z.string().min(1),
      recordId: z.string().min(1),
      expectedVersion: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("human-review"), prompt: z.string().min(1).max(2000) }).strict(),
  z
    .object({
      kind: z.literal("row-count"),
      artifactId: z.string().min(1),
      minRows: z.number().int().nonnegative().optional(),
      maxRows: z.number().int().nonnegative().optional(),
      exactRows: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("parse-ok"), artifactId: z.string().min(1), format: z.string().min(1) }).strict(),
]);
export type CompletionCheck = z.infer<typeof CompletionCheckSchema>;

export type CompletionCheckKind = CompletionCheck["kind"];

export const COMPLETION_CHECK_KINDS = [
  "file-exists",
  "content-hash",
  "json-schema",
  "table-constraints",
  "remote-state",
  "human-review",
  "row-count",
  "parse-ok",
] as const satisfies readonly CompletionCheckKind[];

/**
 * Persisted plan definition. `steps` carry the same shape the model
 * generated; presentation status is derived from step.status events and
 * stored only in the snapshot view, never written back by the model.
 */
export const PlanDefinitionSchema = z
  .object({
    schemaVersion: z.number().int().nonnegative(),
    goal: z.string().min(1),
    assumptions: z.array(z.string().min(1)).max(10),
    questionsForUser: z.array(z.string().min(1)).max(10),
    workspaceScopes: z.array(z.string().min(1)).max(20),
    steps: z.array(StepGenerationSchema).min(1).max(20),
    completionCriteria: z.array(CompletionCheckSchema).min(1).max(10),
    limits: z
      .object({
        maxToolCalls: z.number().int().positive(),
        maxWallTimeSeconds: z.number().int().positive(),
        maxModelCalls: z.number().int().positive(),
      })
      .strict(),
  })
  .strict();
export type PlanDefinition = z.infer<typeof PlanDefinitionSchema>;

export const PlanRevisionMetaSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    createdAt: z.string().min(1),
    createdBy: z.enum(["model", "user", "system"]),
    replacesRevision: z.number().int().nonnegative().nullable(),
    changeSummary: z.string().min(1).max(4000),
  })
  .strict();
export type PlanRevisionMeta = z.infer<typeof PlanRevisionMetaSchema>;

export const PlanVersionRecordSchema = z
  .object({
    id: z.string().min(1),
    runId: z.string().min(1),
    revision: z.number().int().nonnegative(),
    schemaVersion: z.number().int().nonnegative(),
    planJson: z.string().min(1),
    meta: PlanRevisionMetaSchema,
  })
  .strict();
export type PlanVersionRecord = z.infer<typeof PlanVersionRecordSchema>;

/** Step with derived presentation status (never model-authored). */
export const PlanSnapshotStepSchema = StepGenerationSchema.extend({
  status: z.enum(["planned", "ready", "running", "waiting", "verified", "failed", "skipped"]),
  blockedReason: z.string().max(500).nullable(),
});
export type PlanSnapshotStep = z.infer<typeof PlanSnapshotStepSchema>;

export const PlanSnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    definition: PlanDefinitionSchema,
    steps: z.array(PlanSnapshotStepSchema),
    createdAt: z.string().min(1),
  })
  .strict();
export type PlanSnapshot = z.infer<typeof PlanSnapshotSchema>;

/** Deterministic diff between two plan revisions (used for contract checks). */
export interface StepChange {
  readonly kind: "added" | "removed" | "modified";
  readonly stepId: string;
  readonly fields: readonly string[];
}

export interface PlanDiff {
  readonly addedStepIds: readonly string[];
  readonly removedStepIds: readonly string[];
  readonly modifiedSteps: readonly StepChange[];
  readonly goalChanged: boolean;
  readonly assumptionsChanged: boolean;
  readonly completionCriteriaChanged: boolean;
  readonly limitsChanged: boolean;
  readonly scopesAdded: readonly string[];
  readonly scopesRemoved: readonly string[];
  readonly isEmpty: boolean;
}

export function diffPlans(before: PlanDefinition, after: PlanDefinition): PlanDiff {
  const beforeSteps = new Map(before.steps.map((step) => [step.id, step] as const));
  const afterSteps = new Map(after.steps.map((step) => [step.id, step] as const));

  const addedStepIds = after.steps.filter((s) => !beforeSteps.has(s.id)).map((s) => s.id);
  const removedStepIds = before.steps.filter((s) => !afterSteps.has(s.id)).map((s) => s.id);

  const modifiedSteps: StepChange[] = [];
  for (const [id, next] of afterSteps) {
    const prev = beforeSteps.get(id);
    if (!prev) {
      continue;
    }
    const changedFields: string[] = [];
    for (const field of [
      "title",
      "objective",
      "dependsOn",
      "optional",
      "allowedTools",
      "expectedOutputs",
      "verification",
      "risk",
    ] as const) {
      if (JSON.stringify(prev[field]) !== JSON.stringify(next[field])) {
        changedFields.push(field);
      }
    }
    if (changedFields.length > 0) {
      modifiedSteps.push({ kind: "modified", stepId: id, fields: changedFields });
    }
  }

  const beforeScopes = new Set(before.workspaceScopes);
  const afterScopes = new Set(after.workspaceScopes);
  const scopesAdded = after.workspaceScopes.filter((scope) => !beforeScopes.has(scope));
  const scopesRemoved = before.workspaceScopes.filter((scope) => !afterScopes.has(scope));

  const goalChanged = before.goal !== after.goal;
  const assumptionsChanged =
    JSON.stringify(before.assumptions) !== JSON.stringify(after.assumptions);
  const completionCriteriaChanged =
    JSON.stringify(before.completionCriteria) !== JSON.stringify(after.completionCriteria);
  const limitsChanged = JSON.stringify(before.limits) !== JSON.stringify(after.limits);

  const isEmpty =
    addedStepIds.length === 0 &&
    removedStepIds.length === 0 &&
    modifiedSteps.length === 0 &&
    !goalChanged &&
    !assumptionsChanged &&
    !completionCriteriaChanged &&
    !limitsChanged &&
    scopesAdded.length === 0 &&
    scopesRemoved.length === 0;

  return {
    addedStepIds,
    removedStepIds,
    modifiedSteps,
    goalChanged,
    assumptionsChanged,
    completionCriteriaChanged,
    limitsChanged,
    scopesAdded,
    scopesRemoved,
    isEmpty,
  };
}

export function stepIdsOf(plan: PlanDefinition): string[] {
  return plan.steps.map((step) => step.id);
}

export function findStep(plan: PlanDefinition, stepId: string): PlanDefinition["steps"][number] | undefined {
  return plan.steps.find((step) => step.id === stepId);
}

/** Union of every tool the plan declares. */
export function planToolIds(plan: PlanDefinition): string[] {
  const tools = new Set<string>();
  for (const step of plan.steps) {
    for (const tool of step.allowedTools) {
      tools.add(tool);
    }
  }
  return [...tools].sort();
}

/** Union of risk across steps (highest wins). */
export function planMaxRisk(plan: PlanDefinition): RiskClass {
  const order: Record<RiskClass, number> = {
    read: 0,
    "reversible-write": 1,
    "external-write": 2,
    destructive: 3,
  };
  let max: RiskClass = "read";
  for (const step of plan.steps) {
    if (order[step.risk] > order[max]) {
      max = step.risk;
    }
  }
  return max;
}

export function planStepCount(plan: PlanDefinition): number {
  return plan.steps.length;
}

/** Does any step declare an operation-class-equivalent risk beyond read? */
export function planTouchesWrites(plan: PlanDefinition): boolean {
  return plan.steps.some((step) => step.risk !== "read");
}

export function planHasQuestions(plan: PlanDefinition): boolean {
  return plan.questionsForUser.length > 0;
}
