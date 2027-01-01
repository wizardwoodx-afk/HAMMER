/**
 * Action model: one exact proposed tool invocation.
 *
 * An ActionIntent is the unit that policy authorizes, approvals bind to, and
 * the executor runs. Model text proposes; it never authorizes. The proposal
 * is a discriminated union so `ask_user`, `complete`, and `blocked` cannot be
 * confused with tool calls.
 */

import { z } from "zod/v3";
import { digestOfJson, canonicalJsonString } from "./canonical.js";
import { asActionId, newActionId } from "./ids.js";
import { RiskClassSchema } from "./risk.js";

export const ACTION_SCHEMA_VERSION = 1;

export const ACTION_STATUSES = [
  "proposed",
  "validated",
  "authorized",
  "awaiting-approval",
  "rejected",
  "denied",
  "expired",
  "prepared",
  "executing",
  "succeeded",
  "failed",
  "uncertain",
  "reconciling",
  "needs-user-review",
  "cancelled",
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export function isActionStatus(value: unknown): value is ActionStatus {
  return typeof value === "string" && (ACTION_STATUSES as readonly string[]).includes(value);
}

/**
 * Action lifecycle transitions (blueprint §14.2). `uncertain` exists because
 * a timeout after dispatch is not proof of failure; reconciliation resolves it.
 */
export const ACTION_TRANSITIONS: Readonly<Record<ActionStatus, readonly ActionStatus[]>> = {
  proposed: ["validated", "denied", "cancelled"],
  validated: ["authorized", "awaiting-approval", "denied", "cancelled"],
  "awaiting-approval": ["authorized", "rejected", "expired", "cancelled"],
  authorized: ["prepared", "cancelled"],
  rejected: [],
  denied: [],
  expired: [],
  prepared: ["executing", "cancelled"],
  executing: ["succeeded", "failed", "uncertain", "cancelled"],
  succeeded: [],
  failed: ["proposed"],
  uncertain: ["reconciling", "needs-user-review"],
  reconciling: ["succeeded", "failed", "needs-user-review"],
  "needs-user-review": ["reconciling", "cancelled"],
  cancelled: [],
};

export function canTransitionAction(from: ActionStatus, to: ActionStatus): boolean {
  return ACTION_TRANSITIONS[from].includes(to);
}

export class InvalidActionTransitionError extends Error {
  constructor(readonly from: ActionStatus, readonly to: ActionStatus, readonly actionId: string) {
    super(`Illegal action transition ${from} -> ${to} for ${actionId}`);
    this.name = "InvalidActionTransitionError";
  }
}

export function transitionAction(from: ActionStatus, to: ActionStatus, actionId: string): ActionStatus {
  if (!canTransitionAction(from, to)) {
    throw new InvalidActionTransitionError(from, to, actionId);
  }
  return to;
}

export const ACTION_TERMINAL_STATUSES: readonly ActionStatus[] = [
  "succeeded",
  "failed",
  "rejected",
  "denied",
  "expired",
  "cancelled",
  "needs-user-review",
];

export function isActionTerminal(status: ActionStatus): boolean {
  return ACTION_TERMINAL_STATUSES.includes(status);
}

export const ResourceTargetSchema = z
  .object({
    kind: z.enum(["file", "directory", "connector-record", "network", "capability"]),
    id: z.string().min(1).max(4096),
    label: z.string().min(1).max(500).optional(),
  })
  .strict();
export type ResourceTarget = z.infer<typeof ResourceTargetSchema>;

const ToolCallProposal = z
  .object({
    kind: z.literal("tool_call"),
    toolId: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/u, "toolId must be dotted lowercase"),
    args: z.record(z.unknown()),
    rationale: z.string().min(1).max(2000),
  })
  .strict();

const AskUserProposal = z
  .object({
    kind: z.literal("ask_user"),
    question: z.string().min(1).max(4000),
    options: z.array(z.string().min(1).max(500)).max(10),
    whyBlocking: z.string().min(1).max(2000),
  })
  .strict();

const CompleteProposal = z
  .object({
    kind: z.literal("complete"),
    summary: z.string().min(1).max(8000),
    artifactIds: z.array(z.string().min(1)).max(100),
    actionsNotTaken: z.array(z.string().min(1).max(1000)).max(50),
  })
  .strict();

const BlockedProposal = z
  .object({
    kind: z.literal("blocked"),
    reason: z.string().min(1).max(4000),
    needs: z.array(z.enum(["user-input", "approval", "new-grant", "credentials", "tool-support"])).min(1).max(10),
  })
  .strict();

export const ActionProposalSchema = z.discriminatedUnion("kind", [
  ToolCallProposal,
  AskUserProposal,
  CompleteProposal,
  BlockedProposal,
]);
export type ActionProposal = z.infer<typeof ActionProposalSchema>;

export type ToolCallProposalValue = Extract<ActionProposal, { kind: "tool_call" }>;
export type AskUserProposalValue = Extract<ActionProposal, { kind: "ask_user" }>;
export type CompleteProposalValue = Extract<ActionProposal, { kind: "complete" }>;
export type BlockedProposalValue = Extract<ActionProposal, { kind: "blocked" }>;

export const ActionIntentSchema = z
  .object({
    actionId: z.string().min(1),
    runId: z.string().min(1),
    stepId: z.string().min(1),
    toolId: z.string().min(1),
    schemaVersion: z.number().int().nonnegative(),
    args: z.record(z.unknown()),
    risk: RiskClassSchema,
    targets: z.array(ResourceTargetSchema).max(20),
    rationale: z.string().min(1).max(2000),
    proposedAt: z.string().min(1),
  })
  .strict();
export type ActionIntent = z.infer<typeof ActionIntentSchema>;

export const ActionIntentRecordSchema = ActionIntentSchema.extend({
  status: z.enum(ACTION_STATUSES),
  digest: z.string().min(1),
  idempotencyKey: z.string().min(1),
  approvalId: z.string().nullable(),
  attempt: z.number().int().positive(),
  updatedAt: z.string().min(1),
});
export type ActionIntentRecord = z.infer<typeof ActionIntentRecordSchema>;

/**
 * Normalize arguments for digesting: keys are sorted and null/undefined
 * values are dropped so trivial reserialization cannot change the digest.
 * Values must be JSON-safe; the model adapter guarantees that already.
 */
export function normalizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) {
    const value = args[key];
    if (value === undefined || value === null) {
      continue;
    }
    if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        item !== null && typeof item === "object" && !Array.isArray(item)
          ? normalizeArgs(item as Record<string, unknown>)
          : item,
      );
      continue;
    }
    if (typeof value === "object") {
      out[key] = normalizeArgs(value as Record<string, unknown>);
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function normalizedArgsJson(args: Record<string, unknown>): string {
  return canonicalJsonString(normalizeArgs(args));
}

/**
 * The immutable action digest. Approval binds to exactly this value; any
 * change to tool, targets, or normalized arguments produces a new digest and
 * invalidates prior approvals.
 */
export function computeActionDigest(input: {
  runId: string;
  stepId: string;
  toolId: string;
  schemaVersion: number;
  args: Record<string, unknown>;
  targets: readonly ResourceTarget[];
}): string {
  return digestOfJson({
    v: 1,
    runId: input.runId,
    stepId: input.stepId,
    toolId: input.toolId,
    schemaVersion: input.schemaVersion,
    args: normalizeArgs(input.args),
    targets: input.targets.map((target) => ({
      kind: target.kind,
      id: target.id,
      label: target.label ?? null,
    })),
  });
}

export function makeActionIntent(input: {
  runId: string;
  stepId: string;
  proposal: ToolCallProposalValue;
  risk: z.infer<typeof RiskClassSchema>;
  targets: readonly ResourceTarget[];
  proposedAt: string;
}): ActionIntent {
  return {
    actionId: newActionId(),
    runId: input.runId,
    stepId: input.stepId,
    toolId: input.proposal.toolId,
    schemaVersion: ACTION_SCHEMA_VERSION,
    args: input.proposal.args,
    risk: input.risk,
    targets: [...input.targets],
    rationale: input.proposal.rationale,
    proposedAt: input.proposedAt,
  };
}

export function actionIntentRecord(
  intent: ActionIntent,
  status: ActionStatus,
  attempt: number,
  updatedAt: string,
  extra: { digest?: string; idempotencyKey?: string; approvalId?: string | null } = {},
): ActionIntentRecord {
  const digest = extra.digest ?? computeActionDigest(intent);
  return {
    ...intent,
    status,
    digest,
    idempotencyKey: extra.idempotencyKey ?? "",
    approvalId: extra.approvalId ?? null,
    attempt,
    updatedAt,
  };
}

/** Short human description of a target for approval cards. */
export function describeTarget(target: ResourceTarget): string {
  const label = target.label ?? target.id;
  switch (target.kind) {
    case "file":
      return `File: ${label}`;
    case "directory":
      return `Folder: ${label}`;
    case "connector-record":
      return `Record: ${label}`;
    case "network":
      return `Network endpoint: ${label}`;
    case "capability":
      return `Permission: ${label}`;
  }
}

export function describeTargets(targets: readonly ResourceTarget[]): string {
  return targets.map(describeTarget).join("; ");
}
