// planner/generate.ts — the Planner: goal in, validated plan out (Spec §6).

/**
 * The planner facade. `generate` turns a goal + context into a validated
 * {@link Plan} through the injected gateway, in one of three modes:
 *
 * - `fast` — one plan call (bounded tasks; the workflow end of the
 *   spectrum, Spec §6.2).
 * - `deep` — draft → critique → revise (the evaluator-optimizer pattern
 *   applied to planning itself).
 * - `auto` — rule-based depth selection first (./depth.ts), then the
 *   chosen path. The decision and its reason are emitted as
 *   `plan.depth_selected` — auditable, never a black box.
 *
 * Every produced plan runs through the deterministic validator
 * (./validate.ts); a failing plan gets exactly ONE repair round (errors fed
 * back through the REPAIR prompt), then surfaces as
 * `plan.validation_failed` and a typed failure. The class also exposes the
 * replan and reflect entry points as thin delegations, so the runtime holds
 * one planner object per run.
 */

import type { ChatMessage, ModelCallFailure } from "../shared/gateway";
import type { Plan, PlanningDepth } from "../shared/plan";
import { ValidationError } from "../shared/errors";
import { contentFingerprint } from "../shared/json";
import { renderPlannerContext } from "./contextBlock";
import { selectDepth } from "./depth";
import type { DepthDecision } from "./depth";
import { LLCritiqueSchema, LLMPlanSchema, normalizePlan } from "./planSchema";
import type { LLCritique, LLMPlan } from "./planSchema";
import {
  CRITIC_SYSTEM,
  PLANNER_SYSTEM,
  REPAIR_SYSTEM,
  REVISION_SYSTEM,
  buildGoalBlock,
  buildCritiqueBlock,
  buildOutputContractBlock,
  buildPlanDraftBlock,
  buildToolDigestBlock,
  buildValidationErrorsBlock,
  buildWorkedExampleBlock,
} from "./prompts";
import { reflect as reflectCall } from "./reflect";
import type { ReflectInput } from "./reflect";
import { replan as replanCall } from "./replan";
import type { ReplanInput, ReplanResult } from "./replan";
import type { PlannerContext, PlannerDeps, PlannerFailure, PlanIssue } from "./types";
import { planIssuesToPayload, validatePlan } from "./validate";
import type { PlanValidationResult } from "./validate";

// ---------------------------------------------------------------------------
// Input / result types
// ---------------------------------------------------------------------------

/** Input to {@link Planner.generate}. */
export interface PlannerGenerateInput {
  /** The goal text (1..4000 chars after trim). */
  goal: string;
  /** Planner context (memory, skills, events, todo.md, workspace root). */
  context: PlannerContext;
  /** `auto` selects depth by heuristics; `fast`/`deep` force it. */
  mode: "fast" | "deep" | "auto";
}

/** Successful generation. */
export interface PlannerGenerateOk {
  ok: true;
  /** The validated plan (revision 0, canonical ids, fresh step state). */
  plan: Plan;
  /** The depth that actually ran. */
  depth: PlanningDepth;
  /** Sum of gateway-reported durations across the planning calls. */
  durationMs: number;
  /** Normalization notes, warn issues, degradation notes. */
  warnings: string[];
  /** Model that produced the final plan. */
  modelUsed: string;
}

/** Failed generation. */
export interface PlannerGenerateFailure {
  ok: false;
  failure: PlannerFailure;
}

/** Result of {@link Planner.generate}. */
export type PlannerGenerateResult = PlannerGenerateOk | PlannerGenerateFailure;

// ---------------------------------------------------------------------------
// Tuning constants
// ---------------------------------------------------------------------------

/** Max output tokens for plan-producing calls (32-step plans are large). */
const PLAN_MAX_OUTPUT_TOKENS = 8000;
/** Max output tokens for the critique call (issues list only). */
const CRITIQUE_MAX_OUTPUT_TOKENS = 4000;
/** Temperature for all planner calls — low, reproducible-ish creativity. */
const PLANNER_TEMPERATURE = 0.2;
/** Cache groups — stable prefixes so the gateway can reuse provider cache. */
const CACHE_GROUP_PLAN = "planner-plan";
const CACHE_GROUP_CRITIQUE = "planner-critique";

// ---------------------------------------------------------------------------
// The Planner
// ---------------------------------------------------------------------------

/**
 * The planner facade. Stateless per call: all environment capabilities are
 * injected through {@link PlannerDeps}, so one instance can serve an entire
 * run (or many runs sharing a gateway).
 *
 * @example
 * ```ts
 * const planner = createPlanner({ gateway, registry, clock });
 * const result = await planner.generate({ goal, context, mode: "auto" });
 * if (result.ok) await approveGate.review(result.plan);
 * ```
 */
export class Planner {
  /** The injected dependency bundle (gateway, events, clock, registry...). */
  public readonly deps: PlannerDeps;

  /**
   * @param deps - validated on construction; programmer errors throw.
   * @throws {ValidationError} when the gateway or clock is missing/malformed.
   */
  constructor(deps: PlannerDeps) {
    if (deps === null || typeof deps !== "object") {
      throw new ValidationError("planner.bad_deps", "Planner requires a deps object");
    }
    if (typeof deps.gateway?.call !== "function") {
      throw new ValidationError("planner.bad_deps", "Planner requires an IGateway with call()");
    }
    if (typeof deps.clock !== "function") {
      throw new ValidationError("planner.bad_deps", "Planner requires an injected clock function");
    }
    this.deps = deps;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Generate a validated plan for a goal.
   *
   * Flow per mode:
   *
   * - `fast`: one plan call → normalize → validate → (one repair round).
   * - `deep`: draft plan call → critique call (big model, grader rubric) →
   *   revision call when the critique found issues (draft + critique +
   *   REVISION prompt) → validate → (one repair round). Gateway failures in
   *   the critique/revision stages DEGRADE to the draft plan with a warning
   *   — a produced draft beats a dead run (economics-first degradation).
   * - `auto`: `selectDepth` first (emitting `plan.depth_selected`), then the
   *   chosen path.
   *
   * Events emitted: `plan.depth_selected` (always), `plan.proposed` (on
   * success), `plan.validation_failed` (when the repair round also fails).
   *
   * @param input - goal, context, mode.
   * @returns the plan, or a typed failure (`planner.gateway_failure`,
   *   `planner.invalid_output`, `planner.validation_failed`).
   * @throws {ValidationError} for malformed input (empty goal, bad mode) —
   *   programmer errors per CONVENTIONS §4.
   */
  public async generate(input: PlannerGenerateInput): Promise<PlannerGenerateResult> {
    // --- input validation ------------------------------------------------------
    if (input === null || typeof input !== "object") {
      throw new ValidationError("planner.bad_input", "generate requires an input object");
    }
    const goal = typeof input.goal === "string" ? input.goal.trim() : "";
    if (goal.length === 0) {
      throw new ValidationError("planner.bad_input", "generate requires a non-empty goal");
    }
    if (input.mode !== "fast" && input.mode !== "deep" && input.mode !== "auto") {
      throw new ValidationError("planner.bad_input", `generate received invalid mode "${String(input.mode)}"`);
    }
    const context = input.context;
    if (context === null || typeof context !== "object" || typeof context.workspaceRoot !== "string") {
      throw new ValidationError("planner.bad_input", "generate requires a context with workspaceRoot");
    }

    // --- depth selection (always recorded, even when forced) --------------------
    const decision = this.selectDepthFor(goal, context);
    const depth: PlanningDepth = input.mode === "auto" ? decision.depth : input.mode;
    const reason =
      input.mode === "auto"
        ? decision.reason
        : `${decision.reason} · forced to ${input.mode} by run config`;
    this.emitDepthSelected(depth, reason, decision);

    // --- prompt assembly ----------------------------------------------------------
    const warnings: string[] = [];
    const baseUserMessage = this.buildPlanUserMessage(goal, context);
    let durationMs = 0;

    // --- draft -----------------------------------------------------------------------
    const draft = await this.callForPlan(
      [
        { role: "system", content: PLANNER_SYSTEM },
        { role: "user", content: baseUserMessage },
      ],
      "planner.plan.draft",
    );
    if (!draft.ok) return this.gatewayFailure("draft", draft.failure);
    durationMs += draft.response.durationMs;
    for (const w of draft.response.warnings) warnings.push(`gateway: ${w}`);

    // --- normalize the draft + machine validation ----------------------------------
    // The draft is normalized and validated BEFORE the critique pass so the
    // critic (and the reviser) see the deterministic validator's findings in
    // the same round — machine errors and judgment issues get fixed together
    // instead of burning a separate repair round on the machine errors.
    const draftMeta = { goal, depth, modelUsed: draft.response.model, createdAt: this.deps.clock() };
    const draftNormalized = normalizePlan(draft.response.output, draftMeta);
    const draftValidation = validatePlan(draftNormalized.plan, {
      registry: this.deps.registry,
      policyCheck: this.deps.policyCheck,
    });
    const machineErrors: PlanIssue[] = draftValidation.ok ? [] : draftValidation.errors;

    let llmPlan: LLMPlan = draft.response.output;
    let modelUsed: string = draft.response.model;
    let finalNormalized = draftNormalized;
    let finalValidation = draftValidation;
    let pendingNotes = draftNormalized.notes;

    // --- deep mode: critique → revise ---------------------------------------------
    if (depth === "deep") {
      const critique = await this.callForCritique(goal, context, llmPlan, machineErrors);
      if (critique === null) {
        warnings.push("critique call failed — degrading to the draft plan");
      } else {
        durationMs += critique.durationMs;
        const blocking = critique.output.issues.filter(
          (i) => i.severity === "blocker" || i.severity === "major",
        );
        const totalFindings = critique.output.issues.length + machineErrors.length;
        if (totalFindings === 0) {
          warnings.push("critique found the draft sound and machine validation is clean — revision skipped");
        } else {
          const revision = await this.callForRevision(
            baseUserMessage,
            llmPlan,
            critique.output,
            machineErrors,
          );
          if (!revision.ok) {
            warnings.push(
              `revision call failed — keeping the draft (${blocking.length} blocking/major critique issues, ${machineErrors.length} machine errors unresolved)`,
            );
          } else {
            durationMs += revision.response.durationMs;
            for (const w of revision.response.warnings) warnings.push(`gateway: ${w}`);
            llmPlan = revision.response.output;
            modelUsed = revision.response.model;
            // The revision supersedes the draft: re-normalize, re-validate,
            // and replace the pending notes (draft notes may be stale).
            const revisionMeta = { goal, depth, modelUsed, createdAt: this.deps.clock() };
            finalNormalized = normalizePlan(llmPlan, revisionMeta);
            finalValidation = validatePlan(finalNormalized.plan, {
              registry: this.deps.registry,
              policyCheck: this.deps.policyCheck,
            });
            pendingNotes = finalNormalized.notes;
          }
        }
      }
    }

    // --- collect warnings from the FINAL normalization + validation ------------------
    for (const note of pendingNotes) warnings.push(note);
    for (const i of finalValidation.warnings) warnings.push(i.message);

    if (finalValidation.ok) {
      return this.finishOk(finalNormalized.plan, depth, modelUsed, durationMs, warnings);
    }

    // Repair round: feed the final draft + errors back through the REPAIR prompt.
    const finalErrors = finalValidation.ok ? [] : finalValidation.errors;
    warnings.push(
      `plan failed validation (${finalErrors.length} errors) — running one repair round`,
    );
    this.deps.events?.validationFailed?.(planIssuesToPayload(finalErrors));

    const repaired = await this.callForRepair(baseUserMessage, llmPlan, finalErrors);
    if (!repaired.ok) return this.gatewayFailure("repair", repaired.failure);
    durationMs += repaired.response.durationMs;
    for (const w of repaired.response.warnings) warnings.push(`gateway: ${w}`);

    const repairMeta = {
      goal,
      depth,
      modelUsed: repaired.response.model,
      createdAt: this.deps.clock(),
    };
    const repairedPlan = normalizePlan(repaired.response.output, repairMeta);
    for (const note of repairedPlan.notes) warnings.push(note);
    const secondValidation = validatePlan(repairedPlan.plan, {
      registry: this.deps.registry,
      policyCheck: this.deps.policyCheck,
    });
    for (const i of secondValidation.warnings) warnings.push(i.message);

    if (secondValidation.ok) {
      return this.finishOk(repairedPlan.plan, depth, repaired.response.model, durationMs, warnings);
    }

    this.deps.events?.validationFailed?.(planIssuesToPayload(secondValidation.errors));
    return {
      ok: false,
      failure: {
        code: "planner.validation_failed",
        message: `plan failed validation after one repair round (${secondValidation.errors.length} errors)`,
        stage: "validation",
        errors: secondValidation.errors,
        detail: { depth, modelUsed: repaired.response.model, durationMs },
      },
    };
  }

  /**
   * Replan the current plan into a delta (delegation to ./replan.ts with
   * this planner's deps). See {@link replanCall} for the full contract.
   *
   * @param input - the replan input.
   * @returns the delta + new plan, or a typed failure.
   */
  public replan(input: ReplanInput): Promise<ReplanResult> {
    return replanCall(this.deps, input);
  }

  /**
   * Reflect on a failed step (delegation to ./reflect.ts, small model
   * class). See {@link reflectCall} for the full contract.
   *
   * @param input - the failure context and plan.
   * @returns the reflection text (or the documented deterministic fallback).
   */
  public reflect(input: ReflectInput): Promise<string> {
    return reflectCall({ gateway: this.deps.gateway }, input);
  }

  /**
   * Validate an arbitrary plan with this planner's registry/policy wiring
   * (used by the plan-approval gate when the user edits a proposed plan).
   *
   * @param plan - the plan to validate.
   * @returns the validation result (errors + warnings).
   */
  public validate(plan: Plan): PlanValidationResult {
    return validatePlan(plan, {
      registry: this.deps.registry,
      policyCheck: this.deps.policyCheck,
    });
  }

  // -------------------------------------------------------------------------
  // Depth selection
  // -------------------------------------------------------------------------

  /**
   * Compute the depth decision for a goal, seeding the heuristics with the
   * context's strongest skill match (Spec §6.2: skill affinity pulls toward
   * fast — a known procedure needs no evaluator-optimizer pass).
   */
  private selectDepthFor(goal: string, context: PlannerContext): DepthDecision {
    let skillMatchScore = 0;
    for (const skill of context.skillsDigest ?? []) {
      if (typeof skill.score === "number" && Number.isFinite(skill.score)) {
        skillMatchScore = Math.max(skillMatchScore, skill.score);
      }
    }
    return selectDepth(goal, { skillMatchScore });
  }

  /** Emit `plan.depth_selected` through the events port. */
  private emitDepthSelected(depth: PlanningDepth, reason: string, decision: DepthDecision): void {
    this.deps.events?.depthSelected?.({
      depth,
      reason,
      // SAFETY: DepthSignals is a flat JSON record — fits the payload's
      // `heuristics: Record<string, unknown>` without lossy conversion.
      heuristics: decision.signals as unknown as Record<string, unknown>,
    });
  }

  // -------------------------------------------------------------------------
  // Prompt assembly
  // -------------------------------------------------------------------------

  /**
   * Build the plan-call user message. Order (cache-friendly, Spec §6.3):
   * planner context (stable per run) → tool digest (stable per registry) →
   * worked example (stable constant) → goal (variable — late) → output
   * contract (stable, terminal). No timestamps anywhere near the head.
   */
  private buildPlanUserMessage(goal: string, context: PlannerContext): string {
    const parts: string[] = [];
    parts.push(renderPlannerContext(context, { includeGoal: false }));
    parts.push("");
    parts.push(buildToolDigestBlock(this.deps.registry?.digest() ?? []));
    parts.push("");
    parts.push(buildWorkedExampleBlock());
    parts.push("");
    parts.push(buildGoalBlock(goal));
    parts.push("");
    parts.push(buildOutputContractBlock());
    return parts.join("\n");
  }

  // -------------------------------------------------------------------------
  // Gateway calls
  // -------------------------------------------------------------------------

  /** One plan-shaped call (draft, repair, revision all share the schema). */
  private async callForPlan(
    messages: ChatMessage[],
    note: string,
  ): Promise<
    | { ok: true; response: { output: LLMPlan; model: string; durationMs: number; warnings: string[] } }
    | { ok: false; failure: ModelCallFailure }
  > {
    const result = await this.deps.gateway.call({
      modelClass: "big",
      task: "plan",
      messages,
      schema: LLMPlanSchema,
      temperature: PLANNER_TEMPERATURE,
      maxTokens: PLAN_MAX_OUTPUT_TOKENS,
      cacheGroup: CACHE_GROUP_PLAN,
      note,
    });
    return result;
  }

  /**
   * The critique call (deep mode). Machine validation errors from the draft
   * are attached to the prompt as ground truth so the critic adjudicates
   * judgment issues AND machine findings in one pass. Returns null on
   * gateway failure (deep mode degrades to the draft).
   */
  private async callForCritique(
    goal: string,
    context: PlannerContext,
    draft: LLMPlan,
    machineErrors: PlanIssue[],
  ): Promise<{ output: LLCritique; model: string; durationMs: number } | null> {
    const user = [
      renderPlannerContext(context, { includeGoal: false }),
      "",
      buildToolDigestBlock(this.deps.registry?.digest() ?? []),
      "",
      buildGoalBlock(goal),
      "",
      buildPlanDraftBlock(draft, "Draft plan"),
      ...(machineErrors.length > 0 ? ["", buildValidationErrorsBlock(machineErrors)] : []),
      "",
      "## Task",
      "",
      "Attack the draft plan per your instructions. The machine validation",
      "errors above (when present) are deterministic ground truth — do not",
      "restate them; find what they do NOT cover. Output ONLY the critique JSON.",
    ].join("\n");
    const result = await this.deps.gateway.call({
      modelClass: "big",
      task: "critique",
      messages: [
        { role: "system", content: CRITIC_SYSTEM },
        { role: "user", content: user },
      ],
      schema: LLCritiqueSchema,
      temperature: PLANNER_TEMPERATURE,
      maxTokens: CRITIQUE_MAX_OUTPUT_TOKENS,
      cacheGroup: CACHE_GROUP_CRITIQUE,
      note: "planner.plan.critique",
    });
    if (!result.ok) return null;
    return {
      output: result.response.output,
      model: result.response.model,
      durationMs: result.response.durationMs,
    };
  }

  /**
   * The revision call (deep mode, runs when critique or machine validation
   * found something). The reviser receives the base user message (which
   * already carries the context and goal), the draft, the critique AND the
   * machine errors — one revision fixes both.
   */
  private async callForRevision(
    baseUserMessage: string,
    draft: LLMPlan,
    critique: LLCritique,
    machineErrors: PlanIssue[],
  ): Promise<
    | { ok: true; response: { output: LLMPlan; model: string; durationMs: number; warnings: string[] } }
    | { ok: false }
  > {
    const user = [
      baseUserMessage,
      "",
      buildPlanDraftBlock(draft, "Draft plan"),
      "",
      buildCritiqueBlock(critique),
      ...(machineErrors.length > 0 ? ["", buildValidationErrorsBlock(machineErrors)] : []),
      "",
      "## Task",
      "",
      "Revise the draft per your instructions. The validation errors above (when",
      "present) are deterministic — every one of them must be gone in the revised",
      "plan. Output ONLY the revised plan JSON.",
    ].join("\n");
    const result = await this.deps.gateway.call({
      modelClass: "big",
      task: "plan",
      messages: [
        { role: "system", content: REVISION_SYSTEM },
        { role: "user", content: user },
      ],
      schema: LLMPlanSchema,
      temperature: PLANNER_TEMPERATURE,
      maxTokens: PLAN_MAX_OUTPUT_TOKENS,
      cacheGroup: CACHE_GROUP_PLAN,
      note: "planner.plan.revision",
    });
    return result;
  }

  /** The repair round call: draft + validation errors → corrected plan. */
  private async callForRepair(
    baseUserMessage: string,
    draft: LLMPlan,
    errors: PlanIssue[],
  ): Promise<
    | { ok: true; response: { output: LLMPlan; model: string; durationMs: number; warnings: string[] } }
    | { ok: false; failure: ModelCallFailure }
  > {
    const user = [
      baseUserMessage,
      "",
      buildPlanDraftBlock(draft, "Draft plan (yours — contains validation errors)"),
      "",
      buildValidationErrorsBlock(errors),
      "",
      "## Task",
      "",
      "Fix every listed error. Output ONLY the corrected plan JSON. Keep the goal unchanged.",
    ].join("\n");
    const result = await this.deps.gateway.call({
      modelClass: "big",
      task: "plan",
      messages: [
        { role: "system", content: REPAIR_SYSTEM },
        { role: "user", content: user },
      ],
      schema: LLMPlanSchema,
      temperature: PLANNER_TEMPERATURE,
      maxTokens: PLAN_MAX_OUTPUT_TOKENS,
      cacheGroup: CACHE_GROUP_PLAN,
      note: "planner.plan.repair",
    });
    return result;
  }

  // -------------------------------------------------------------------------
  // Result assembly
  // -------------------------------------------------------------------------

  /** Wrap a successful validation into the ok result + `plan.proposed`. */
  private finishOk(
    plan: Plan,
    depth: PlanningDepth,
    modelUsed: string,
    durationMs: number,
    warnings: string[],
  ): PlannerGenerateOk {
    this.deps.events?.proposed?.({
      // SAFETY: Plan is a JSON document; the event payload declares a record.
      plan: stableStringifyShallow(plan),
      planDigest: contentFingerprint(plan),
      modelUsed,
      durationMs,
    });
    return { ok: true, plan, depth, durationMs, warnings, modelUsed };
  }

  /** Wrap a gateway failure into the typed failure result. */
  private gatewayFailure(
    stage: "draft" | "repair",
    failure: ModelCallFailure,
  ): PlannerGenerateFailure {
    return {
      ok: false,
      failure: {
        code: "planner.gateway_failure",
        message: `planner gateway call failed at stage "${stage}" (${failure.kind}): ${failure.message}`,
        stage,
        detail: { kind: failure.kind },
      },
    };
  }
}

/**
 * Stable shallow-JSON view of a plan for the `plan.proposed` payload: the
 * plan itself (not a string) with keys as-is — `stableStringify` semantics
 * are only needed for the digest, which is computed separately.
 */
function stableStringifyShallow(plan: Plan): Record<string, unknown> {
  // SAFETY: Plan is a plain JSON object; the record view is structural.
  return plan as unknown as Record<string, unknown>;
}
