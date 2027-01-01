/**
 * Run entity and the run state machine.
 *
 * The transition table is the single source of truth for which status
 * changes are legal. It is deliberately kept in contracts so the storage
 * layer, the coordinator, and the UI all validate the same table.
 */

import { z } from "zod/v3";
import { asRunId, type RunId } from "./ids.js";
import type { IsoTimestamp } from "./time.js";

export const RUN_STATUSES = [
  "created",
  "planning",
  "awaiting-plan-approval",
  "ready",
  "running",
  "awaiting-action-approval",
  "awaiting-user-input",
  "verifying",
  "completed",
  "partial",
  "blocked",
  "failed",
  "cancelling",
  "cancelled",
  "interrupted",
  "reconciling",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === "string" && (RUN_STATUSES as readonly string[]).includes(value);
}

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  "completed",
  "partial",
  "blocked",
  "failed",
  "cancelled",
];

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = [
  "planning",
  "awaiting-plan-approval",
  "ready",
  "running",
  "awaiting-action-approval",
  "awaiting-user-input",
  "verifying",
  "cancelling",
  "interrupted",
  "reconciling",
];

export function isActiveRunStatus(status: RunStatus): boolean {
  return ACTIVE_RUN_STATUSES.includes(status);
}

export function isPauseableRunStatus(status: RunStatus): boolean {
  return status === "running" || status === "verifying";
}

export function isWaitingOnUser(status: RunStatus): boolean {
  return (
    status === "awaiting-plan-approval" ||
    status === "awaiting-action-approval" ||
    status === "awaiting-user-input"
  );
}

/**
 * Legal run transitions. Note that `failed` means unrecoverable engine or
 * provider failure; `blocked` means the goal cannot proceed under current
 * inputs or permissions; `partial` means some verified outcomes exist but
 * completion criteria are unmet. The UI preserves this distinction.
 */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  created: ["planning", "cancelled"],
  planning: ["awaiting-plan-approval", "ready", "blocked", "failed", "cancelling"],
  "awaiting-plan-approval": ["ready", "planning", "cancelled"],
  ready: ["running", "cancelling"],
  running: [
    "awaiting-action-approval",
    "awaiting-user-input",
    "verifying",
    "ready",
    "blocked",
    "partial",
    "completed",
    "failed",
    "cancelling",
  ],
  "awaiting-action-approval": ["running", "ready", "cancelled", "cancelling"],
  "awaiting-user-input": ["running", "ready", "cancelled", "cancelling"],
  verifying: ["running", "ready", "partial", "completed", "failed", "blocked", "cancelling"],
  completed: [],
  partial: ["running"],
  blocked: ["running"],
  failed: [],
  cancelling: ["cancelled", "partial"],
  cancelled: [],
  interrupted: ["reconciling", "ready", "cancelled"],
  reconciling: ["ready", "blocked", "failed", "partial"],
};

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export class InvalidRunTransitionError extends Error {
  readonly from: RunStatus;
  readonly to: RunStatus;
  constructor(from: RunStatus, to: RunStatus) {
    super(`Illegal run transition: ${from} -> ${to}`);
    this.name = "InvalidRunTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function transitionRun(from: RunStatus, to: RunStatus): RunStatus {
  if (!canTransitionRun(from, to)) {
    throw new InvalidRunTransitionError(from, to);
  }
  return to;
}

export const RunStatusSchema = z.enum(RUN_STATUSES);

export const RunBudgetSchema = z
  .object({
    maxToolCalls: z.number().int().positive().max(10_000),
    maxModelCalls: z.number().int().positive().max(10_000),
    maxWallTimeSeconds: z.number().int().positive().max(86_400),
    maxOutputBytes: z.number().int().positive().max(1_073_741_824),
    maxCostMicros: z.number().int().nonnegative().max(1_000_000_000).nullable(),
  })
  .strict();
export type RunBudget = z.infer<typeof RunBudgetSchema>;

export const DEFAULT_RUN_BUDGET: RunBudget = {
  maxToolCalls: 60,
  maxModelCalls: 40,
  maxWallTimeSeconds: 900,
  maxOutputBytes: 5_242_880,
  maxCostMicros: null,
};

export const RunRecordSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1).max(200),
    goal: z.string().min(1).max(20_000),
    status: RunStatusSchema,
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    modelConfigRef: z.string().nullable(),
    contractVersion: z.number().int().nonnegative(),
    generation: z.number().int().nonnegative(),
    budget: RunBudgetSchema,
  })
  .strict();
export type RunRecord = z.infer<typeof RunRecordSchema>;

export const RunSummarySchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    goal: z.string(),
    status: RunStatusSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
    stepCounts: z.object({
      total: z.number().int().nonnegative(),
      verified: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
    }),
  })
  .strict();
export type RunSummary = z.infer<typeof RunSummarySchema>;

export interface NewRunInput {
  readonly title: string;
  readonly goal: string;
  readonly budget?: RunBudget;
  readonly modelConfigRef?: string | null;
}

export function newRunRecord(input: NewRunInput, now: IsoTimestamp): RunRecord {
  return {
    id: asRunId(`run-${crypto.randomUUID()}`),
    title: input.title,
    goal: input.goal,
    status: "created",
    createdAt: now,
    updatedAt: now,
    modelConfigRef: input.modelConfigRef ?? null,
    contractVersion: 0,
    generation: 1,
    budget: input.budget ?? DEFAULT_RUN_BUDGET,
  };
}

/** Short single-line title derived from a goal for history lists. */
export function deriveRunTitle(goal: string): string {
  const firstLine = goal.trim().split(/\r?\n/, 1)[0] ?? goal.trim();
  const collapsed = firstLine.replace(/\s+/gu, " ");
  if (collapsed.length <= 80) {
    return collapsed.length > 0 ? collapsed : "Untitled task";
  }
  return `${collapsed.slice(0, 77)}...`;
}

export function runIdOf(record: RunRecord): RunId {
  return asRunId(record.id);
}
