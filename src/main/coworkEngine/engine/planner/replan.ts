// planner/replan.ts — reflection-driven replanning as plan deltas (Spec §6.6).

/**
 * Replanning: when a check fails twice, the plan goes stale, the user
 * injects information, the outer verifier fails the run, or the budget
 * degrades, the replanner produces a plan DELTA — add / remove / modify /
 * restatus ops with reasons — never a silent rewrite. Deltas are
 * event-sourced and diffable in the UI.
 *
 * This file owns the gateway-driven entry point ({@link replan}) and its
 * prompt assembly; the delta vocabulary, conversion and pure application
 * live in ./delta.ts. The flow:
 *
 * 1. Build the anti-drift prompt — the ORIGINAL GOAL restated first
 *    (Spec §6.6: "every replan re-states the original goal at the top of
 *    its context — goal drift is the classic long-run failure").
 * 2. Gateway call (big model, task `plan`) against the LLM delta schema.
 * 3. Convert ({@link toPlanDelta}) → apply ({@link applyDelta}) → validate
 *    ({@link validatePlan}, registry + policy when injected).
 * 4. Exactly ONE repair round on any failure, then a typed failure.
 *
 * On success the `plan.replanned` event fires through the injected events
 * port. A valid EMPTY delta (zero ops) resolves ok with a warning — the
 * runtime decides whether to pause for the user.
 */

import type { Plan, PlanDelta, StepCheck } from "../shared/plan";
import type { ChatMessage } from "../shared/gateway";
import { ValidationError } from "../shared/errors";
import { oneLineDigest, truncateWithMarker } from "../shared/text";
import type { PlannerContext, PlannerDeps, PlannerFailure, PlanIssue } from "./types";
import {
  REPLAN_SYSTEM,
  REPAIR_SYSTEM,
  buildDeltaContractBlock,
  buildFailureContextBlock,
  buildPlanSummaryBlock,
  buildReflectionBlock,
  buildToolDigestBlock,
  buildValidationErrorsBlock,
} from "./prompts";
import { renderPlannerContext, renderPlanSummary } from "./contextBlock";
import { applyDelta, toPlanDelta, LLMDeltaSchema } from "./delta";
import { validatePlan } from "./validate";

// ---------------------------------------------------------------------------
// Triggers and inputs
// ---------------------------------------------------------------------------

/** Replan triggers (Spec §6.6). */
export type ReplanTrigger =
  | "check_failed"
  | "stale_plan"
  | "user_input"
  | "outer_verifier"
  | "budget"
  | "manual";

/** All valid triggers as a set (runtime probe for untrusted input). */
const VALID_TRIGGERS: ReadonlySet<string> = new Set([
  "check_failed",
  "stale_plan",
  "user_input",
  "outer_verifier",
  "budget",
  "manual",
]);

/** Context about the failure that triggered the replan (when there was one). */
export interface ReplanFailureContext {
  /** Step whose check failed (or that errored). */
  stepId?: string;
  /** The failed check's id. */
  checkId?: string;
  /** The observation (tool output) attached to the failure. */
  observation?: string;
  /** The error text attached to the failure. */
  error?: string;
}

/** Input to {@link replan}. */
export interface ReplanInput {
  /** The current plan (statuses and attempts reflect execution state). */
  plan: Plan;
  /** Why the replan is happening. */
  trigger: ReplanTrigger;
  /** Failure context (absent for stale_plan / user_input / budget triggers). */
  failureContext?: ReplanFailureContext;
  /** The reflector's output (may be empty — the failure context still flows). */
  reflection: string;
  /** The ORIGINAL goal — restated at the top of the prompt (anti-drift). */
  goal: string;
  /** Current planner context (memory, skills, events, todo.md). */
  context: PlannerContext;
}

/** Successful replan: the materialized delta and the resulting plan. */
export interface ReplanOk {
  ok: true;
  /** The delta that was applied (full PlanDelta, revision-stamped). */
  delta: PlanDelta;
  /** The new plan (revision + 1). */
  plan: Plan;
  /** Non-fatal findings: normalization notes, warn issues, gateway notes. */
  warnings: string[];
  /** Model that produced the final delta (from the gateway response). */
  modelUsed: string;
}

/** Failed replan. */
export interface ReplanFailure {
  ok: false;
  failure: PlannerFailure;
}

/** Result of {@link replan}. */
export type ReplanResult = ReplanOk | ReplanFailure;

// ---------------------------------------------------------------------------
// Prompt assembly
// ---------------------------------------------------------------------------

/** Look up the failing check in the plan so the prompt can include its spec. */
function enrichFailureContext(input: ReplanInput): {
  stepId?: string;
  checkId?: string;
  check?: StepCheck;
  observation?: string;
  error?: string;
} {
  const fc = input.failureContext;
  if (fc === undefined) return {};
  const step =
    fc.stepId !== undefined ? input.plan.steps.find((s) => s.id === fc.stepId) : undefined;
  const check =
    fc.checkId !== undefined ? step?.checks.find((c) => c.id === fc.checkId) : undefined;
  return { stepId: fc.stepId, checkId: fc.checkId, check, observation: fc.observation, error: fc.error };
}

/** Shared body of the first-attempt and repair user messages. */
function replanPromptBody(input: ReplanInput, toolDigestBlock: string): string {
  const parts: string[] = [];
  parts.push("## Goal (original — do not drift)\n");
  parts.push(input.goal.trim());
  parts.push("");
  parts.push(buildPlanSummaryBlock(renderPlanSummary(input.plan)));
  parts.push("");
  parts.push(buildFailureContextBlock(enrichFailureContext(input)));
  parts.push("");
  parts.push(buildReflectionBlock(input.reflection));
  parts.push("");
  parts.push(renderPlannerContext(input.context, { includeGoal: false }));
  parts.push("");
  parts.push(toolDigestBlock);
  parts.push("");
  return parts.join("\n");
}

/**
 * Build the replan user message (deterministic; exported for golden-prompt
 * tests). The goal is restated FIRST — the anti-drift anchor (Spec §6.6) —
 * followed by the plan summary, failure context, reflection, planner
 * context (goal omitted), tool digest, and the delta output contract.
 *
 * @param input - the replan input.
 * @param toolDigestBlock - prebuilt tool digest section (empty-registry
 *   block when no registry is injected).
 * @returns the user message content.
 */
export function buildReplanUserMessage(input: ReplanInput, toolDigestBlock: string): string {
  return `${replanPromptBody(input, toolDigestBlock)}${buildDeltaContractBlock()}`;
}

/**
 * Build the repair-round user message: the same body, plus the issue list
 * the repairer must fix (and an explicit instruction to re-emit the full
 * delta). Capped at 24k chars with a pointer — repair prompts get long when
 * plans are long.
 */
function buildReplanRepairUserMessage(
  input: ReplanInput,
  toolDigestBlock: string,
  issues: PlanIssue[],
): string {
  const head = replanPromptBody(input, toolDigestBlock);
  const tail = [
    buildValidationErrorsBlock(issues),
    "",
    "Re-emit the FULL delta JSON. Fix every listed error. Keep the goal unchanged.",
    "",
    buildDeltaContractBlock(),
  ].join("\n");
  return truncateWithMarker(`${head}${tail}`, 24000, "replan base prompt").text;
}

// ---------------------------------------------------------------------------
// The replan entry point
// ---------------------------------------------------------------------------

/**
 * Replan: produce a validated plan delta for the current situation.
 *
 * Flow: build the anti-drift prompt (goal first) → gateway call (big model,
 * task `plan`, {@link LLMDeltaSchema}) → convert to a PlanDelta
 * ({@link toPlanDelta}) → apply ({@link applyDelta}) → validate
 * ({@link validatePlan}, registry + policy when injected) → ONE repair
 * round on any failure → typed result. On success the `plan.replanned`
 * event fires through the injected events port.
 *
 * A valid EMPTY delta (zero ops) resolves `ok: true` with `applied: 0` and
 * a warning — the runtime decides whether to pause for the user ("goal
 * unreachable") or continue.
 *
 * @param deps - planner dependencies (gateway required; events, registry and
 *   policyCheck optional — see PlannerDeps).
 * @param input - the replan input (plan, trigger, failure, reflection,
 *   goal, context).
 * @returns the delta + new plan, or a typed failure
 *   (`planner.replan_validation_failed`, `planner.gateway_failure`).
 * @throws {ValidationError} when the input is structurally invalid (missing
 *   plan, empty goal, unknown trigger) — programmer errors, per CONVENTIONS §4.
 * @example
 * ```ts
 * const result = await replan(deps, {
 *   plan, trigger: "check_failed",
 *   failureContext: { stepId: "s3", checkId: "c1", observation },
 *   reflection, goal, context,
 * });
 * if (result.ok) applyAndPublish(result.plan, result.delta);
 * ```
 */
export async function replan(deps: PlannerDeps, input: ReplanInput): Promise<ReplanResult> {
  // --- input validation (programmer errors throw) ---------------------------
  if (input === null || typeof input !== "object" || !Array.isArray(input.plan?.steps)) {
    throw new ValidationError("replan.bad_input", "replan requires an input with a plan");
  }
  if (typeof input.goal !== "string" || input.goal.trim().length === 0) {
    throw new ValidationError("replan.bad_input", "replan requires a non-empty goal");
  }
  if (!VALID_TRIGGERS.has(input.trigger)) {
    throw new ValidationError("replan.bad_input", `replan received invalid trigger "${input.trigger}"`);
  }
  if (typeof deps.gateway?.call !== "function") {
    throw new ValidationError("replan.bad_deps", "replan requires an IGateway with call()");
  }

  const toolDigestBlock = buildToolDigestBlock(deps.registry?.digest() ?? []);
  const warnings: string[] = [];
  let repairIssues: PlanIssue[] = [];
  let modelUsed = "";

  // Attempt 0 = fresh replan; attempt 1 = the single repair round.
  for (let attempt = 0; attempt < 2; attempt++) {
    const messages: ChatMessage[] =
      attempt === 0
        ? [
            { role: "system", content: REPLAN_SYSTEM },
            { role: "user", content: buildReplanUserMessage(input, toolDigestBlock) },
          ]
        : [
            { role: "system", content: REPAIR_SYSTEM },
            {
              role: "user",
              content: buildReplanRepairUserMessage(input, toolDigestBlock, repairIssues),
            },
          ];

    const call = await deps.gateway.call({
      modelClass: "big",
      task: "plan",
      messages,
      schema: LLMDeltaSchema,
      temperature: 0.2,
      maxTokens: 6000,
      cacheGroup: "planner-replan",
      note: attempt === 0 ? "planner.replan" : "planner.replan.repair",
    });
    if (!call.ok) {
      return {
        ok: false,
        failure: {
          code: "planner.gateway_failure",
          message: `replan gateway call failed (${call.failure.kind}): ${call.failure.message}`,
          stage: "replan",
          detail: { kind: call.failure.kind, attempt },
        },
      };
    }
    modelUsed = call.response.model;
    for (const w of call.response.warnings) warnings.push(`gateway: ${w}`);

    const { delta, issues: convertIssues } = toPlanDelta(
      input.plan,
      call.response.output,
      input.trigger,
      input.reflection,
    );
    const application = applyDelta(input.plan, delta);
    const stageIssues = [...convertIssues, ...application.issues];

    if (!application.ok) {
      repairIssues = stageIssues.filter((i) => i.severity === "error");
      if (repairIssues.length === 0) {
        repairIssues = [
          {
            code: "planner.replan_noop",
            message:
              "none of the delta ops could be applied — re-emit a delta that actually changes the plan",
            severity: "error",
          },
        ];
      }
      continue; // repair round
    }

    const validation = validatePlan(application.plan, {
      registry: deps.registry,
      policyCheck: deps.policyCheck,
    });
    if (!validation.ok) {
      repairIssues = [...stageIssues.filter((i) => i.severity === "error"), ...validation.errors];
      continue; // repair round
    }

    // Success: fold warn-severity findings into warnings and emit.
    for (const i of stageIssues) if (i.severity === "warn") warnings.push(i.message);
    for (const i of validation.warnings) warnings.push(i.message);
    if (delta.ops.length === 0) warnings.push("replan produced an empty delta (no ops)");
    deps.events?.replanned?.({
      // SAFETY: PlanDelta is a JSON object; the event payload wants a record.
      delta: delta as unknown as Record<string, unknown>,
      trigger: input.trigger,
      reflection: oneLineDigest(input.reflection, 200),
    });
    return { ok: true, delta, plan: application.plan, warnings, modelUsed };
  }

  return {
    ok: false,
    failure: {
      code: "planner.replan_validation_failed",
      message: "replan delta failed conversion/application/validation after one repair round",
      stage: "replan",
      errors: repairIssues,
      detail: { modelUsed },
    },
  };
}
