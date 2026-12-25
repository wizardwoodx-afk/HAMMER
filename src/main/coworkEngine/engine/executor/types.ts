// Executor module vocabulary — ports, deps, outcomes, and the events surface.
/**
 * Everything the executor needs from the outside world, expressed as ports
 * (hexagonal boundary, CONVENTIONS §1–2). The executor itself never imports
 * another feature module, never touches the environment, and receives:
 *
 * - the tool {@link ToolRegistry} and {@link PermissionGate} (shared/tool),
 * - the model {@link IGateway} (shared/gateway) for `llm.reason` steps,
 * - the storage ports for artifacts, checkpoints and approvals,
 * - a narrow `HostFs` slice for todo.md and checkpoint file IO,
 * - an {@link ExecutorEvents} port whose callbacks match the event payload
 *   shapes in `events/schema.ts` EXACTLY (the runtime appends them to the
 *   `EventLedger`; the executor never touches ledger internals).
 *
 * Design rule (Spec §3.1): results live in the run store, only compact
 * digests travel in events — every payload field below honors the catalog.
 */

import type { EventPayloadMap } from "../events/schema";
import type { HostFs } from "../host/types";
import type { Plan, PlanStep, StepStatus } from "../shared/plan";
import type { RunStatus } from "../shared/run";
import type { IGateway } from "../shared/gateway";
import type { PermissionGate, ToolLogger, ToolRegistry, ToolResult } from "../shared/tool";
import type { ApprovalStore, ArtifactStore, CheckpointStore } from "../storage/ports";
import type { WorkspaceJournal } from "./journal";
import { fnv1a } from "../shared/ids";

// ---------------------------------------------------------------------------
// Run-scoped values
// ---------------------------------------------------------------------------

/**
 * The value stored per completed step for `$ref` binding (Spec §6.5).
 *
 * This is the full {@link ToolResult} envelope — refs like `$s3.result.id`
 * address `result.id` INSIDE the envelope, so `$s1.ok` and `$s1.error.message`
 * bind too. The map is keyed by step id (`s1`, `s2`, ...).
 */
export type StepResultValue = ToolResult<unknown>;

/** Terminal statuses a step execution can produce (matches `step.outcome`). */
export type StepTerminalStatus = "done" | "failed" | "skipped";

/**
 * The result of executing one step attempt (Spec §3.1). Operational failures
 * are VALUES, not throws — the scheduler branches on `status`.
 */
export interface StepOutcome {
  stepId: string;
  status: StepTerminalStatus;
  /** Attempts consumed including this one (1-based). */
  attempts: number;
  /** User-actionable failure/skip reason, present unless `done`. */
  error?: string;
  /** Wall time for the attempt (ms), when measurable. */
  durationMs?: number;
  /** Compact one-line digest of the observation (never the blob). */
  resultDigest?: string;
  /** Run-store pointer to the full output (Spec §3.1 resultRef trick). */
  resultRef?: string;
  /** Ids of strict checks that failed — present when a check failed the step
   * (vs. a tool error); drives `check_failed` replan triggers (Spec §6.6). */
  failedCheckIds?: string[];
}

/**
 * Why a replan was requested. The `kind` mirrors the `PlanDelta.trigger`
 * vocabulary (Spec §6.6) plus the structured context the replanner needs.
 */
export type ReplanTrigger =
  | {
      kind: "check_failed";
      stepId: string;
      failedCheckIds: string[];
      attempts: number;
      /** Reflection text: what failed and what to change in the PLAN. */
      reflection: string;
    }
  | {
      kind: "tool_failed";
      stepId: string;
      attempts: number;
      error: string;
      reflection: string;
    }
  | { kind: "stale_plan"; executedSincePlan: number; note: string }
  | { kind: "user_input"; note: string }
  | { kind: "outer_verifier"; notes: string; score?: number }
  | { kind: "budget"; summary: string }
  | { kind: "manual"; note: string };

/** Terminal scheduler verdicts for {@link ./runner.runPlan}. */
export type RunResultKind = "complete" | "failed";

/**
 * The scheduler's final report. `outcomes` preserves execution order across
 * all batches and replans; `replansUsed` is the replan budget consumed
 * (guard: max {@link ExecutorConfig.maxReplans} per run, Spec §6.6).
 */
export interface RunResult {
  kind: RunResultKind;
  /** The final plan revision (with terminal step statuses applied). */
  plan: Plan;
  outcomes: StepOutcome[];
  replansUsed: number;
  /** Count of step attempts executed (retries count separately). */
  executedSteps: number;
  /** Present when `kind === "failed"`: the steps that ended failed. */
  failedStepIds?: string[];
  /** Human-readable failure cause for the `failed` variant. */
  reason?: string;
}

/**
 * Run status strings the executor may surface through hooks. Alias of the
 * shared `RunStatus` — named this way at the hook boundary so runtime callers
 * see it as a string vocabulary, not a state-machine import.
 */
export type RunStatusString = RunStatus;

// ---------------------------------------------------------------------------
// The events port — payload shapes match events/schema.ts EXACTLY
// ---------------------------------------------------------------------------

/**
 * The event surface the executor emits through. Each method's parameter type
 * is the EXACT zod-inferred payload from `events/schema.ts` (`EventPayloadMap`
 * indexed access) — the runtime implements this port by appending to the
 * run's `EventLedger`, so any shape drift is a compile error here rather than
 * an `events.invalid_payload` at runtime.
 *
 * Methods may return a promise (ledger appends are async); the executor awaits
 * every emit to keep event order deterministic (CONVENTIONS §4).
 *
 * The executor owns exactly these event types; `permission.*`, `model.*`,
 * `plan.*`, `run.*` belong to their own components (the gate emits
 * `permission.requested` while a human thinks, the planner emits
 * `plan.proposed`).
 */
export interface ExecutorEvents {
  /** Scheduler tick: the ready set computed this iteration (Spec §3.1). */
  ["step.ready"](payload: EventPayloadMap["step.ready"]): void | Promise<void>;
  /** A step left the scheduler with bound args (Spec §3.1). */
  ["step.dispatched"](payload: EventPayloadMap["step.dispatched"]): void | Promise<void>;
  /** $ref binding report for a dispatch (Spec §6.5). */
  ["step.binding_resolved"](payload: EventPayloadMap["step.binding_resolved"]): void | Promise<void>;
  /** Tool invocation started for a step attempt. */
  ["step.tool_invoked"](payload: EventPayloadMap["step.tool_invoked"]): void | Promise<void>;
  /** Compact observation recorded; full output went to the run store. */
  ["step.observation"](payload: EventPayloadMap["step.observation"]): void | Promise<void>;
  /** Acceptance-check verdict rows for a step. */
  ["step.checks_evaluated"](payload: EventPayloadMap["step.checks_evaluated"]): void | Promise<void>;
  /** Terminal outcome of a step attempt. */
  ["step.outcome"](payload: EventPayloadMap["step.outcome"]): void | Promise<void>;
  /** A failed attempt will be retried (same step, next attempt). */
  ["step.retry_planned"](payload: EventPayloadMap["step.retry_planned"]): void | Promise<void>;
  /** JIT permission point reached for a high-risk step (Spec §4.2). */
  ["step.awaiting_approval"](payload: EventPayloadMap["step.awaiting_approval"]): void | Promise<void>;
  /** todo.md rewritten (planner render, executor mark, user edit, restore). */
  ["todo.updated"](payload: EventPayloadMap["todo.updated"]): void | Promise<void>;
  /** Workspace snapshot persisted before a mutating step (Spec §4.2). */
  ["checkpoint.created"](payload: EventPayloadMap["checkpoint.created"]): void | Promise<void>;
  /** A snapshot was written back into the workspace. */
  ["checkpoint.restored"](payload: EventPayloadMap["checkpoint.restored"]): void | Promise<void>;
  /** Tool-span lifecycle (observability mirrors of the step events). */
  ["tool.invoked"](payload: EventPayloadMap["tool.invoked"]): void | Promise<void>;
  ["tool.succeeded"](payload: EventPayloadMap["tool.succeeded"]): void | Promise<void>;
  ["tool.failed"](payload: EventPayloadMap["tool.failed"]): void | Promise<void>;
  /** Gate denied the tool call for this step. */
  ["tool.denied"](payload: EventPayloadMap["tool.denied"]): void | Promise<void>;
  /** Inner verifier horizon: per-step check verdict (Spec U4). */
  ["verifier.inner"](payload: EventPayloadMap["verifier.inner"]): void | Promise<void>;
}

/** The event names {@link ExecutorEvents} covers (documentation/typing aid). */
export type ExecutorEventName = {
  [K in keyof ExecutorEvents]: K extends string ? K : never;
}[keyof ExecutorEvents];

/**
 * Runtime lookup of every event name the executor may emit — the runtime's
 * ledger adapter validates its dispatch table against this list at startup
 * (fail fast on a missing handler instead of losing events mid-run).
 */
export const EXECUTOR_EVENT_NAMES: readonly ExecutorEventName[] = [
  "step.ready",
  "step.dispatched",
  "step.binding_resolved",
  "step.tool_invoked",
  "step.observation",
  "step.checks_evaluated",
  "step.outcome",
  "step.retry_planned",
  "step.awaiting_approval",
  "todo.updated",
  "checkpoint.created",
  "checkpoint.restored",
  "tool.invoked",
  "tool.succeeded",
  "tool.failed",
  "tool.denied",
  "verifier.inner",
] as const;

/** No-op {@link ExecutorEvents} for tests and dry compositions. */
export class NullEvents implements ExecutorEvents {
  // SAFETY: every method ignores its payload by contract; the spread of names
  // is checked against the interface by the `implements` clause below.
  ["step.ready"](): void {}
  ["step.dispatched"](): void {}
  ["step.binding_resolved"](): void {}
  ["step.tool_invoked"](): void {}
  ["step.observation"](): void {}
  ["step.checks_evaluated"](): void {}
  ["step.outcome"](): void {}
  ["step.retry_planned"](): void {}
  ["step.awaiting_approval"](): void {}
  ["todo.updated"](): void {}
  ["checkpoint.created"](): void {}
  ["checkpoint.restored"](): void {}
  ["tool.invoked"](): void {}
  ["tool.succeeded"](): void {}
  ["tool.failed"](): void {}
  ["tool.denied"](): void {}
  ["verifier.inner"](): void {}
}

// ---------------------------------------------------------------------------
// Injected capability ports
// ---------------------------------------------------------------------------

/**
 * Runs a check command (`command_exit_zero`, `test_pass`).
 *
 * ⚠️ SECURITY: the runtime wires this to a POLICY-CHECKED spawn — the executor
 * itself has no process access and the default implementation FAILS CLOSED
 * (see `createExecutor`). Check commands come from plans, i.e. from model
 * output, so they are untrusted by construction and must never bypass the
 * governance gate.
 */
export interface CheckCommandRunner {
  /**
   * @param command - argv array (never a shell string, CONVENTIONS §6).
   * @param cwd - absolute working directory (already confined to the
   *   workspace root by the evaluator).
   * @param timeoutMs - hard timeout; implementations must honor it.
   * @returns exit code (`null` when the process could not run or timed out)
   *   plus captured streams (already size-capped by the implementation).
   */
  run(
    command: string[],
    cwd: string,
    timeoutMs: number,
  ): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/**
 * Grades `custom` checks against a rubric — the LLM-as-grader seam
 * (Spec §4.3 eval suite / U4 inner horizon). The runtime wires this to the
 * gateway's small model; the default implementation fails closed.
 */
export interface CustomCheckGrader {
  /**
   * @param rubric - the acceptance sentence from the check spec.
   * @param context - step id, observation digest, and the primary result
   *   value + run-store ref so the grader can consult full output when the
   *   digest is insufficient.
   * @returns `passed` verdict with a 0..1 `score` and human notes.
   */
  grade(rubric: string, context: CustomCheckContext): Promise<CustomCheckGrade>;
}

/** Context handed to {@link CustomCheckGrader.grade}. */
export interface CustomCheckContext {
  stepId: string;
  /** One-line digest of the observation (compact, prompt-safe). */
  digest: string;
  /** Primary result value, when the tool produced one. */
  result?: unknown;
  /** Run-store ref for the full output (`null` when persistence failed). */
  resultRef: string | null;
}

/** Grader verdict. */
export interface CustomCheckGrade {
  passed: boolean;
  score: number;
  notes?: string;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Tunables for the scheduler, retry and checkpoint policies. */
export interface ExecutorConfig {
  /** Max concurrently dispatched steps per batch (Spec §3.1 maxParallel). */
  maxParallel: number;
  /** General tool-call cap (ms); the spec default is 120s. */
  shellTimeoutMs: number;
  /** Cap for `llm.reason` gateway calls (ms) — models are slower than tools. */
  llmTimeoutMs: number;
  /** Replan budget per run — hard stop after this many (Spec §6.6: 3). */
  maxReplans: number;
  /** Max attempts per step before replanning (Spec §6.6: fails twice). */
  maxStepAttempts: number;
  /** Steps executed before the plan is considered stale (Spec §6.6: 10). */
  stalePlanAfterSteps: number;
  /** Checkpoint bounds: max files per snapshot (Spec §4.2). */
  checkpointMaxFiles: number;
  /** Checkpoint bounds: max bytes per file (Spec §4.2: 256KB). */
  checkpointMaxFileBytes: number;
  /** Upper bound for file reads inside file_* checks. */
  checkReadMaxBytes: number;
}

/** Spec defaults for {@link ExecutorConfig}. */
export const DEFAULT_EXECUTOR_CONFIG: ExecutorConfig = {
  maxParallel: 3,
  shellTimeoutMs: 120_000,
  llmTimeoutMs: 180_000,
  maxReplans: 3,
  maxStepAttempts: 2,
  stalePlanAfterSteps: 10,
  checkpointMaxFiles: 200,
  checkpointMaxFileBytes: 256 * 1024,
  checkReadMaxBytes: 1024 * 1024,
};

/**
 * Merge a partial config over {@link DEFAULT_EXECUTOR_CONFIG} with clamping
 * — the pure core of what {@link ./createExecutor.resolveExecutorDeps} does.
 * Extracted so tests and the runtime can validate config patches without
 * building a whole executor.
 *
 * Clamps (never throws — configs come from user settings):
 * - `maxParallel` → [1, 8] (RunConfig bounds, shared/run.ts);
 * - `maxStepAttempts` → [1, 5]; `maxReplans` → [0, 5];
 * - timeouts and byte budgets → minimums of 1 (nonsensical zeros rejected).
 *
 * @param partial - caller-provided overrides (may be empty/undefined).
 * @returns the fully-resolved, clamped config.
 */
export function resolveExecutorConfig(partial?: Partial<ExecutorConfig>): ExecutorConfig {
  const merged: ExecutorConfig = { ...DEFAULT_EXECUTOR_CONFIG, ...(partial ?? {}) };
  const clamp = (value: number, min: number, max: number): number =>
    Math.max(min, Math.min(max, Math.floor(value)));
  return {
    ...merged,
    maxParallel: clamp(merged.maxParallel, 1, 8),
    shellTimeoutMs: Math.max(1, Math.floor(merged.shellTimeoutMs)),
    llmTimeoutMs: Math.max(1, Math.floor(merged.llmTimeoutMs)),
    maxReplans: clamp(merged.maxReplans, 0, 5),
    maxStepAttempts: clamp(merged.maxStepAttempts, 1, 5),
    stalePlanAfterSteps: Math.max(1, Math.floor(merged.stalePlanAfterSteps)),
    checkpointMaxFiles: Math.max(1, Math.floor(merged.checkpointMaxFiles)),
    checkpointMaxFileBytes: Math.max(1, Math.floor(merged.checkpointMaxFileBytes)),
    checkReadMaxBytes: Math.max(1, Math.floor(merged.checkReadMaxBytes)),
  };
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

/**
 * Fully-resolved executor dependencies — what {@link ./step.executeOneStep},
 * {@link ./runner.runPlan} and {@link ./checks/evaluator.evaluateChecks}
 * consume. Build one with {@link ./createExecutor.resolveExecutorDeps} or
 * {@link ./createExecutor.createExecutor}; hand-construction is allowed for
 * tests (every field is required so nothing silently fails closed mid-run).
 */
export interface ExecutorDeps {
  /** The run being executed (ids, workspace, principal for the gate). */
  runId: string;
  workspaceRoot: string;
  principal: string;
  config: ExecutorConfig;
  registry: ToolRegistry;
  gate: PermissionGate;
  gateway: IGateway;
  artifacts: ArtifactStore;
  checkpoints: CheckpointStore;
  approvals: ApprovalStore;
  fs: HostFs;
  /** Injected clock (ISO string) — never `Date.now()` (CONVENTIONS §5). */
  clock: () => string;
  events: ExecutorEvents;
  /** Policy-checked command runner for check commands. */
  commands: CheckCommandRunner;
  /** LLM-as-grader seam for `custom` checks. */
  grader: CustomCheckGrader;
  /** Touched-paths journal feeding checkpoint candidate selection. */
  journal: WorkspaceJournal;
  /** Console-free structured logger handed to tool contexts. */
  log: ToolLogger;
  /** Factory for checkpoint ids (run-scoped uniqueness is enough). */
  newCheckpointId: () => string;
}

/**
 * What callers pass to {@link ./createExecutor.createExecutor}: the mandatory
 * wiring plus optional capability ports that default to fail-closed
 * implementations. See {@link ExecutorDeps} for field semantics.
 */
export type ExecutorDepsInput = Omit<
  ExecutorDeps,
  "config" | "commands" | "grader" | "journal" | "log" | "newCheckpointId"
> & {
  config?: Partial<ExecutorConfig>;
  commands?: CheckCommandRunner;
  grader?: CustomCheckGrader;
  journal?: WorkspaceJournal;
  log?: ToolLogger;
  newCheckpointId?: () => string;
};

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

/**
 * 16-hex-char FNV-1a content digest — the executor's cheap change-detection
 * digest for event payload fields typed `Digest16` (min 8, max 64 chars).
 * Deterministic across processes (CONVENTIONS §4); NOT cryptographic —
 * tamper-evidence comes from the ledger hash chain.
 *
 * @param text - content to fingerprint.
 * @returns zero-padded 16-char lowercase hex string.
 */
export function fnvDigest16(text: string): string {
  return fnv1a(text).toString(16).padStart(16, "0");
}

/** Narrow a step status to the terminal trio the outcome payload allows. */
export function isTerminalStatus(status: StepStatus): status is StepTerminalStatus {
  return status === "done" || status === "failed" || status === "skipped";
}

/** Human label for a plan step used in checkpoint labels and logs. */
export function stepLabel(step: Pick<PlanStep, "id" | "action">): string {
  return `${step.id}:${step.action}`;
}

/**
 * Type guard for event names the executor emits — runtime adapters validate
 * their dispatch tables against {@link EXECUTOR_EVENT_NAMES} with this.
 *
 * @param name - an arbitrary event name string.
 * @returns true when {@link ExecutorEvents} carries that name.
 */
export function isExecutorEventName(name: string): name is ExecutorEventName {
  // SAFETY: widening ExecutorEventName[] to readonly string[] for includes()
  // — the membership answer narrows back through the type predicate.
  return (EXECUTOR_EVENT_NAMES as readonly string[]).includes(name);
}

/**
 * One-line log descriptor for a step — the trace console prefix:
 * `s3 · fs.patch · risk:high · checks:2 · deps:s1,s2 · "Add rate limiter"`.
 *
 * @param step - the step to describe.
 * @returns compact single-line descriptor.
 */
export function describeStepForLog(step: PlanStep): string {
  const parts = [
    step.id,
    step.action,
    `risk:${step.riskLevel}`,
    `checks:${step.checks.length}`,
    step.dependsOn.length > 0 ? `deps:${step.dependsOn.join(",")}` : null,
    step.attempts > 0 ? `attempts:${step.attempts}` : null,
    `"${step.title}"`,
  ].filter((part): part is string => part !== null);
  return parts.join(" · ");
}
