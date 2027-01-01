// planner/staleness.ts — plan staleness + the replan decision table (Spec §6.6).

/**
 * The replanning policy helpers (Spec §6.6 "Replanning Policy"):
 *
 * - {@link planStaleness} — is the plan stale (more than N steps executed
 *   since it was written, default 10)?
 * - {@link evaluateReplanPolicy} — the executor's decision table: retry,
 *   replan (with which trigger), or pause for the user (anti-thrash guard).
 *
 * Pure and synchronous throughout: the executor feeds observable signals
 * (executed counts, failed steps, verifier verdicts); this module only
 * classifies. The threshold and guard constants are exported so the runtime
 * can surface "plan refresh in 3 steps" countdowns in the UI.
 */

import type { Plan } from "../shared/plan";

/**
 * Steps executed since the plan was written at which the plan counts as
 * stale (Spec §6.6 default: 10).
 *
 * Resolution of an ambiguity, documented: the spec says "more than N steps
 * executed". We treat reaching the threshold as stale (`>=`), not exceeding
 * it — the 10th execution means the plan predates ten world changes, and
 * the anti-thrash guard (max replans, Spec §6.6) already bounds the cost of
 * replanning slightly early.
 */
export const PLAN_STALENESS_THRESHOLD = 10;

/** Outcome of {@link planStaleness}. */
export interface PlanStalenessResult {
  /** True when the plan should be considered for a replan. */
  stale: boolean;
  /** Steps executed since the current plan revision was proposed. */
  executedSincePlan: number;
  /** The threshold `stale` is compared against (always 10 today). */
  threshold: number;
}

/**
 * Classify a plan's staleness.
 *
 * @param plan - the current plan. Only used defensively (shape probe); the
 *   executed count is caller-supplied because steps REMOVED by earlier
 *   replans are no longer visible in the plan, yet their executions still
 *   age the plan. Use {@link countExecutedSteps} to derive the count from a
 *   plan when no separate ledger count is available.
 * @param executedStepCount - steps executed (any outcome) since the current
 *   plan revision was proposed. Negative, NaN and fractional inputs are
 *   normalized to a non-negative integer floor of zero.
 * @returns the classification, always with `threshold: 10`.
 * @example
 * ```ts
 * const s = planStaleness(plan, 11);
 * if (s.stale) queueReplan({ trigger: "stale_plan" });
 * ```
 */
export function planStaleness(plan: Plan, executedStepCount: number): PlanStalenessResult {
  // Defensive shape probe: a malformed plan is a programmer error upstream;
  // staleness classification must not be where it surfaces.
  if (plan === null || typeof plan !== "object" || !Array.isArray(plan.steps)) {
    return { stale: false, executedSincePlan: 0, threshold: PLAN_STALENESS_THRESHOLD };
  }
  const executedSincePlan =
    typeof executedStepCount === "number" && Number.isFinite(executedStepCount)
      ? Math.max(0, Math.trunc(executedStepCount))
      : 0;
  return {
    stale: executedSincePlan >= PLAN_STALENESS_THRESHOLD,
    executedSincePlan,
    threshold: PLAN_STALENESS_THRESHOLD,
  };
}

/**
 * Derive the executed-step count from a plan itself: steps that have been
 * dispatched at least once (`attempts > 0`). Useful when the caller has no
 * separate execution counter — replanned plans preserve attempts across
 * revisions, so the count reflects executions since the ORIGINAL plan, not
 * since the latest revision; prefer a ledger-derived count when available.
 *
 * @param plan - the plan to count from.
 * @returns the number of steps with `attempts > 0` (0 for malformed input).
 */
export function countExecutedSteps(plan: Plan): number {
  if (plan === null || typeof plan !== "object" || !Array.isArray(plan.steps)) return 0;
  return plan.steps.reduce((n, step) => (step.attempts > 0 ? n + 1 : n), 0);
}

// ---------------------------------------------------------------------------
// Replan policy (Spec §6.6) — the executor's decision table
// ---------------------------------------------------------------------------

/**
 * Attempts after which a failing step escalates from retry to replan
 * (Spec §6.6: "a step fails its checks twice" — the second failure of the
 * SAME step means the plan, not the execution, is wrong).
 */
export const MAX_STEP_ATTEMPTS_BEFORE_REPLAN = 2;

/**
 * Replans per run before the anti-thrash guard trips (Spec §6.6: "max 3
 * replans per run, then pause for the user — the anti-thrash lesson from
 * Work compaction applied to planning").
 */
export const MAX_REPLANS_PER_RUN = 3;

/** The signals the executor loop knows after each step outcome. */
export interface ReplanPolicyInput {
  /** The current plan (used for staleness classification). */
  plan: Plan;
  /** Steps executed since the current plan revision was proposed. */
  executedStepCount: number;
  /** The just-failed step, when the trigger candidate is a step failure. */
  failedStep?: {
    stepId: string;
    /** Dispatch attempts so far (including the failed one). */
    attempts: number;
    /** Whether a STRICT check failed (advisory failures do not gate). */
    strictCheckFailed: boolean;
  };
  /** The outer verifier failed the run result (Spec §6.6 trigger). */
  outerVerifierFailed?: boolean;
  /** The user injected information (message, todo.md edit, file change). */
  userInputReceived?: boolean;
  /** The budget governor exhausted the run budget (degraded replan). */
  budgetExhausted?: boolean;
  /** Replans already consumed by this run. */
  replansUsed: number;
}

/** What the executor should do next. */
export interface ReplanPolicyDecision {
  /** `continue` = keep executing; `replan` = call the replanner; `pause_for_user` = anti-thrash. */
  action: "continue" | "replan" | "pause_for_user";
  /** The replan trigger to use (present when action is `replan`). */
  trigger?: "check_failed" | "stale_plan" | "user_input" | "outer_verifier" | "budget";
  /** Deterministic, human-readable justification (recorded in events). */
  reason: string;
}

/**
 * True when a failed step still has retries left before replanning
 * (attempts, counting the failure that just happened, below
 * {@link MAX_STEP_ATTEMPTS_BEFORE_REPLAN}).
 *
 * @param attempts - attempts so far (including the failure just recorded).
 */
export function stepIsRetryable(attempts: number): boolean {
  return attempts < MAX_STEP_ATTEMPTS_BEFORE_REPLAN;
}

/**
 * The replan decision table (Spec §6.6), pure and deterministic.
 *
 * Priority order when several signals fire simultaneously (a stale plan is
 * usually also carrying a failed step — the most specific, most recent
 * signal wins):
 *
 * 1. `user_input` — the human redefined reality; everything else is stale.
 * 2. `check_failed` — a strict check failed and the step exhausted its
 *    attempts ({@link MAX_STEP_ATTEMPTS_BEFORE_REPLAN}); before that, the
 *    step simply retries (`continue`).
 * 3. `outer_verifier` — the run result failed verification.
 * 4. `stale_plan` — {@link PLAN_STALENESS_THRESHOLD} steps executed since
 *    the plan was written.
 * 5. `budget` — the budget governor exhausted the run; the replanner is
 *    asked to produce a cheaper route (degraded replan).
 *
 * The anti-thrash guard overrides everything: once `replansUsed` reaches
 * {@link MAX_REPLANS_PER_RUN}, every replan-worthy signal returns
 * `pause_for_user` instead — the run waits for the human rather than
 * burning tokens in a replan loop.
 *
 * @param input - the executor's current signals.
 * @returns the decision; `continue` when nothing warrants a replan.
 * @example
 * ```ts
 * const d = evaluateReplanPolicy({
 *   plan, executedStepCount: 4, replansUsed: 0,
 *   failedStep: { stepId: "s3", attempts: 2, strictCheckFailed: true },
 * });
 * // { action: "replan", trigger: "check_failed", reason: "..." }
 * ```
 */
export function evaluateReplanPolicy(input: ReplanPolicyInput): ReplanPolicyDecision {
  const replansUsed =
    typeof input.replansUsed === "number" && Number.isFinite(input.replansUsed)
      ? Math.max(0, Math.trunc(input.replansUsed))
      : 0;

  // Anti-thrash guard first: it converts any replan into a pause.
  const wantsReplan = (() => {
    if (input.userInputReceived === true) return { trigger: "user_input" as const, reason: "user injected new information" };
    if (
      input.failedStep !== undefined &&
      input.failedStep.strictCheckFailed &&
      !stepIsRetryable(input.failedStep.attempts)
    ) {
      return {
        trigger: "check_failed" as const,
        reason: `step ${input.failedStep.stepId} failed its strict check ${input.failedStep.attempts} times`,
      };
    }
    if (input.outerVerifierFailed === true) {
      return { trigger: "outer_verifier" as const, reason: "outer verifier failed the run result" };
    }
    const staleness = planStaleness(input.plan, input.executedStepCount);
    if (staleness.stale) {
      return {
        trigger: "stale_plan" as const,
        reason: `${staleness.executedSincePlan} steps executed since the plan was written (threshold ${staleness.threshold})`,
      };
    }
    if (input.budgetExhausted === true) {
      return { trigger: "budget" as const, reason: "run budget exhausted — replan for a cheaper route" };
    }
    return null;
  })();

  if (wantsReplan === null) {
    // A failed step with retries left is a retry, not a replan.
    if (
      input.failedStep !== undefined &&
      input.failedStep.strictCheckFailed &&
      stepIsRetryable(input.failedStep.attempts)
    ) {
      return {
        action: "continue",
        reason: `step ${input.failedStep.stepId} failed but has retries left (${input.failedStep.attempts}/${MAX_STEP_ATTEMPTS_BEFORE_REPLAN})`,
      };
    }
    return { action: "continue", reason: "no replan signal" };
  }

  if (replansUsed >= MAX_REPLANS_PER_RUN) {
    return {
      action: "pause_for_user",
      reason: `anti-thrash guard: ${replansUsed} replans used (max ${MAX_REPLANS_PER_RUN}), signal was ${wantsReplan.trigger} (${wantsReplan.reason})`,
    };
  }
  return { action: "replan", trigger: wantsReplan.trigger, reason: wantsReplan.reason };
}
