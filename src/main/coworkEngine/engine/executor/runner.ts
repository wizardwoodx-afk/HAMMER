// The step scheduler — Spec §3.1's runPlan loop, hardened for production.
/**
 * {@link runPlan} is the harness while-loop engine: perceive (recompute the
 * ready set from the DAG), act (dispatch up to `maxParallel` steps
 * concurrently — the LLMCompiler execution model), decide (retry failed
 * attempts, then reflection-driven replan; the anti-thrash guard caps
 * replans at {@link ExecutorConfig.maxReplans}).
 *
 * Invariants the loop maintains:
 *
 * - **Determinism**: ready steps are sorted (numeric-aware id order) so the
 *   same plan dispatches in the same order on every machine; events are
 *   awaited one-by-one, never fire-and-forgotten.
 * - **Plan ownership**: the runner owns the working plan copy. Steps are
 *   patched immutably per outcome; a replan hook returns a NEW plan (already
 *   validated by the runtime), which resets the staleness counter.
 * - **Retry policy** (`./retry`): a failed attempt with budget left goes
 *   back to `pending` with `attempts` incremented (redispatched next
 *   iteration, after a deterministic backoff); a spent budget triggers the
 *   replan hook with a reflection trigger; a `null` new plan fails the run.
 * - **Aborts** propagate as `AbortError` after in-flight steps settle —
 *   every event each step managed to emit is already in the ledger, and
 *   resume rebuilds state via `./projection`.
 * - **Staleness** (Spec §6.6): once `executedSincePlan` crosses
 *   {@link ExecutorConfig.stalePlanAfterSteps}, the `onMaybeStale` hook is
 *   consulted once per crossing — the RUNTIME decides whether to replan
 *   (it may return a fresh plan, which the runner adopts and counts against
 *   the replan budget).
 *
 * Resumed runs pass `hooks.initialResults` (step results rebuilt from
 * `resultRef` artifacts by the runtime) so `$ref` binding works across a
 * restart; non-terminal step statuses in the incoming plan are normalized to
 * `pending` (only events survive a crash — a step that never emitted
 * `step.outcome` never finished).
 */

import { checkAbort, mapWithConcurrency, sleep } from "../shared/async";
import { stableStringify } from "../shared/json";
import type { Plan, PlanStep, StepStatus } from "../shared/plan";
import { computeReadySteps } from "../shared/plan";
import { retryDelayMs, shouldRetry } from "./retry";
import { executeOneStep, type StepRunContext } from "./step";
import { CheckpointManager } from "./checkpoints";
import { TodoManager, type TodoIo } from "./todo";
import type {
  ExecutorDeps,
  ReplanTrigger,
  RunResult,
  RunStatusString,
  StepOutcome,
  StepResultValue,
} from "./types";

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/** Runtime-controlled behaviors of the scheduler loop. */
export interface RunPlanHooks {
  /**
   * Produce a replacement plan for a failed/stale run (reflection-driven
   * replan, Spec §6.6). The returned plan must already be validated — the
   * runner re-checks structural invariants via {@link validateReplacementPlan}
   * and adopts it. Returning `null` fails the run.
   */
  replan: (trigger: ReplanTrigger) => Promise<Plan | null>;
  /** Optional run-status notifications (`executing` / `planning`). */
  onStatus?: (status: RunStatusString) => void;
  /**
   * Per-batch completion notification (trace console, progress UI): the
   * outcomes of the batch that just settled plus the freshness counter.
   * Purely observational — return values are ignored.
   */
  onBatchComplete?: (info: BatchInfo) => void;
  /**
   * Staleness consultation (Spec §6.6 "plan is stale"): called once when the
   * executed-since-plan counter crosses the threshold. The runtime decides —
   * return a new Plan to adopt it (counted against the replan budget), or
   * null/undefined to keep executing.
   */
  onMaybeStale?: (info: { executedSincePlan: number; plan: Plan }) => Promise<Plan | null> | Plan | null | void;
  /** Cooperative cancellation; aborts propagate after in-flight steps settle. */
  signal?: AbortSignal;
  /** Step results rebuilt from the event log on resume ($ref binding source). */
  initialResults?: ReadonlyMap<string, StepResultValue>;
}

/** Observational snapshot handed to {@link RunPlanHooks.onBatchComplete}. */
export interface BatchInfo {
  /** Outcomes of the batch that just settled, in dispatch order. */
  outcomes: StepOutcome[];
  /** The plan AFTER applying the outcomes (statuses/ attempts updated). */
  plan: Plan;
  /** Steps executed since the current plan was adopted (staleness counter). */
  executedSincePlan: number;
  /** Status counts over the whole plan (see {@link planHealth}). */
  health: PlanHealth;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Execute a plan to completion, failure, or abort.
 *
 * @param plan - the validated starting plan (non-terminal statuses are
 *   normalized to `pending`; terminal statuses from a resumed run are kept).
 * @param deps - resolved executor dependencies.
 * @param hooks - replan/status/staleness/abort hooks (see {@link RunPlanHooks}).
 * @returns the run result; `kind: "complete"` when every step reached
 *   done/skipped, `kind: "failed"` with `failedStepIds` otherwise.
 * @throws {AbortError} when `hooks.signal` fired — after pending emits flush.
 */
export async function runPlan(plan: Plan, deps: ExecutorDeps, hooks: RunPlanHooks): Promise<RunResult> {
  let workingPlan = normalizeEntryPlan(plan);
  const results = new Map<string, StepResultValue>(hooks.initialResults ?? []);
  const todo = new TodoManager(deps.runId, deps.workspaceRoot);
  const checkpoints = new CheckpointManager({
    runId: deps.runId,
    workspaceRoot: deps.workspaceRoot,
    newId: deps.newCheckpointId,
  });
  const ctx: StepRunContext = { results, todo, checkpoints, signal: hooks.signal };

  const outcomes: StepOutcome[] = [];
  let replansUsed = 0;
  let executedSteps = 0;
  let executedSincePlan = 0;
  let staleNotified = false;

  // The initial render (planner trigger) only when the file does not exist —
  // a resume keeps the user's possibly-edited checklist as the baseline.
  await todo.ensureRendered(workingPlan, todoIoFor(deps));
  hooks.onStatus?.("executing");

  for (;;) {
    checkAbort(hooks.signal, "runPlan loop head");

    // -- Perceive: the ready set (deterministic order) ----------------------
    const ready = sortedReadySteps(workingPlan);
    await deps.events["step.ready"]({ stepIds: ready.map((s) => s.id) });

    if (ready.length === 0) {
      const failedSteps = workingPlan.steps.filter((s) => s.status === "failed");
      const pendingSteps = workingPlan.steps.filter((s) => s.status === "pending");

      if (failedSteps.length === 0 && pendingSteps.length === 0) {
        return {
          kind: "complete",
          plan: workingPlan,
          outcomes,
          replansUsed,
          executedSteps,
        };
      }

      if (failedSteps.length > 0) {
        // Loop-top replan (Spec §3.1): no runnable work and failures remain.
        if (replansUsed >= deps.config.maxReplans) {
          return failedResult(workingPlan, outcomes, replansUsed, executedSteps,
            `replan budget exhausted (${deps.config.maxReplans}) with failed steps remaining`);
        }
        const replacement = await invokeReplan(hooks, failureTriggerFor(workingPlan, outcomes, failedSteps));
        if (replacement === null) {
          /* No replanner plan (hook unavailable or its model call failed):
           * deterministic fallback — reset the failed steps to pending and
           * retry them under the same replan budget instead of hard-failing
           * the whole run on the first null. */
          if (replansUsed >= deps.config.maxReplans) {
            return failedResult(workingPlan, outcomes, replansUsed, executedSteps,
              "replanner returned no plan while failures remained");
          }
          replansUsed += 1;
          for (const s of failedSteps) {
            workingPlan = withStepPatch(workingPlan, s.id, { status: "pending" });
          }
          continue;
        }
        const guarded = guardReplacement(replacement, workingPlan, replansUsed, deps.config.maxReplans);
        if (!guarded.ok) {
          return failedResult(workingPlan, outcomes, guarded.replansUsed, executedSteps, guarded.reason);
        }
        replansUsed = guarded.replansUsed;
        workingPlan = guarded.plan;
        await adoptPlan(workingPlan, todo, deps, () => { executedSincePlan = 0; staleNotified = false; });
        continue;
      }

      // Pending steps with unsatisfiable dependencies (a dep is stuck in a
      // non-terminal status, or the DAG is malformed). Defensive: validated
      // plans cannot reach this state, but a bad replan hook can.
      return failedResult(workingPlan, outcomes, replansUsed, executedSteps,
        `deadlock: ${pendingSteps.map((s) => s.id).join(", ")} pending but not ready (non-terminal or missing dependencies)`,
        pendingSteps.map((s) => s.id));
    }

    // -- Act: dispatch the batch --------------------------------------------
    const batch = ready.slice(0, deps.config.maxParallel);
    for (const step of batch) {
      workingPlan = withStepPatch(workingPlan, step.id, { status: "running" });
    }

    // Retried steps back off deterministically before redispatch (the batch
    // contains a retry when any member has attempts > 0).
    const maxPriorAttempts = Math.max(0, ...batch.map((s) => s.attempts));
    if (maxPriorAttempts > 0) {
      await sleep(retryDelayMs(maxPriorAttempts + 1), hooks.signal);
    }

    const batchOutcomes = await mapWithConcurrency(
      batch,
      deps.config.maxParallel,
      (step) => executeOneStep(step, step.attempts + 1, deps, ctx),
      { signal: hooks.signal },
    );

    // -- Decide: apply outcomes, plan retries, trigger replans --------------
    let replanTrigger: ReplanTrigger | null = null;
    for (const outcome of batchOutcomes) {
      outcomes.push(outcome);
      executedSteps += 1;
      executedSincePlan += 1;
      workingPlan = applyOutcomeToPlan(workingPlan, outcome);

      if (outcome.status !== "failed") continue;

      const stepNow = stepById(workingPlan, outcome.stepId);
      if (!stepNow) continue;
      const decision = shouldRetry(stepNow, outcome, deps.config.maxStepAttempts);

      if (decision.action === "retry") {
        await deps.events["step.retry_planned"]({
          stepId: outcome.stepId,
          nextAttempt: decision.nextAttempt,
          reason: decision.reason,
        });
        // Back to pending: the next loop iteration re-derives readiness.
        workingPlan = withStepPatch(workingPlan, outcome.stepId, { status: "pending" });
      } else if (decision.action === "replan") {
        replanTrigger = decision.trigger;
        break; // Spec §3.1: stop processing the batch, replan now.
      }
    }

    hooks.onBatchComplete?.({
      outcomes: batchOutcomes,
      plan: workingPlan,
      executedSincePlan,
      health: planHealth(workingPlan),
    });

    // -- Staleness consultation (Spec §6.6) ---------------------------------
    if (
      !staleNotified &&
      executedSincePlan >= deps.config.stalePlanAfterSteps &&
      hooks.onMaybeStale
    ) {
      staleNotified = true;
      const replacement = await hooks.onMaybeStale({ executedSincePlan, plan: workingPlan });
      if (replacement) {
        const guarded = guardReplacement(replacement, workingPlan, replansUsed, deps.config.maxReplans);
        if (!guarded.ok) {
          return failedResult(workingPlan, outcomes, guarded.replansUsed, executedSteps, guarded.reason);
        }
        replansUsed = guarded.replansUsed;
        workingPlan = guarded.plan;
        await adoptPlan(workingPlan, todo, deps, () => { executedSincePlan = 0; staleNotified = false; });
        continue;
      }
    }

    if (replanTrigger) {
      if (replansUsed >= deps.config.maxReplans) {
        return failedResult(workingPlan, outcomes, replansUsed, executedSteps,
          `replan budget exhausted (${deps.config.maxReplans}) after step failure`);
      }
      const replacement = await invokeReplan(hooks, replanTrigger);
      if (replacement === null) {
        /* Same fallback as the loop-top path: reset failed steps to pending
         * within the replan budget rather than failing the run outright. */
        if (replansUsed >= deps.config.maxReplans) {
          return failedResult(workingPlan, outcomes, replansUsed, executedSteps,
            `replanner returned no plan for trigger "${formatReplanTrigger(replanTrigger)}"`);
        }
        replansUsed += 1;
        for (const s of workingPlan.steps) {
          if (s.status === "failed") {
            workingPlan = withStepPatch(workingPlan, s.id, { status: "pending" });
          }
        }
        continue;
      }
      const guarded = guardReplacement(replacement, workingPlan, replansUsed, deps.config.maxReplans);
      if (!guarded.ok) {
        return failedResult(workingPlan, outcomes, guarded.replansUsed, executedSteps, guarded.reason);
      }
      replansUsed = guarded.replansUsed;
      workingPlan = guarded.plan;
      await adoptPlan(workingPlan, todo, deps, () => { executedSincePlan = 0; staleNotified = false; });
    }
  }
}

// ---------------------------------------------------------------------------
// Plan patching (immutable)
// ---------------------------------------------------------------------------

/** Patch fields onto one step, returning a new plan object. */
export function withStepPatch(
  plan: Plan,
  stepId: string,
  patch: Partial<Pick<PlanStep, "status" | "attempts" | "resultRef">>,
): Plan {
  return {
    ...plan,
    steps: plan.steps.map((step) =>
      step.id === stepId
        ? {
            ...step,
            ...(patch.status !== undefined ? { status: patch.status } : {}),
            ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
            ...(patch.resultRef !== undefined ? { resultRef: patch.resultRef } : {}),
          }
        : step,
    ),
  };
}

/** Look up a step by id (null when absent — replans may have removed it). */
export function stepById(plan: Plan, stepId: string): PlanStep | null {
  return plan.steps.find((s) => s.id === stepId) ?? null;
}

/**
 * Apply a step outcome to the working plan: terminal status, attempt count,
 * and the result ref for done steps (the ReWOO pointer, Spec §3.1).
 */
function applyOutcomeToPlan(plan: Plan, outcome: StepOutcome): Plan {
  return withStepPatch(plan, outcome.stepId, {
    status: outcome.status,
    attempts: outcome.attempts,
    ...(outcome.status === "done" && outcome.resultRef !== undefined
      ? { resultRef: outcome.resultRef }
      : {}),
  });
}

/**
 * Normalize a plan entering `runPlan`: statuses that cannot survive a
 * process boundary (`ready`, `running`) reset to `pending` — resume truth
 * is the event log, and a step without a recorded `step.outcome` never
 * finished (Spec §5.3 U3 durable execution).
 */
function normalizeEntryPlan(plan: Plan): Plan {
  const needsReset = plan.steps.some((s) => s.status === "ready" || s.status === "running");
  if (!needsReset) return plan;
  const resetStatus: StepStatus = "pending";
  return {
    ...plan,
    steps: plan.steps.map((step) =>
      step.status === "ready" || step.status === "running"
        ? { ...step, status: resetStatus }
        : step,
    ),
  };
}

// ---------------------------------------------------------------------------
// Scheduling helpers
// ---------------------------------------------------------------------------

/**
 * The ready set in deterministic dispatch order: numeric-aware id sort
 * (`s2` before `s10`), lexicographic fallback for non-canonical ids.
 */
function sortedReadySteps(plan: Plan): PlanStep[] {
  return [...computeReadySteps(plan)].sort((a, b) => compareStepIds(a.id, b.id));
}

/** Numeric-aware id comparison for deterministic, human-natural ordering. */
function compareStepIds(a: string, b: string): number {
  const na = trailingNumber(a);
  const nb = trailingNumber(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Trailing integer of an id like `s12` → 12; null when none. */
function trailingNumber(id: string): number | null {
  const match = /^.*?(\d+)$/.exec(id);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Replan plumbing
// ---------------------------------------------------------------------------

/**
 * Invoke the replan hook with status notifications. Returns the new plan or
 * null; the caller enforces the replan budget (counted per invocation).
 */
async function invokeReplan(hooks: RunPlanHooks, trigger: ReplanTrigger): Promise<Plan | null> {
  hooks.onStatus?.("planning");
  try {
    return await hooks.replan(trigger);
  } finally {
    hooks.onStatus?.("executing");
  }
}

/**
 * Adopt a replanned plan: re-render todo.md (planner trigger — the diff is
 * the UI's replan review, Spec §6.6 "deltas are event-sourced and diffable")
 * and reset the freshness counters through the supplied callback.
 */
async function adoptPlan(
  plan: Plan,
  todo: TodoManager,
  deps: ExecutorDeps,
  resetFreshness: () => void,
): Promise<void> {
  resetFreshness();
  await todo.writeFromPlan(plan, todoIoFor(deps), "planner");
}

// ---------------------------------------------------------------------------
// Plan analysis, replacement guards & replan review
// ---------------------------------------------------------------------------

/** Status counts over a plan — the progress bar and replan context numbers. */
export interface PlanHealth {
  total: number;
  pending: number;
  running: number;
  done: number;
  failed: number;
  skipped: number;
  awaitingApproval: number;
  /** True when every step reached a terminal status. */
  settled: boolean;
}

/**
 * Count step statuses across a plan. Cheap (single pass), deterministic,
 * used by {@link RunPlanHooks.onBatchComplete} and by the replan triggers so
 * the replanner sees the whole board, not just the failure.
 *
 * @param plan - any plan revision.
 */
export function planHealth(plan: Plan): PlanHealth {
  const health: PlanHealth = {
    total: plan.steps.length,
    pending: 0,
    running: 0,
    done: 0,
    failed: 0,
    skipped: 0,
    awaitingApproval: 0,
    settled: false,
  };
  for (const step of plan.steps) {
    switch (step.status) {
      case "pending":
      case "ready":
        health.pending += 1;
        break;
      case "running":
        health.running += 1;
        break;
      case "done":
        health.done += 1;
        break;
      case "failed":
        health.failed += 1;
        break;
      case "skipped":
        health.skipped += 1;
        break;
      case "awaiting_approval":
        health.awaitingApproval += 1;
        break;
      default:
        break;
    }
  }
  health.settled = health.done + health.failed + health.skipped === health.total;
  return health;
}

/**
 * Structural guard for plans coming out of the replan hook (the hook is
 * runtime/model code — its output is untrusted by the same rule as tool
 * args). Checks: unique step ids, known statuses, non-negative attempts,
 * `dependsOn` referencing existing steps (missing deps would deadlock the
 * next loop), and a strictly increasing revision.
 *
 * @param candidate - the replacement plan from the hook.
 * @param previous - the plan being replaced.
 * @param replansUsed - replans consumed before this one.
 * @param maxReplans - the budget (the adoption counts as one replan).
 * @returns `{ ok: true, plan, replansUsed }` when adoptable, else a reason.
 */
export function guardReplacement(
  candidate: Plan,
  previous: Plan,
  replansUsed: number,
  maxReplans: number,
): { ok: true; plan: Plan; replansUsed: number } | { ok: false; reason: string; replansUsed: number } {
  if (replansUsed >= maxReplans) {
    return { ok: false, reason: `replan budget exhausted (${maxReplans})`, replansUsed };
  }
  const structural = validateReplacementPlan(candidate);
  if (!structural.ok) return { ok: false, reason: structural.reason, replansUsed };
  if (candidate.revision <= previous.revision) {
    return {
      ok: false,
      reason: `replacement revision ${candidate.revision} must exceed current ${previous.revision}`,
      replansUsed,
    };
  }
  return { ok: true, plan: candidate, replansUsed: replansUsed + 1 };
}

/**
 * Structural validation of a plan (the executor-side subset of the planner's
 * full validator — enough to guarantee the scheduler cannot wedge on it).
 *
 * @param plan - the plan to check.
 * @returns ok, or the first structural problem found.
 */
export function validateReplacementPlan(plan: Plan): { ok: true } | { ok: false; reason: string } {
  if (!Array.isArray(plan.steps)) return { ok: false, reason: "steps is not an array" };
  const ids = new Set<string>();
  for (const step of plan.steps) {
    if (ids.has(step.id)) return { ok: false, reason: `duplicate step id "${step.id}"` };
    ids.add(step.id);
    const validStatuses: ReadonlySet<string> = new Set([
      "pending", "ready", "running", "done", "failed", "skipped", "awaiting_approval",
    ]);
    if (!validStatuses.has(step.status)) {
      return { ok: false, reason: `step ${step.id} has unknown status "${step.status}"` };
    }
    if (!Number.isInteger(step.attempts) || step.attempts < 0) {
      return { ok: false, reason: `step ${step.id} has invalid attempts ${step.attempts}` };
    }
    if (step.action.length === 0) {
      return { ok: false, reason: `step ${step.id} has an empty action` };
    }
  }
  for (const step of plan.steps) {
    for (const dep of step.dependsOn) {
      if (!ids.has(dep)) return { ok: false, reason: `step ${step.id} depends on unknown step "${dep}"` };
    }
  }
  return { ok: true };
}

/** Structural diff between two plan revisions (the replan review payload). */
export interface PlanDiff {
  /** Steps present only in `after`. */
  added: PlanStep[];
  /** Steps present only in `before`, with their last known state. */
  removed: PlanStep[];
  /** Steps present in both whose fields changed (before → after). */
  changed: Array<{ stepId: string; before: PlanStep; after: PlanStep; fields: string[] }>;
  /** Revision movement. */
  revisionFrom: number;
  revisionTo: number;
}

/**
 * Diff two plan revisions for the replan review UI (Spec §6.6: "deltas are
 * event-sourced and diffable in the UI"). Field-level change detection is
 * shallow-by-key via `stableStringify` comparison of each top-level field —
 * deterministic and cheap for plan-sized objects.
 *
 * @param before - the previous revision.
 * @param after - the new revision.
 */
export function planDiff(before: Plan, after: Plan): PlanDiff {
  const beforeById = new Map(before.steps.map((s) => [s.id, s] as const));
  const afterById = new Map(after.steps.map((s) => [s.id, s] as const));
  const diff: PlanDiff = { added: [], removed: [], changed: [], revisionFrom: before.revision, revisionTo: after.revision };

  for (const step of after.steps) {
    if (!beforeById.has(step.id)) diff.added.push(step);
  }
  for (const step of before.steps) {
    if (!afterById.has(step.id)) diff.removed.push(step);
  }
  for (const step of after.steps) {
    const prior = beforeById.get(step.id);
    if (!prior) continue;
    const fields: string[] = [];
    const keys = new Set([...Object.keys(prior), ...Object.keys(step)]);
    for (const key of keys) {
      // SAFETY: PlanStep is a JSON object; indexing both sides through the
      // record view compares the SAME key on structurally-identical shapes.
      const beforeField = (prior as unknown as Record<string, unknown>)[key];
      const afterField = (step as unknown as Record<string, unknown>)[key];
      if (stableStringify(beforeField) !== stableStringify(afterField)) {
        fields.push(key);
      }
    }
    if (fields.length > 0) {
      diff.changed.push({ stepId: step.id, before: prior, after: step, fields: [...fields].sort() });
    }
  }
  return diff;
}

/**
 * One-line deterministic summary of a replan trigger — used in run-failure
 * reasons and trace consoles (the structured trigger goes to the replanner).
 *
 * @param trigger - the trigger to render.
 */
export function formatReplanTrigger(trigger: ReplanTrigger): string {
  switch (trigger.kind) {
    case "check_failed":
      return `check_failed on ${trigger.stepId} (attempt ${trigger.attempts}, checks: ${trigger.failedCheckIds.join(",") || "-"})`;
    case "tool_failed":
      return `tool_failed on ${trigger.stepId} (attempt ${trigger.attempts})`;
    case "stale_plan":
      return `stale_plan after ${trigger.executedSincePlan} steps`;
    case "user_input":
      return `user_input: ${trigger.note.slice(0, 80)}`;
    case "outer_verifier":
      return `outer_verifier: ${trigger.notes.slice(0, 80)}`;
    case "budget":
      return `budget: ${trigger.summary.slice(0, 80)}`;
    case "manual":
      return `manual: ${trigger.note.slice(0, 80)}`;
    default:
      return assertNeverTrigger(trigger);
  }
}

/** Exhaustiveness guard for {@link formatReplanTrigger}. */
function assertNeverTrigger(trigger: never): string {
  return `unknown trigger kind: ${String(trigger)}`;
}

/**
 * Build the replan trigger for the loop-top path (no ready work, failures
 * remain). Reconstructs the failure class from the step's LAST recorded
 * outcome so the replanner gets `check_failed` vs `tool_failed` correctly;
 * falls back to a generic tool trigger when no outcome survived.
 */
function failureTriggerFor(plan: Plan, outcomes: ReadonlyArray<StepOutcome>, failedSteps: PlanStep[]): ReplanTrigger {
  const primary = failedSteps[0] ?? null;
  if (!primary) {
    return { kind: "manual", note: "failures recorded but no failed step found in the plan" };
  }
  let lastOutcome: StepOutcome | null = null;
  for (const outcome of outcomes) {
    if (outcome.stepId === primary.id && outcome.status === "failed") lastOutcome = outcome;
  }
  if (lastOutcome) {
    const decision = shouldRetry(primary, lastOutcome, Number.MAX_SAFE_INTEGER);
    if (decision.action === "replan") return decision.trigger;
  }
  return {
    kind: "tool_failed",
    stepId: primary.id,
    attempts: primary.attempts,
    error: `step failed with no ready work remaining (health: ${JSON.stringify(planHealth(plan))})`,
    reflection: `Steps failed and no ready work remains: ${failedSteps.map((s) => s.id).join(", ")}.`,
  };
}

/** Assemble the failed RunResult. */
function failedResult(
  plan: Plan,
  outcomes: StepOutcome[],
  replansUsed: number,
  executedSteps: number,
  reason: string,
  failedStepIds?: string[],
): RunResult {
  const failed = failedStepIds ?? plan.steps.filter((s) => s.status === "failed").map((s) => s.id);
  return { kind: "failed", plan, outcomes, replansUsed, executedSteps, failedStepIds: failed, reason };
}

/**
 * One-line batch digest for trace consoles and `onStatus` annotations:
 * `batch: s1 ✓(120ms), s2 ✗(exit 1, retrying), s3 ⊘(denied)`.
 *
 * @param outcomes - the batch outcomes in dispatch order.
 * @returns compact single-line summary.
 */
export function batchSummaryLine(outcomes: ReadonlyArray<StepOutcome>): string {
  if (outcomes.length === 0) return "batch: (empty)";
  const parts = outcomes.map((outcome) => {
    const duration = outcome.durationMs !== undefined ? `(${outcome.durationMs}ms)` : "";
    switch (outcome.status) {
      case "done":
        return `${outcome.stepId} ✓${duration}`;
      case "skipped":
        return `${outcome.stepId} ⊘${duration}`;
      case "failed":
        return `${outcome.stepId} ✗${duration}`;
      default:
        return `${outcome.stepId} ?`;
    }
  });
  return `batch: ${parts.join(", ")}`;
}

/** Todo IO bundle assembled from executor deps. */
function todoIoFor(deps: ExecutorDeps): TodoIo {
  return { fs: deps.fs, events: deps.events, clock: deps.clock };
}
