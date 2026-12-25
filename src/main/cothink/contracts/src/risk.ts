/**
 * Risk classification.
 *
 * Four risk classes (R0..R3) and the operation classes tools declare. The
 * mapping from operation class to risk class is deterministic and lives in
 * contracts so policy, tools, and UI cannot disagree about it.
 */

export const RISK_CLASSES = ["read", "reversible-write", "external-write", "destructive"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

import { z } from "zod/v3";

/** Zod schema for risk classes, shared by plan/action/tool schemas. */
export const RiskClassSchema = z.enum(RISK_CLASSES);

export type RiskRank = 0 | 1 | 2 | 3;

const RISK_RANK: Record<RiskClass, RiskRank> = {
  read: 0,
  "reversible-write": 1,
  "external-write": 2,
  destructive: 3,
};

export function riskRank(risk: RiskClass): RiskRank {
  return RISK_RANK[risk];
}

export function isRiskClass(value: unknown): value is RiskClass {
  return typeof value === "string" && (RISK_CLASSES as readonly string[]).includes(value);
}

export function maxRisk(a: RiskClass, b: RiskClass): RiskClass {
  return riskRank(a) >= riskRank(b) ? a : b;
}

/** Human-readable risk label used in approval cards and plan steps. */
export function riskLabel(risk: RiskClass): string {
  switch (risk) {
    case "read":
      return "Read-only";
    case "reversible-write":
      return "Reversible local write";
    case "external-write":
      return "External / consequential write";
    case "destructive":
      return "Destructive / high-impact";
  }
}

export function riskSummary(risk: RiskClass): string {
  switch (risk) {
    case "read":
      return "Reads information only. Nothing is changed.";
    case "reversible-write":
      return "Changes local files. A backup is kept and the change can be undone.";
    case "external-write":
      return "Sends or changes data outside this computer. Requires explicit approval of the exact target and content.";
    case "destructive":
      return "Deletes or irreversibly changes data. Requires step-up confirmation and is denied by default.";
  }
}

/**
 * Operation classes. Tools declare one or more of these; grants authorize a
 * subset of them per workspace root or connector.
 */
export const OPERATION_CLASSES = [
  "filesystem.read",
  "filesystem.list",
  "filesystem.search",
  "filesystem.create",
  "filesystem.edit",
  "filesystem.delete",
  "filesystem.move",
  "network.fetch",
  "network.send",
  "external.service.write",
  "mcp.call",
  "capsule.export",
  "capsule.import",
  "skill.invoke",
  "shell.execute",
] as const;
export type OperationClass = (typeof OPERATION_CLASSES)[number];

export function isOperationClass(value: unknown): value is OperationClass {
  return typeof value === "string" && (OPERATION_CLASSES as readonly string[]).includes(value);
}

/**
 * Baseline risk per operation class. `shell.execute` maps to destructive and
 * is not shipped in the MVP (ADR-006): the class exists so future sandboxed
 * execution has a fixed policy anchor rather than a new ad-hoc class.
 */
const OPERATION_RISK: Record<OperationClass, RiskClass> = {
  "filesystem.read": "read",
  "filesystem.list": "read",
  "filesystem.search": "read",
  "filesystem.create": "reversible-write",
  "filesystem.edit": "reversible-write",
  "filesystem.delete": "destructive",
  "filesystem.move": "reversible-write",
  "network.fetch": "read",
  "network.send": "external-write",
  "external.service.write": "external-write",
  "mcp.call": "external-write",
  "capsule.export": "reversible-write",
  "capsule.import": "reversible-write",
  "skill.invoke": "read",
  "shell.execute": "destructive",
};

export function riskOfOperation(operation: OperationClass): RiskClass {
  return OPERATION_RISK[operation];
}

/** Filesystem operations that require write access in a grant. */
export const FS_WRITE_OPERATIONS: readonly OperationClass[] = [
  "filesystem.create",
  "filesystem.edit",
  "filesystem.delete",
  "filesystem.move",
];

export function isFsWriteOperation(operation: OperationClass): boolean {
  return FS_WRITE_OPERATIONS.includes(operation);
}

export const READ_ONLY_OPERATIONS: readonly OperationClass[] = [
  "filesystem.read",
  "filesystem.list",
  "filesystem.search",
  "network.fetch",
  "skill.invoke",
];

export function isReadOnlyOperation(operation: OperationClass): boolean {
  return READ_ONLY_OPERATIONS.includes(operation);
}

/**
 * Approval requirement per risk class. R0 may auto-run inside scope; R1 is
 * configurable but defaults to preview-then-run with backup/undo; R2 always
 * requires per-action approval of exact target and content; R3 is denied by
 * default and needs step-up approval that the user performs deliberately.
 */
export const DEFAULT_APPROVAL_REQUIREMENT: Record<RiskClass, "auto" | "configurable" | "required" | "deny-by-default"> = {
  read: "auto",
  "reversible-write": "configurable",
  "external-write": "required",
  destructive: "deny-by-default",
};

/** Whether an operation class is reversible in principle. */
export function isReversibleOperation(operation: OperationClass): boolean {
  switch (operation) {
    case "filesystem.read":
    case "filesystem.list":
    case "filesystem.search":
    case "filesystem.create":
    case "filesystem.edit":
    case "filesystem.move":
    case "network.fetch":
    case "capsule.export":
    case "capsule.import":
    case "skill.invoke":
      return true;
    case "filesystem.delete":
    case "network.send":
    case "external.service.write":
    case "mcp.call":
    case "shell.execute":
      return false;
  }
}
