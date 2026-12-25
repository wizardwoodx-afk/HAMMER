/**
 * Permission model contracts: grants, capabilities, approvals, plan contract,
 * and authorization decisions.
 *
 * The model never grants itself permissions. A capability is bound to a run,
 * a user grant, a resource root, an operation set, and optional expiry. Model
 * text is not authorization; only these records are.
 */

import { z } from "zod/v3";
import { RiskClassSchema, type OperationClass, type RiskClass } from "./risk.js";
import { canonicalJsonString } from "./canonical.js";

export const GRANT_OPERATIONS = [
  "read",
  "list",
  "search",
  "create",
  "edit",
  "delete",
  "move",
] as const;
export type GrantOperation = (typeof GRANT_OPERATIONS)[number];

export const GrantOperationsSchema = z.array(z.enum(GRANT_OPERATIONS)).min(1).max(7);
export type GrantOperations = z.infer<typeof GrantOperationsSchema>;

export const READ_ONLY_GRANT_OPERATIONS: readonly GrantOperation[] = ["read", "list", "search"];

export function isWriteGrantOperation(operation: GrantOperation): boolean {
  return operation === "create" || operation === "edit" || operation === "delete" || operation === "move";
}

export const WorkspaceGrantSchema = z
  .object({
    id: z.string().min(1),
    canonicalRoot: z.string().min(1).max(4096),
    label: z.string().min(1).max(300),
    operations: GrantOperationsSchema,
    createdAt: z.string().min(1),
    revokedAt: z.string().min(1).nullable(),
    source: z.enum(["user-picker", "capsule-import"]),
    note: z.string().max(2000).nullable(),
  })
  .strict();
export type WorkspaceGrant = z.infer<typeof WorkspaceGrantSchema>;

export const CapabilitySchema = z
  .object({
    id: z.string().min(1),
    grantId: z.string().min(1),
    runId: z.string().min(1),
    canonicalRoot: z.string().min(1),
    operations: GrantOperationsSchema,
    issuedAt: z.string().min(1),
    expiresAt: z.string().min(1).nullable(),
    contentHashBinding: z.string().min(1).nullable(),
  })
  .strict();
export type Capability = z.infer<typeof CapabilitySchema>;

export const ApprovalDecisionSchema = z.enum(["pending", "approved", "rejected", "expired", "consumed"]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalRecordSchema = z
  .object({
    id: z.string().min(1),
    runId: z.string().min(1),
    actionId: z.string().min(1),
    actionDigest: z.string().min(1),
    verb: z.string().min(1).max(200),
    targetSummary: z.string().min(1).max(2000),
    contentPreview: z.string().max(20_000).nullable(),
    diffPreview: z.string().max(40_000).nullable(),
    risk: RiskClassSchema,
    reversible: z.boolean(),
    decision: ApprovalDecisionSchema,
    policyVersion: z.number().int().nonnegative(),
    createdAt: z.string().min(1),
    expiresAt: z.string().min(1),
    decidedAt: z.string().min(1).nullable(),
    consumedAt: z.string().min(1).nullable(),
    rememberScope: z.enum(["none", "this-run", "this-root"]),
    feedback: z.string().max(4000).nullable(),
  })
  .strict();
export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;

export const PlanContractSchema = z
  .object({
    runId: z.string().min(1),
    revision: z.number().int().nonnegative(),
    roots: z.array(z.string().min(1).max(4096)).max(20),
    connectorAccounts: z.array(z.string().min(1).max(200)).max(10),
    allowedOperationClasses: z.array(z.string().min(1)).max(20),
    maxCostMicros: z.number().int().nonnegative().nullable(),
    maxCalls: z.number().int().positive().max(10_000),
    deadline: z.string().min(1).nullable(),
    approvedAt: z.string().min(1).nullable(),
    writePolicy: z.enum(["draft-first", "preview-approve", "strict"]),
  })
  .strict();
export type PlanContract = z.infer<typeof PlanContractSchema>;

export type WritePolicy = PlanContract["writePolicy"];

export interface ContractChange {
  readonly kind: "added-root" | "removed-root" | "added-connector" | "removed-connector"
    | "added-operation" | "removed-operation" | "raised-budget" | "lowered-budget"
    | "changed-deadline" | "changed-write-policy";
  readonly detail: string;
}

export interface ContractDiffResult {
  readonly changes: readonly ContractChange[];
  readonly requiresUserConsent: boolean;
  readonly expandsScope: boolean;
}

/**
 * Deterministic contract diff. Narrowing (removals, lower budgets) needs no
 * escalation; anything that adds roots/connectors/operations or raises
 * budgets requires explicit user consent (blueprint §17.1).
 */
export function diffContracts(before: PlanContract, after: PlanContract): ContractDiffResult {
  const changes: ContractChange[] = [];
  let expandsScope = false;

  const beforeRoots = new Set(before.roots);
  for (const root of after.roots) {
    if (!beforeRoots.has(root)) {
      changes.push({ kind: "added-root", detail: root });
      expandsScope = true;
    }
  }
  const afterRoots = new Set(after.roots);
  for (const root of before.roots) {
    if (!afterRoots.has(root)) {
      changes.push({ kind: "removed-root", detail: root });
    }
  }

  const beforeConnectors = new Set(before.connectorAccounts);
  for (const connector of after.connectorAccounts) {
    if (!beforeConnectors.has(connector)) {
      changes.push({ kind: "added-connector", detail: connector });
      expandsScope = true;
    }
  }
  const afterConnectors = new Set(after.connectorAccounts);
  for (const connector of before.connectorAccounts) {
    if (!afterConnectors.has(connector)) {
      changes.push({ kind: "removed-connector", detail: connector });
    }
  }

  const beforeOps = new Set(before.allowedOperationClasses);
  for (const op of after.allowedOperationClasses) {
    if (!beforeOps.has(op)) {
      changes.push({ kind: "added-operation", detail: op });
      expandsScope = true;
    }
  }
  const afterOps = new Set(after.allowedOperationClasses);
  for (const op of before.allowedOperationClasses) {
    if (!afterOps.has(op)) {
      changes.push({ kind: "removed-operation", detail: op });
    }
  }

  if (before.maxCalls !== after.maxCalls) {
    changes.push({
      kind: after.maxCalls > before.maxCalls ? "raised-budget" : "lowered-budget",
      detail: `calls ${before.maxCalls} -> ${after.maxCalls}`,
    });
    if (after.maxCalls > before.maxCalls) {
      expandsScope = true;
    }
  }

  if (before.maxCostMicros !== after.maxCostMicros) {
    changes.push({
      kind:
        (after.maxCostMicros ?? Number.MAX_SAFE_INTEGER) > (before.maxCostMicros ?? Number.MAX_SAFE_INTEGER)
          ? "raised-budget"
          : "lowered-budget",
      detail: `cost ${before.maxCostMicros ?? "unlimited"} -> ${after.maxCostMicros ?? "unlimited"}`,
    });
  }

  if (before.deadline !== after.deadline) {
    changes.push({ kind: "changed-deadline", detail: `${before.deadline ?? "none"} -> ${after.deadline ?? "none"}` });
  }

  if (before.writePolicy !== after.writePolicy) {
    changes.push({ kind: "changed-write-policy", detail: `${before.writePolicy} -> ${after.writePolicy}` });
    expandsScope = true;
  }

  return { changes, requiresUserConsent: expandsScope, expandsScope };
}

export function contractFromPlan(input: {
  runId: string;
  revision: number;
  plan: { workspaceScopes: readonly string[]; limits: { maxToolCalls: number } };
  allowedOperationClasses: readonly OperationClass[];
  maxCostMicros: number | null;
  deadline: string | null;
  writePolicy: WritePolicy;
}): PlanContract {
  return {
    runId: input.runId,
    revision: input.revision,
    roots: [...input.plan.workspaceScopes],
    connectorAccounts: [],
    allowedOperationClasses: [...input.allowedOperationClasses],
    maxCostMicros: input.maxCostMicros,
    maxCalls: input.plan.limits.maxToolCalls,
    deadline: input.deadline,
    approvedAt: null,
    writePolicy: input.writePolicy,
  };
}

export function contractFingerprint(contract: PlanContract): string {
  return canonicalJsonString({
    roots: [...contract.roots].sort(),
    connectors: [...contract.connectorAccounts].sort(),
    ops: [...contract.allowedOperationClasses].sort(),
    maxCalls: contract.maxCalls,
    maxCostMicros: contract.maxCostMicros,
    writePolicy: contract.writePolicy,
    deadline: contract.deadline,
  });
}

export type AuthorizationDecisionKind = "allow" | "allow-with-approval" | "deny";

export type AuthorizationDecision =
  | {
      readonly kind: "allow";
      readonly capabilities: readonly string[];
      readonly reason: string;
      readonly policyVersion: number;
    }
  | {
      readonly kind: "allow-with-approval";
      readonly reason: string;
      readonly requiredRisk: RiskClass;
      readonly policyVersion: number;
    }
  | {
      readonly kind: "deny";
      readonly reason: string;
      readonly code:
        | "policy/denied"
        | "policy/no-grant"
        | "policy/grant-revoked"
        | "policy/scope-exceeded"
        | "policy/operation-not-allowed"
        | "policy/network-denied"
        | "policy/contract-violation"
        | "policy/step-up-required"
        | "policy/path-escapes-root";
      readonly policyVersion: number;
    };

export function isAllowDecision(decision: AuthorizationDecision): boolean {
  return decision.kind === "allow";
}

export function requiresApproval(decision: AuthorizationDecision): boolean {
  return decision.kind === "allow-with-approval";
}

/** Declarative approval policy settings (user configurable, stored). */
export const ApprovalPolicySettingsSchema = z
  .object({
    reversibleWrite: z.enum(["auto-run", "preview-then-run", "always-ask"]).default("preview-then-run"),
    externalWrite: z.literal("always-ask").default("always-ask"),
    destructive: z.enum(["deny", "step-up"]).default("deny"),
    approvalTtlSeconds: z.number().int().min(30).max(86_400).default(900),
    allowRememberRoot: z.boolean().default(true),
  })
  .strict();
export type ApprovalPolicySettings = z.infer<typeof ApprovalPolicySettingsSchema>;

export const DEFAULT_APPROVAL_POLICY_SETTINGS: ApprovalPolicySettings = {
  reversibleWrite: "preview-then-run",
  externalWrite: "always-ask",
  destructive: "deny",
  approvalTtlSeconds: 900,
  allowRememberRoot: true,
};

export const POLICY_VERSION = 3;

export const RedactionLevelSchema = z.enum(["none", "minimal", "standard", "strict"]);
export type RedactionLevel = z.infer<typeof RedactionLevelSchema>;

export const DATA_POLICY_DEFAULTS = {
  redactionLevel: "standard" as RedactionLevel,
  sendFileContentsToProvider: true,
  allowNetworkFetch: false,
  telemetryEnabled: false,
};
