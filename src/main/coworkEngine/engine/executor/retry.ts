// Retry & replan policy — pure decision logic over step outcomes (Spec §6.6).
/**
 * When a step attempt fails, the scheduler must choose between three moves:
 *
 * 1. **RETRY** — same step, next attempt. Cheap, keeps the plan stable.
 *    Allowed while `attempts < maxStepAttempts` (default 2 — "a step fails
 *    its checks twice" is the replan trigger in the spec) AND the failure
 *    looks retryable (a permission denial will not heal by trying again).
 * 2. **REPLAN** — reflection-driven plan delta (Spec §6.6). Required once
 *    the attempt budget is spent: retrying the same action with the same
 *    args and the same context is the definition of thrash.
 * 3. **STOP** — the outcome is terminal (done/skipped) or the run is
 *    aborting; the scheduler just records it.
 *
 * This module is PURE: no IO, no events, no clocks. The runner performs the
 * side effects (`step.retry_planned` emission, hook invocation) based on the
 * decision returned here, which keeps the policy exhaustively testable.
 */

import type { PlanStep } from "../shared/plan";
import { assertNever } from "../shared/errors";
import type { ReplanTrigger, StepOutcome } from "./types";

// ---------------------------------------------------------------------------
// Decision type
// ---------------------------------------------------------------------------

/** The scheduler's move after a failed step attempt. */
export type RetryDecision =
  | { action: "retry"; nextAttempt: number; reason: string }
  | { action: "replan"; trigger: ReplanTrigger; reason: string }
  | { action: "stop"; reason: string };

/** What kind of failure an outcome represents (drives the replan trigger). */
export type FailureClass =
  | "check" // the tool ran, acceptance criteria missed
  | "tool" // the tool/gateway call itself failed
  | "binding" // a $ref could not be bound (Spec §6.5)
  | "permission" // the gate denied the call
  | "unknown"; // no error payload to classify

/**
 * Classify a failed outcome by its error shape.
 *
 * The classification is STRING-PREFIX based — the outcome contract carries
 * human-readable errors, not structured codes — so the prefixes below are a
 * STABLE CONTRACT with `step.ts`'s error renderers:
 *
 * | Prefix | Source |
 * |--------|--------|
 * | `permission denied:` | gate denial (finishSkipped path) |
 * | `unbound` / `Unbound` | BindingError from `resolveArgs` |
 * | `strict check(s) failed:` | strict check verdict |
 * | `tool.<name>.threw:` / `gateway.` / `args.invalid` | tool + gateway failures |
 *
 * `failedCheckIds` on the outcome is authoritative when present (it can only
 * come from the check verdict path).
 *
 * @param outcome - the failed outcome.
 * @returns the failure class ("unknown" when unclassifiable).
 */
export function classifyFailure(outcome: StepOutcome): FailureClass {
  if (outcome.failedCheckIds !== undefined && outcome.failedCheckIds.length > 0) return "check";
  const error = (outcome.error ?? "").toLowerCase();
  if (error.startsWith("permission denied")) return "permission";
  if (error.startsWith("unbound")) return "binding";
  if (error.startsWith("strict check")) return "check";
  if (error.length === 0) return "unknown";
  return "tool";
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

/**
 * Decide the next move after a step attempt outcome.
 *
 * Policy table (Spec §6.6 "a step fails its checks twice" + F4 gate):
 *
 * | Condition | Decision |
 * |-----------|----------|
 * | outcome is `done` or `skipped` | `stop` — nothing to react to |
 * | error is a hard non-retryable (denied / unknown tool / unbound ref) | `replan` (or `stop` when attempts remain but the error cannot heal — the replanner needs to change the PLAN) |
 * | failed and `attempts < maxStepAttempts` | `retry` with `nextAttempt = attempts + 1` |
 * | failed and attempt budget spent | `replan` with a reflection-style trigger carrying the failure context |
 *
 * `attempts` is taken from the OUTCOME (authoritative for the attempt that
 * just ran), not the plan step — the runner applies it back to the plan.
 *
 * @param step - the step that was attempted (context for the trigger).
 * @param outcome - the attempt's outcome.
 * @param maxStepAttempts - attempt budget (default 2; pass `config.maxStepAttempts`).
 * @returns the decision; never throws.
 *
 * @example
 * ```ts
 * shouldRetry(step, { stepId: "s3", status: "failed", attempts: 1, error: "exit 1" }, 2);
 * // → { action: "retry", nextAttempt: 2, reason: "…" }
 * ```
 */
export function shouldRetry(
  step: PlanStep,
  outcome: StepOutcome,
  maxStepAttempts = 2,
): RetryDecision {
  if (outcome.status !== "failed") {
    return { action: "stop", reason: `outcome is ${outcome.status}; nothing to retry` };
  }

  const error = outcome.error ?? "unknown failure";
  const attempts = Math.max(1, outcome.attempts);
  const failureClass = classifyFailure(outcome);

  // Hard failures: retrying the same args cannot succeed — go straight to
  // replan so the plan changes (the anti-thrash rule applied early).
  if (failureClass === "permission" || failureClass === "binding") {
    return {
      action: "replan",
      reason: `non-retryable failure (${failureClass}): ${error}`,
      trigger: {
        kind: "tool_failed",
        stepId: step.id,
        attempts,
        error,
        reflection: buildReflection(step, error, attempts, failureClass),
      },
    };
  }

  if (attempts < maxStepAttempts) {
    return {
      action: "retry",
      nextAttempt: attempts + 1,
      reason: `attempt ${attempts} failed (${failureClass}; ${oneLine(error)}); ${maxStepAttempts - attempts} attempt(s) remain`,
    };
  }

  return {
    action: "replan",
    reason: `attempt budget spent (${attempts}/${maxStepAttempts}): ${oneLine(error)}`,
    trigger: buildReplanTrigger(step, outcome, attempts, failureClass),
  };
}

/**
 * Build the replan trigger for a spent attempt budget, choosing the
 * `check_failed` vs `tool_failed` kind by failure class (Spec §6.6 trigger
 * vocabulary) so the replanner's prompt carries the right context.
 */
function buildReplanTrigger(
  step: PlanStep,
  outcome: StepOutcome,
  attempts: number,
  failureClass: FailureClass,
): ReplanTrigger {
  if (failureClass === "check") {
    return {
      kind: "check_failed",
      stepId: step.id,
      failedCheckIds: outcome.failedCheckIds ?? [],
      attempts,
      reflection: buildReflection(step, outcome.error ?? "strict check failure", attempts, failureClass),
    };
  }
  return {
    kind: "tool_failed",
    stepId: step.id,
    attempts,
    error: outcome.error ?? "unknown failure",
    reflection: buildReflection(step, outcome.error ?? "unknown failure", attempts, failureClass),
  };
}

/**
 * Build the reflection text attached to replan triggers (Spec §6.6): what
 * failed, on which attempt, and an explicit instruction to change the PLAN,
 * not just the retry. The replanner model receives this verbatim.
 *
 * @param step - the failed step.
 * @param error - the failure message.
 * @param attempts - attempts consumed.
 * @param failureClass - the classified failure kind (adds targeted advice:
 *   check failures point at the criteria, binding failures at the producer).
 * @returns reflection paragraph.
 */
export function buildReflection(
  step: PlanStep,
  error: string,
  attempts: number,
  failureClass: FailureClass = "tool",
): string {
  const checks = step.checks.length
    ? step.checks.map((c) => `${c.id}[${c.kind}${c.strict ? "" : "?adv"}]`).join(", ")
    : "none";
  const classAdvice: Record<FailureClass, string> = {
    check: "The tool ran but acceptance criteria missed — inspect the check details above; fix the args or the step, and consider a verification step before it.",
    tool: "The tool invocation itself failed — check the error above; consider a different tool, fixed args, or a preparatory step.",
    binding: "A $ref could not be bound — the producing step did not yield the referenced path (Spec §6.5). Fix the producer or the reference.",
    permission: "The permission gate denied this action — plan a lower-risk alternative or drop the step; do not re-request blindly.",
    unknown: "The failure carried no diagnostic — treat the step as unproven and replace or instrument it.",
  };
  return [
    `Step ${step.id} ("${step.title}", action ${step.action}) failed ${attempts} attempt(s).`,
    `Failure: ${oneLine(error)}.`,
    `Acceptance checks on the step: ${checks}.`,
    classAdvice[failureClass],
    "Change the plan — adjust args, add a preparatory step, or remove this step if it is wrong. Re-running the identical step is not an option.",
  ].join(" ");
}

/**
 * Deterministic delay before a retry attempt (ms).
 *
 * Exponential with a hard cap, NO jitter: retry timing is part of the run's
 * observable behavior, and `shared/async.backoffDelay`'s jitter would make
 * replays diverge (CONVENTIONS §4 determinism). Schedule: 250ms, 500ms, 1s…
 * capped at 4s.
 *
 * @param nextAttempt - the attempt about to run (2 → first delay).
 * @returns delay in milliseconds.
 */
export function retryDelayMs(nextAttempt: number): number {
  const base = 250;
  const cap = 4_000;
  const exp = base * 2 ** Math.max(0, nextAttempt - 2);
  return Math.min(cap, exp);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Human-readable explanation of the policy decision — surfaced in trace
 * consoles and the `step.retry_planned` event reason when the runner wants
 * the full rationale (the one-line `reason` is the compact form).
 *
 * @param decision - a decision from {@link shouldRetry}.
 * @returns multi-line explanation with the policy rule that fired.
 */
export function explainDecision(decision: RetryDecision): string {
  switch (decision.action) {
    case "retry":
      return [
        `RETRY: next attempt ${decision.nextAttempt}.`,
        `Rule: failed attempt with remaining budget (Spec §6.6: a step fails twice before replanning).`,
        `Reason: ${decision.reason}`,
        `Backoff: ${retryDelayMs(decision.nextAttempt)}ms deterministic (no jitter — replay-safe).`,
      ].join("\n");
    case "replan":
      return [
        `REPLAN: trigger kind "${decision.trigger.kind}".`,
        `Rule: attempt budget spent or non-retryable failure (Spec §6.6 anti-thrash).`,
        `Reason: ${decision.reason}`,
        `Context: ${oneLine(summarizeTriggerContext(decision.trigger), 200)}`,
      ].join("\n");
    case "stop":
      return `STOP: ${decision.reason}`;
    default:
      return assertNever(decision, `unhandled retry decision: ${String(decision)}`);
  }
}

/**
 * One-line context summary of any replan trigger — the reflection for
 * failure triggers, the note/summary for information triggers. Exhaustive
 * over the {@link ReplanTrigger} union.
 */
function summarizeTriggerContext(trigger: ReplanTrigger): string {
  switch (trigger.kind) {
    case "check_failed":
      return `checks ${trigger.failedCheckIds.join(", ") || "(none)"} failed on ${trigger.stepId}: ${trigger.reflection}`;
    case "tool_failed":
      return `${trigger.stepId}: ${trigger.error} — ${trigger.reflection}`;
    case "stale_plan":
      return `${trigger.executedSincePlan} steps executed since the plan was written: ${trigger.note}`;
    case "user_input":
      return trigger.note;
    case "outer_verifier":
      return trigger.notes;
    case "budget":
      return trigger.summary;
    case "manual":
      return trigger.note;
    default:
      return assertNever(trigger, `unhandled replan trigger: ${String(trigger)}`);
  }
}

/** Clip an error message to one line for reasons/reflections. */
function oneLine(text: string, max = 160): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= max ? collapsed : `${collapsed.slice(0, max - 1)}…`;
}
