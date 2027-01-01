// planner/reflect.ts — Reflection-in-miniature on the small model (Spec §6.6).

/**
 * Reflection after a failed check: the SMALL model class receives the failed
 * step, its check, the observation and the error, and must say what went
 * wrong and what to change IN THE PLAN (not just "retry"). Its output feeds
 * the replanner as the `reflection` input.
 *
 * Two entry points: {@link reflect} (text only — the classic contract) and
 * {@link reflectWithMetadata} (text + model/provider/usage, for the
 * economics governor and the run trace, U5).
 *
 * The prompt build is deterministic; the observation is capped at 1500
 * chars via `truncateWithMarker` (pointer, not the blob — Spec §3.3). When
 * the gateway cannot serve the call, reflection degrades to a deterministic
 * mechanical summary of the failure (see {@link buildFallbackReflection}) so
 * the replan path can proceed — the fallback string itself discloses that no
 * model reflection was available (failures are kept in context, never
 * silently dropped).
 */

import type { IGateway } from "../shared/gateway";
import { ValidationError } from "../shared/errors";
import { stableStringify } from "../shared/json";
import type { Plan, StepCheck } from "../shared/plan";
import { truncateWithMarker } from "../shared/text";
import { REFLECT_SYSTEM } from "./prompts";
import { renderPlanSummary } from "./contextBlock";

/** Character cap for the observation inside the reflect prompt. */
export const REFLECT_OBSERVATION_MAX_CHARS = 1500;
/** Character cap for the reflection text returned to the replanner. */
export const REFLECT_OUTPUT_MAX_CHARS = 2000;
/** Run-store pointer cited when the observation is clipped. */
const OBSERVATION_POINTER = "run store: full step observation";

/** Input to {@link reflect}. */
export interface ReflectInput {
  /** The failed step's id, when known. */
  stepId?: string;
  /** The failed check (spec included — the grader's exact criteria matter). */
  check?: StepCheck;
  /** The tool observation (output) that failed the check. */
  observation?: string;
  /** The error text, when the step failed by error rather than by check. */
  error?: string;
  /** The current plan, for context around the failed step. */
  plan: Plan;
}

/** Minimal gateway surface reflect needs (kept narrow for testability). */
export interface ReflectDeps {
  gateway: IGateway;
}

/**
 * Build the reflect prompt's user message (deterministic; exported for
 * golden-prompt tests).
 *
 * Order: plan summary → failing step → failing check → error → observation
 * → instruction. The observation is capped last so the instruction stays
 * adjacent to the question.
 *
 * @param input - the reflection input.
 * @returns the user message content.
 */
export function buildReflectUserMessage(input: ReflectInput): string {
  const lines: string[] = [];
  lines.push("## Plan context", "", renderPlanSummary(input.plan), "");

  const step =
    input.stepId !== undefined
      ? input.plan.steps.find((s) => s.id === input.stepId)
      : undefined;
  lines.push("## Failing step", "");
  if (step !== undefined) {
    lines.push(
      `${step.id} — ${step.title}`,
      `action: ${step.action}`,
      `attempts so far: ${step.attempts}`,
      `dependsOn: ${step.dependsOn.length > 0 ? step.dependsOn.join(", ") : "(none)"}`,
    );
  } else if (input.stepId !== undefined) {
    lines.push(`${input.stepId} (not found in the current plan — it may have been removed by a replan)`);
  } else {
    lines.push("(step id not provided)");
  }
  lines.push("");

  lines.push("## Failing check", "");
  if (input.check !== undefined) {
    lines.push(
      `${input.check.id} (kind: ${input.check.kind}, strict: ${input.check.strict ? "yes" : "advisory"})`,
      `spec: ${stableStringify(input.check.spec)}`,
    );
  } else {
    lines.push("(no check provided — the step failed by error, not by check evaluation)");
  }
  lines.push("");

  if (input.error !== undefined && input.error.length > 0) {
    lines.push("## Error", "", truncateWithMarker(input.error, 600, "error detail in run events").text, "");
  }
  if (input.observation !== undefined && input.observation.length > 0) {
    lines.push(
      "## Observation",
      "",
      truncateWithMarker(input.observation, REFLECT_OBSERVATION_MAX_CHARS, OBSERVATION_POINTER).text,
      "",
    );
  }

  lines.push(
    "## Task",
    "",
    "Answer in at most 8 sentences, plain text: (1) what went wrong, mechanically;",
    "(2) what to change IN THE PLAN so the next attempt succeeds. Cite step and",
    "check ids. No apologies, no filler.",
  );
  return lines.join("\n");
}

/**
 * Compose the deterministic fallback reflection used when the gateway
 * cannot serve the call. It carries the mechanical facts so the replanner
 * still has something to anchor on — and states plainly that no model
 * reflection was available.
 *
 * Exported for tests and for runtimes that want the degraded-mode text
 * without spinning up a gateway call.
 *
 * @param input - the reflection input.
 * @param failureKind - machine kind of the failure (`provider_error`,
 *   `invalid_output`, ...) or a free-form label.
 * @param failureMessage - short human note appended to the reason line.
 * @returns the fallback reflection text.
 */
export function buildFallbackReflection(
  input: ReflectInput,
  failureKind: string,
  failureMessage: string,
): string {
  const parts: string[] = [];
  const stepTitle = (() => {
    const step =
      input.stepId !== undefined ? input.plan.steps.find((s) => s.id === input.stepId) : undefined;
    return step !== undefined ? ` ("${step.title}")` : "";
  })();
  parts.push(`Step ${input.stepId ?? "?"}${stepTitle} did not pass its acceptance criteria.`);
  if (input.check !== undefined) {
    parts.push(
      `Failing check: ${input.check.id} (kind ${input.check.kind}, strict ${input.check.strict}); spec ${stableStringify(input.check.spec)}.`,
    );
  }
  if (input.error !== undefined && input.error.length > 0) {
    parts.push(`Error: ${input.error.slice(0, 300)}.`);
  }
  if (input.observation !== undefined && input.observation.length > 0) {
    parts.push(`Observation begins: ${input.observation.slice(0, 300)}.`);
  }
  parts.push(
    `No model reflection was available (${failureKind}: ${failureMessage}). Replan from the failure context: inspect the step's args against the tool contract, verify the check spec is satisfiable, and prefer a corrective step over a blind retry.`,
  );
  return parts.join(" ");
}

/** Full outcome of {@link reflectWithMetadata} — the text plus its provenance. */
export interface ReflectOutcome {
  /** The reflection text (model output or documented fallback). */
  text: string;
  /** True when the text is the deterministic fallback, not model output. */
  usedFallback: boolean;
  /** Model that served the call (empty string on fallback). */
  model: string;
  /** Provider that served the call (empty string on fallback). */
  provider: string;
  /** Gateway-reported usage (zeros on fallback) — feeds the economics ledger. */
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; costUsd: number };
  /** Gateway-reported duration in milliseconds (0 on fallback). */
  durationMs: number;
}

/**
 * Reflect with provenance metadata: the same reflection as {@link reflect},
 * plus the model/provider/usage facts the economics governor and the run
 * trace need (U5 — every model call is accounted).
 *
 * @param deps - gateway port.
 * @param input - the failure context and plan.
 * @returns the outcome (text + metadata); never rejects for operational
 *   gateway failures — those flip `usedFallback` with the reason inline.
 */
export async function reflectWithMetadata(
  deps: ReflectDeps,
  input: ReflectInput,
): Promise<ReflectOutcome> {
  if (deps === null || typeof deps !== "object" || typeof deps.gateway?.call !== "function") {
    throw new ValidationError("reflect.bad_deps", "reflect requires an IGateway with call()");
  }
  if (input === null || typeof input !== "object" || input.plan === null) {
    throw new ValidationError("reflect.bad_input", "reflect requires an input with a plan");
  }

  const result = await deps.gateway.call({
    modelClass: "small",
    task: "reflect",
    messages: [
      { role: "system", content: REFLECT_SYSTEM },
      { role: "user", content: buildReflectUserMessage(input) },
    ],
    maxTokens: 600,
    temperature: 0.3,
    cacheGroup: "planner-reflect",
    note: "planner.reflect",
  });

  if (!result.ok) {
    return {
      text: buildFallbackReflection(input, result.failure.kind, result.failure.message),
      usedFallback: true,
      model: "",
      provider: "",
      usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, costUsd: 0 },
      durationMs: 0,
    };
  }
  const raw = result.response.text.trim();
  if (raw.length === 0) {
    // Empty model output is as useless as no output — same loud fallback.
    return {
      text: buildFallbackReflection(input, "invalid_output", "reflect model returned empty text"),
      usedFallback: true,
      model: result.response.model,
      provider: result.response.provider,
      usage: {
        inputTokens: result.response.usage.inputTokens,
        outputTokens: result.response.usage.outputTokens,
        cachedInputTokens: result.response.usage.cachedInputTokens,
        costUsd: result.response.usage.costUsd,
      },
      durationMs: result.response.durationMs,
    };
  }
  return {
    text: truncateWithMarker(raw, REFLECT_OUTPUT_MAX_CHARS, "run events: reflection").text,
    usedFallback: false,
    model: result.response.model,
    provider: result.response.provider,
    usage: {
      inputTokens: result.response.usage.inputTokens,
      outputTokens: result.response.usage.outputTokens,
      cachedInputTokens: result.response.usage.cachedInputTokens,
      costUsd: result.response.usage.costUsd,
    },
    durationMs: result.response.durationMs,
  };
}

/**
 * Reflect on a failed step: what went wrong and what to change in the plan.
 *
 * Calls the gateway on the SMALL model class with task `reflect`
 * (Spec §6.6 — "the small model receives the failed check and observation").
 * Output is plain text, trimmed and capped at
 * {@link REFLECT_OUTPUT_MAX_CHARS} chars. Equivalent to
 * {@link reflectWithMetadata} with the metadata dropped.
 *
 * Degradation contract: on gateway failure the promise still resolves —
 * with the deterministic fallback (see {@link buildFallbackReflection}) —
 * because the replan path must proceed even when reflection is unavailable.
 * The fallback is loud about being a fallback; nothing is swallowed
 * silently.
 *
 * @param deps - gateway port.
 * @param input - the failure context and plan.
 * @returns the reflection text (model output or documented fallback).
 * @example
 * ```ts
 * const reflection = await reflect({ gateway }, {
 *   stepId: "s3", check: plan.steps[2].checks[0],
 *   observation: "exit 1: 3 tests failed", plan,
 * });
 * ```
 */
export async function reflect(deps: ReflectDeps, input: ReflectInput): Promise<string> {
  const outcome = await reflectWithMetadata(deps, input);
  return outcome.text;
}
