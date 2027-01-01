// The executor factory — fail-closed defaults + the composition facade.
/**
 * {@link createExecutor} turns caller-provided wiring into a fully resolved
 * {@link ExecutorDeps} and returns the {@link Executor} facade. The defaults
 * are the security-critical part:
 *
 * - **Check commands DO NOT RUN** by default (see
 *   {@link UNWIRED_CHECK_COMMAND_RUNNER}). Check commands come from plans —
 *   model output, untrusted by construction — so the runtime MUST inject a
 *   policy-checked runner (`deps.commands`); until then every
 *   `command_exit_zero` / `test_pass` check fails closed with a clear reason.
 * - **Custom checks DO NOT PASS** by default (see {@link FAIL_CLOSED_GRADER}):
 *   the runtime wires `deps.grader` to the gateway small model.
 * - The default logger is CONSOLE-FREE (a bounded ring buffer the host can
 *   drain into its own sink — the engine never writes to stdout/stderr).
 *
 * Everything else (journal, checkpoint ids, config) gets a working default
 * suitable for tests and headless composition.
 */

import type { Plan, PlanStep } from "../shared/plan";
import type { ToolLogger } from "../shared/tool";
import { CheckpointManager, type CheckpointIo, type CheckpointRestoreResult } from "./checkpoints";
import { InMemoryWorkspaceJournal, type WorkspaceJournal } from "./journal";
import { runPlan, type RunPlanHooks } from "./runner";
import { executeOneStep, type StepRunContext } from "./step";
import { TodoManager, type UserEditProbe } from "./todo";
import {
  DEFAULT_EXECUTOR_CONFIG,
  resolveExecutorConfig,
  type CheckCommandRunner,
  type CustomCheckGrader,
  type ExecutorConfig,
  type ExecutorDeps,
  type ExecutorDepsInput,
  type RunResult,
  type StepOutcome,
} from "./types";

// ---------------------------------------------------------------------------
// Fail-closed defaults
// ---------------------------------------------------------------------------

/**
 * ⚠️ SECURITY — THE DEFAULT CHECK COMMAND RUNNER EXECUTES NOTHING.
 *
 * `command_exit_zero` and `test_pass` checks receive plan-authored command
 * arrays. Those are MODEL OUTPUT: untrusted, injectable through any prompt,
 * and never executed by default. The runtime replaces this runner with a
 * POLICY-CHECKED spawn (gate-authorized, workspace-confined, output-capped)
 * via `deps.commands`. Until then, command checks fail closed with the
 * message below — visible in the check detail, not silent.
 */
export const UNWIRED_CHECK_COMMAND_RUNNER: CheckCommandRunner = {
  run: async (_command, _cwd, _timeoutMs) => ({
    code: null,
    stdout: "",
    stderr:
      "executor.checks: no CheckCommandRunner wired — command checks fail closed; " +
      "the runtime must inject a policy-checked runner (see createExecutor docs)",
  }),
};

/**
 * ⚠️ The default custom-check grader NEVER passes. `custom` checks need an
 * LLM-as-grader; the runtime wires `deps.grader` to the gateway's small
 * model (task `grade`). Fail-closed keeps ungraded work from counting as
 * verified (Spec §3.1: a step without a passing check is not done).
 */
export const FAIL_CLOSED_GRADER: CustomCheckGrader = {
  grade: async (_rubric, _context) => ({
    passed: false,
    score: 0,
    notes:
      "executor.checks: no CustomCheckGrader wired — custom checks fail closed; " +
      "the runtime must inject a grader (see createExecutor docs)",
  }),
};

// ---------------------------------------------------------------------------
// Console-free logger
// ---------------------------------------------------------------------------

/** One structured log line captured by the buffered logger. */
export interface LogEntry {
  level: "debug" | "info" | "warn" | "error";
  message: string;
  data?: Record<string, unknown>;
  at: string;
}

/** {@link ToolLogger} plus buffer access for the host sink. */
export interface ExecutorLogger extends ToolLogger {
  /** All buffered entries, oldest first (bounded by capacity). */
  drain(): LogEntry[];
  /** Entries currently buffered (drain without clearing). */
  peek(): readonly LogEntry[];
  /** Drop buffered entries. */
  clear(): void;
}

/**
 * Create a console-free structured logger: a bounded ring buffer with an
 * optional synchronous sink. The host shell drains the buffer (or receives
 * the sink callbacks) and routes entries to ITS observability pipeline —
 * the engine core never touches stdout/stderr (CONVENTIONS §1).
 *
 * @param capacity - max buffered entries (default 500; oldest dropped).
 * @param sink - optional immediate callback per entry.
 * @param clock - timestamp source (default: epoch-derived ISO — callers
 *   that need injectable time pass their own).
 */
export function createBufferedLogger(
  capacity = 500,
  sink?: (entry: LogEntry) => void,
  clock: () => string = () => new Date(0).toISOString(),
): ExecutorLogger {
  const buffer: LogEntry[] = [];
  const push = (level: LogEntry["level"], message: string, data?: Record<string, unknown>): void => {
    const entry: LogEntry = { level, message, ...(data !== undefined ? { data } : {}), at: clock() };
    buffer.push(entry);
    if (buffer.length > capacity) buffer.splice(0, buffer.length - capacity);
    sink?.(entry);
  };
  return {
    debug: (message, data) => push("debug", message, data),
    info: (message, data) => push("info", message, data),
    warn: (message, data) => push("warn", message, data),
    error: (message, data) => push("error", message, data),
    drain: () => {
      const out = [...buffer];
      buffer.length = 0;
      return out;
    },
    peek: () => buffer,
    clear: () => {
      buffer.length = 0;
    },
  };
}

/**
 * Factory for run-scoped checkpoint ids: `ckpt-000001`, `ckpt-000002`, …
 * Deterministic within a process (replay-friendly); runtimes wanting global
 * uniqueness inject `opaqueId`-style ids through `deps.newCheckpointId`.
 *
 * @param prefix - id prefix (default `ckpt`).
 */
export function sequencedCheckpointIdFactory(prefix = "ckpt"): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter.toString().padStart(6, "0")}`;
  };
}

// ---------------------------------------------------------------------------
// Deps resolution
// ---------------------------------------------------------------------------

/**
 * Resolve caller wiring into full {@link ExecutorDeps}, applying defaults.
 *
 * The returned object is SAFE BY DEFAULT: absent capability ports become
 * fail-closed implementations (never silently permissive), the config merges
 * over {@link DEFAULT_EXECUTOR_CONFIG}, and validation of the mandatory
 * fields fails fast with {@link ValidationError}-style thrown errors
 * (programmer errors, CONVENTIONS §4).
 *
 * @param input - the caller-provided wiring (see {@link ExecutorDepsInput}).
 * @returns fully resolved deps.
 * @throws {Error} when a mandatory field is missing or malformed.
 */
export function resolveExecutorDeps(input: ExecutorDepsInput): ExecutorDeps {
  requireField(input, "runId", "string");
  requireField(input, "workspaceRoot", "string");
  requireField(input, "principal", "string");
  requireField(input, "registry", "object");
  requireField(input, "gate", "object");
  requireField(input, "gateway", "object");
  requireField(input, "artifacts", "object");
  requireField(input, "checkpoints", "object");
  requireField(input, "approvals", "object");
  requireField(input, "fs", "object");
  requireField(input, "clock", "function");
  requireField(input, "events", "object");

  const config: ExecutorConfig = resolveExecutorConfig(input.config);

  return {
    runId: input.runId,
    workspaceRoot: input.workspaceRoot,
    principal: input.principal,
    config,
    registry: input.registry,
    gate: input.gate,
    gateway: input.gateway,
    artifacts: input.artifacts,
    checkpoints: input.checkpoints,
    approvals: input.approvals,
    fs: input.fs,
    clock: input.clock,
    events: input.events,
    commands: input.commands ?? UNWIRED_CHECK_COMMAND_RUNNER,
    grader: input.grader ?? FAIL_CLOSED_GRADER,
    journal: input.journal ?? new InMemoryWorkspaceJournal(),
    log: input.log ?? createBufferedLogger(500, undefined, input.clock),
    newCheckpointId: input.newCheckpointId ?? sequencedCheckpointIdFactory(),
  };
}

/** Fail fast on a missing mandatory deps field. */
function requireField(input: ExecutorDepsInput, field: keyof ExecutorDepsInput, kind: string): void {
  const value: unknown = input[field];
  const present = kind === "function" ? typeof value === "function" : value !== undefined && value !== null;
  if (!present) {
    throw new Error(`executor.deps: mandatory field "${field}" (${kind}) is missing`);
  }
}

/** Which fail-closed defaults a composition is running on. */
export interface DefaultsReport {
  /** ⚠️ true when NO policy-checked command runner is wired — command checks
   * (`command_exit_zero`, `test_pass`) FAIL CLOSED until the runtime injects
   * `deps.commands`. Log a warning when this is true in production. */
  usingUnwiredCommandRunner: boolean;
  /** ⚠️ true when no custom-check grader is wired — `custom` checks fail closed. */
  usingFailClosedGrader: boolean;
  /** True when the default in-memory journal is in use (resume loses touched
   * paths across a restart unless the runtime rebuilds them via projection). */
  usingInMemoryJournal: boolean;
  /** True when the default buffered logger is in use (no host sink attached). */
  usingBufferedLogger: boolean;
  /** True when the default sequenced checkpoint-id factory is in use. */
  usingSequencedCheckpointIds: boolean;
  /** Config keys the caller did not set (spec defaults in effect). */
  defaultConfigKeys: string[];
}

/**
 * Report which defaults a composition would run on — call BEFORE
 * {@link createExecutor} and log the result: the two security-critical flags
 * (`usingUnwiredCommandRunner`, `usingFailClosedGrader`) must be `false` in
 * production; a silent default here means checks silently fail closed, which
 * surfaces as mysterious step failures far from the cause.
 *
 * @param input - the wiring the caller is about to compose with.
 * @returns the defaults report (pure — no construction side effects).
 */
export function describeDefaults(input: ExecutorDepsInput): DefaultsReport {
  const defaults = DEFAULT_EXECUTOR_CONFIG;
  const defaultConfigKeys = Object.keys(defaults).filter((key) => {
    const provided = input.config?.[key as keyof ExecutorConfig];
    return provided === undefined;
  });
  return {
    usingUnwiredCommandRunner: input.commands === undefined,
    usingFailClosedGrader: input.grader === undefined,
    usingInMemoryJournal: input.journal === undefined,
    usingBufferedLogger: input.log === undefined,
    usingSequencedCheckpointIds: input.newCheckpointId === undefined,
    defaultConfigKeys,
  };
}

// ---------------------------------------------------------------------------
// Facade
// ---------------------------------------------------------------------------

/** The composed executor surface returned by {@link createExecutor}. */
export interface Executor {
  /** The resolved deps (inspectable; pass to lower-level APIs directly). */
  readonly deps: ExecutorDeps;
  /** Schedule a plan (Spec §3.1 loop) — see {@link ./runner.runPlan}. */
  runPlan(plan: Plan, hooks: RunPlanHooks): Promise<RunResult>;
  /** Execute one step attempt outside a full run (debug/replay tooling). */
  executeOneStep(step: PlanStep, attempt: number, ctx: StepRunContext): Promise<StepOutcome>;
  /** One-click restore (Spec §4.2): write a checkpoint back into the workspace. */
  restoreCheckpoint(checkpointId: string): Promise<CheckpointRestoreResult>;
  /** Detect user edits to todo.md (Spec §4.2 plan-review channel). */
  probeTodoEdits(): Promise<UserEditProbe>;
  /** Fresh todo manager for this run (runtime-managed instances). */
  newTodoManager(): TodoManager;
  /** Fresh checkpoint manager for this run. */
  newCheckpointManager(): CheckpointManager;
  /** The run's journal (touched paths — feed to checkpoint candidates). */
  readonly journal: WorkspaceJournal;
  /** The console-free logger (drain into the host sink). */
  readonly logger: ExecutorLogger;
}

/**
 * Compose an executor from caller wiring.
 *
 * @param input - mandatory ports plus optional capability seams (see
 *   {@link ExecutorDepsInput}); the optional seams default FAIL-CLOSED.
 * @returns the facade documented on {@link Executor}.
 *
 * @example
 * ```ts
 * const executor = createExecutor({
 *   runId, workspaceRoot, principal,
 *   registry, gate, gateway, artifacts, checkpoints, approvals, fs,
 *   clock: () => new Date().toISOString(),
 *   events: ledgerEventsAdapter,      // runtime-implemented ExecutorEvents
 *   commands: policyCheckedRunner,    // ⚠️ required for command checks
 *   grader: gatewayGrader,            // ⚠️ required for custom checks
 * });
 * const result = await executor.runPlan(plan, { replan });
 * ```
 */
export function createExecutor(input: ExecutorDepsInput): Executor {
  const deps = resolveExecutorDeps(input);
  const logger = deps.log as ExecutorLogger;

  const checkpointIo = (): CheckpointIo => ({
    fs: deps.fs,
    checkpoints: deps.checkpoints,
    artifacts: deps.artifacts,
    events: deps.events,
    clock: deps.clock,
    config: deps.config,
    journalPaths: () => deps.journal.list(),
  });

  return {
    deps,
    journal: deps.journal,
    logger,
    runPlan: (plan, hooks) => runPlan(plan, deps, hooks),
    executeOneStep: (step, attempt, ctx) => executeOneStep(step, attempt, deps, ctx),
    restoreCheckpoint: async (checkpointId) =>
      new CheckpointManager({
        runId: deps.runId,
        workspaceRoot: deps.workspaceRoot,
        newId: deps.newCheckpointId,
      }).restore(checkpointId, checkpointIo()),
    probeTodoEdits: () => new TodoManager(deps.runId, deps.workspaceRoot).readUserEdits({
      fs: deps.fs,
      events: deps.events,
      clock: deps.clock,
    }),
    newTodoManager: () => new TodoManager(deps.runId, deps.workspaceRoot),
    newCheckpointManager: () =>
      new CheckpointManager({
        runId: deps.runId,
        workspaceRoot: deps.workspaceRoot,
        newId: deps.newCheckpointId,
      }),
  };
}
