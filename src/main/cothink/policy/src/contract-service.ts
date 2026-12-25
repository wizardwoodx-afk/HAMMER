/**
 * Plan contract service (blueprint §17.1): build the run-level contract from
 * an approved plan revision, diff revisions, and enforce that scope
 * expansions pause for user consent.
 */

import {
  CoWorkError,
  diffContracts,
  contractFromPlan,
  type ContractDiffResult,
  type OperationClass,
  type PlanContract,
  type WritePolicy,
} from "@co-think/contracts";
import type { PlanDefinition } from "@co-think/contracts";

export class ContractError extends CoWorkError {
  constructor(code: "policy/contract-violation" | "plan/contract-expansion", message: string, userSafeMessage: string) {
    super({ code, message, userSafeMessage });
    this.name = "ContractError";
  }
}

export interface BuildContractInput {
  readonly runId: string;
  readonly revision: number;
  readonly plan: PlanDefinition;
  readonly writePolicy: WritePolicy;
  readonly maxCostMicros: number | null;
  readonly deadline: string | null;
}

export function operationClassesForPlan(plan: PlanDefinition): readonly OperationClass[] {
  const classes = new Set<OperationClass>(["filesystem.read", "filesystem.list", "filesystem.search"]);
  for (const step of plan.steps) {
    if (step.risk !== "read") {
      classes.add("filesystem.create");
      classes.add("filesystem.edit");
    }
    if (step.risk === "destructive") {
      classes.add("filesystem.delete");
    }
    if (step.risk === "external-write") {
      classes.add("network.send");
      classes.add("external.service.write");
    }
    if (step.risk === "reversible-write") {
      classes.add("filesystem.move");
      classes.add("capsule.export");
    }
  }
  return [...classes];
}

export function buildInitialContract(input: BuildContractInput): PlanContract {
  return contractFromPlan({
    runId: input.runId,
    revision: input.revision,
    plan: { workspaceScopes: input.plan.workspaceScopes, limits: { maxToolCalls: input.plan.limits.maxToolCalls } },
    allowedOperationClasses: operationClassesForPlan(input.plan),
    maxCostMicros: input.maxCostMicros,
    deadline: input.deadline,
    writePolicy: input.writePolicy,
  });
}

/**
 * Compare a proposed new contract against the active one. Narrowing is fine;
 * expansion requires explicit user consent before the new revision applies.
 */
export function reviewContractChange(before: PlanContract, after: PlanContract): ContractDiffResult {
  return diffContracts(before, after);
}

export function assertNoScopeExpansion(diff: ContractDiffResult): void {
  if (diff.expandsScope) {
    throw new ContractError(
      "plan/contract-expansion",
      `contract change expands scope: ${diff.changes.map((change) => change.kind).join(", ")}`,
      "The revised plan asks for more access than originally approved. Your confirmation is required.",
    );
  }
}

export function contractAllowsOperation(contract: PlanContract, operation: OperationClass): boolean {
  return contract.allowedOperationClasses.includes(operation);
}

export function describeChanges(diff: ContractDiffResult): string[] {
  return diff.changes.map((change) => `${change.kind}: ${change.detail}`);
}
