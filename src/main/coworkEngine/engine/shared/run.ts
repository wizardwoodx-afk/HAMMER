/**
 * Run-level contracts: config, state machine, workspace identity, summary.
 * Shared by the runtime orchestrator, the service shell and the UI.
 */

import { z } from "zod";
import type { Budget } from "./gateway";

// ---------------------------------------------------------------------------
// Run configuration
// ---------------------------------------------------------------------------

export const RunModeSchema = z.enum(["fast", "deep", "auto"]);
export type RunMode = z.infer<typeof RunModeSchema>;

export const AutoApproveSchema = z.enum(["never", "low_risk", "all"]);
export type AutoApprove = z.infer<typeof AutoApproveSchema>;

export const RunConfigSchema = z.object({
  goal: z.string().min(1).max(4000),
  workspaceRoot: z.string().min(1),
  principal: z.string().min(1).default("local:user"),
  mode: RunModeSchema.default("auto"),
  maxParallel: z.number().int().min(1).max(8).default(3),
  maxReplans: z.number().int().min(0).max(5).default(3),
  autoApprove: AutoApproveSchema.default("low_risk"),
  budget: z
    .object({
      maxCostUsd: z.number().positive().optional(),
      maxTokens: z.number().int().positive().optional(),
      warnAtRatio: z.number().min(0.1).max(1).optional(),
    })
    .optional(),
  /** Context window target used by compaction (tokens). */
  contextWindowTokens: z.number().int().positive().default(60_000),
  compactionThresholdRatio: z.number().min(0.5).max(0.95).default(0.75),
  maxCompactionAttempts: z.number().int().min(1).max(5).default(3),
  shellTimeoutMs: z.number().int().positive().default(120_000),
  /** Replay-mode marker: forbid world-mutating actions. */
  replayGuard: z.boolean().default(false),
  /** Extra labels for dashboards. */
  tags: z.array(z.string()).default([]),
});
export type RunConfig = z.infer<typeof RunConfigSchema>;

// ---------------------------------------------------------------------------
// Run state machine
// ---------------------------------------------------------------------------

export const RunStatusSchema = z.enum([
  "queued",
  "planning",
  "awaiting_plan_approval",
  "executing",
  "awaiting_permission",
  "compacting",
  "verifying",
  "paused",
  "completed",
  "failed",
  "interrupted",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

/**
 * Allowed transitions. Anything else raises `runtime.invalid_transition`.
 * Mirrors the spec's UI state machine (§7.1).
 */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ["planning", "failed", "interrupted"],
  planning: ["awaiting_plan_approval", "executing", "failed", "paused", "interrupted"],
  awaiting_plan_approval: ["executing", "planning", "failed", "paused", "interrupted"],
  executing: [
    "awaiting_permission",
    "compacting",
    "verifying",
    "paused",
    "completed",
    "failed",
    "interrupted",
    "planning",
  ],
  awaiting_permission: ["executing", "paused", "failed", "interrupted"],
  compacting: ["executing", "failed", "paused", "interrupted"],
  verifying: ["executing", "completed", "failed", "paused", "interrupted", "planning"],
  paused: ["executing", "planning", "verifying", "failed", "completed", "interrupted"],
  completed: [],
  failed: [],
  interrupted: [],
};

export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return (RUN_TRANSITIONS[from] ?? []).includes(to);
}

// ---------------------------------------------------------------------------
// Run identity / summary
// ---------------------------------------------------------------------------

export interface WorkspaceInfo {
  root: string;
  /** `.co-work` directory path inside the workspace. */
  controlDir: string;
  /** `.co-work/runs/<runId>` scratchpad for a given run. */
  scratchpadFor(runId: string): string;
}

export interface RunSummary {
  runId: string;
  goal: string;
  status: RunStatus;
  mode: RunMode;
  createdAt: string;
  endedAt?: string;
  stepStats: { total: number; done: number; failed: number; skipped: number; running: number };
  budget?: Budget;
  costUsd: number;
  tokens: { input: number; output: number; cached: number };
  /** Final answer text, present on completed runs. */
  answer?: string;
  /** Failure summary present on failed runs. */
  failure?: string;
}

/** A checkpoint of workspace state before a mutating step (Spec §4.2 C2). */
export interface CheckpointRecord {
  id: string;
  runId: string;
  stepId: string;
  at: string;
  /** Files snapshotted: relative path → content hash + size. */
  files: Array<{ path: string; hash: string; bytes: number }>;
  /** Where the snapshot content lives (run store), one entry per file. */
  storeRef: string;
  label: string;
}

// ---------------------------------------------------------------------------
// Principal / session (governance-facing identity)
// ---------------------------------------------------------------------------

export interface PrincipalInfo {
  id: string;
  /** Human label for audit lines. */
  label: string;
  /** Org roles consulted by policy rules. */
  roles: string[];
  /** Scopes like `repo:write`, `fs:workspace`. */
  scopes: string[];
}

export const PrincipalInfoSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  roles: z.array(z.string()).default([]),
  scopes: z.array(z.string()).default([]),
});
