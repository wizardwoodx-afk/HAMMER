/**
 * Planner service (blueprint §4.1, §14.1): the plan lifecycle above the
 * coordinator — goal intake, question resolution, plan revision with
 * diff-based contract checks, and repair budgeting. The coordinator
 * executes; the planner shapes what gets executed and what needs consent.
 */

import {
  CoWorkError,
  diffPlans,
  nowIso,
  type ContractDiffResult,
  type PlanDefinition,
  type PlanSnapshot,
  type PlanContract,
  type PlanGeneration,
} from "@co-think/contracts";
import {
  buildInitialContract,
  reviewContractChange,
} from "@co-think/policy";
import type { PlanVersionRepository, RunRepository, EventStore } from "@co-think/storage";
import { validatePlan, type PlanValidationContext, type PlanValidationResult } from "./plan-validator.js";

export interface PlannerDeps {
  readonly plans: PlanVersionRepository;
  readonly runs: RunRepository;
  readonly events: EventStore;
}

export interface RevisionOutcome {
  readonly accepted: boolean;
  readonly revision: number;
  readonly validation: PlanValidationResult;
  readonly contractDiff: ContractDiffResult | null;
  readonly requiresUserConsent: boolean;
  readonly reason: string;
}

export class PlannerError extends CoWorkError {
  constructor(code: "plan/revision-conflict" | "common/invalid-state", message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "PlannerError";
  }
}

/** Convert a PlanGeneration into the canonical PlanDefinition shape. */
export function toPlanDefinition(generation: PlanGeneration): PlanDefinition {
  return {
    schemaVersion: 2,
    goal: generation.goal,
    assumptions: [...generation.assumptions],
    questionsForUser: [...generation.questionsForUser],
    workspaceScopes: [...generation.workspaceScopes],
    steps: generation.steps.map((step) => ({
      ...step,
      dependsOn: [...step.dependsOn],
      allowedTools: [...step.allowedTools],
      expectedOutputs: [...step.expectedOutputs],
      verification: [...step.verification],
    })),
    completionCriteria: generation.completionCriteria.map((criterion) => ({
      kind: "human-review" as const,
      prompt: criterion.slice(0, 2000),
    })),
    limits: { ...generation.limits },
  };
}

/**
 * The planner: owns plan versions per run. Revisions are append-only; each
 * new revision records what changed and whether the contract widened.
 */
export class PlannerService {
  private readonly deps: PlannerDeps;
  private readonly validationContext: () => PlanValidationContext;
  private readonly repairsUsed = new Map<string, number>();

  constructor(deps: PlannerDeps, validationContext: () => PlanValidationContext) {
    this.deps = deps;
    this.validationContext = validationContext;
  }

  /** Validate a generation; returns the definition and issues. */
  validate(generation: PlanGeneration): { definition: PlanDefinition; validation: PlanValidationResult } {
    const definition = toPlanDefinition(generation);
    return { definition, validation: validatePlan(definition, this.validationContext()) };
  }

  /**
   * Record a new plan revision. Fails closed on validation errors unless
   * `allowInvalid` (repair loop) is set — invalid plans never execute.
   */
  recordRevision(input: {
    readonly runId: string;
    readonly generation: PlanGeneration;
    readonly createdBy: "model" | "user" | "system";
    readonly changeSummary: string;
    readonly allowInvalid?: boolean;
  }): RevisionOutcome {
    const run = this.deps.runs.get(input.runId);
    if (run === null) {
      throw new PlannerError("common/invalid-state", `unknown run ${input.runId.slice(0, 8)}`, "That task no longer exists.");
    }
    const { definition, validation } = this.validate(input.generation);
    if (!validation.valid && input.allowInvalid !== true) {
      return {
        accepted: false,
        revision: this.deps.plans.latestRevisionNumber(input.runId),
        validation,
        contractDiff: null,
        requiresUserConsent: false,
        reason: `rejected: ${validation.issues[0]?.message ?? "validation failed"}`,
      };
    }

    const previousVersion = this.deps.plans.getLatest(input.runId);
    const previous: PlanDefinition | null =
      previousVersion !== null ? (JSON.parse(previousVersion.planJson) as PlanDefinition) : null;

    const revision = this.deps.plans.latestRevisionNumber(input.runId) + 1;
    this.deps.plans.insert(
      input.runId,
      revision,
      definition,
      {
        revision,
        createdAt: nowIso(),
        createdBy: input.createdBy,
        replacesRevision: previousVersion?.revision ?? null,
        changeSummary: input.changeSummary.slice(0, 4000),
      },
      nowIso(),
    );

    let contractDiff: ContractDiffResult | null = null;
    if (previous !== null) {
      const before = buildInitialContract({
        runId: input.runId,
        revision: revision - 1,
        plan: previous,
        writePolicy: "preview-approve",
        maxCostMicros: null,
        deadline: null,
      });
      const after = buildInitialContract({
        runId: input.runId,
        revision,
        plan: definition,
        writePolicy: "preview-approve",
        maxCostMicros: null,
        deadline: null,
      });
      contractDiff = reviewContractChange(before, after);
    }

    return {
      accepted: true,
      revision,
      validation,
      contractDiff,
      requiresUserConsent: contractDiff?.expandsScope ?? false,
      reason: contractDiff?.expandsScope
        ? "revision widens scope (new roots, operations, or budget): user consent required before execution"
        : "revision recorded",
    };
  }

  /** Latest approved-pending definition for a run. */
  currentDefinition(runId: string): PlanDefinition | null {
    const version = this.deps.plans.getLatest(runId);
    if (version === null) {
      return null;
    }
    return JSON.parse(version.planJson) as PlanDefinition;
  }

  snapshot(runId: string): PlanSnapshot | null {
    const version = this.deps.plans.getLatest(runId);
    if (version === null) {
      return null;
    }
    const definition = JSON.parse(version.planJson) as PlanDefinition;
    return {
      revision: version.revision,
      definition,
      steps: definition.steps.map((step) => ({
        ...step,
        dependsOn: [...step.dependsOn],
        allowedTools: [...step.allowedTools],
        expectedOutputs: [...step.expectedOutputs],
        verification: [...step.verification],
        status: "planned",
        blockedReason: null,
      })),
      createdAt: version.meta.createdAt,
    };
  }

  /** Structural diff between the two latest revisions (for the change card). */
  diffLatest(runId: string): ReturnType<typeof diffPlans> | null {
    const versions = this.deps.plans.listAll(runId);
    if (versions.length < 2) {
      return null;
    }
    const before = JSON.parse(versions[versions.length - 2]!.planJson) as PlanDefinition;
    const after = JSON.parse(versions[versions.length - 1]!.planJson) as PlanDefinition;
    return diffPlans(before, after);
  }

  /** Repair budget: how many repair attempts remain for this run. */
  repairsRemaining(runId: string, maxRepairs: number): number {
    return Math.max(0, maxRepairs - (this.repairsUsed.get(runId) ?? 0));
  }

  consumeRepair(runId: string): void {
    this.repairsUsed.set(runId, (this.repairsUsed.get(runId) ?? 0) + 1);
  }

  resetRepairs(runId: string): void {
    this.repairsUsed.delete(runId);
  }

  /** Questions the plan asks the user, newest revision first. */
  openQuestions(runId: string): readonly string[] {
    const definition = this.currentDefinition(runId);
    return definition?.questionsForUser ?? [];
  }
}
