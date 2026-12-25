// planner/types.ts — public types and ports of the planner module.

/**
 * The planner module's shared vocabulary: context shapes, event ports,
 * policy ports, issue types and the dependency bundle every planner
 * entry point consumes.
 *
 * Spec §6 (planner deep dive) and §3.1 (F1) define the contracts this
 * module implements; this file is where the planner-side vocabulary is
 * pinned so the rest of the module (and the composition root) can import
 * one coherent surface from `planner/index.ts`.
 *
 * Import rules honored here: only `../shared/*`, `../events` (payload
 * shapes) and local `./` files. The gateway is consumed strictly through
 * the {@link IGateway} port — never a concrete provider.
 */

import type { IGateway } from "../shared/gateway";
import type { Plan } from "../shared/plan";
import type { ToolRegistry } from "../shared/tool";
import type { EventPayloadMap } from "../events/schema";

// ---------------------------------------------------------------------------
// Context shapes
// ---------------------------------------------------------------------------

/** One line of the memory digest injected into planner prompts (top-5). */
export interface MemoryDigestLine {
  /** Memory record kind, e.g. `preference`, `fact`, `lesson`, `decision`. */
  kind: string;
  /** One-line, pre-digested content (already compacted by the memory module). */
  content: string;
}

/**
 * One line of the skill digest: a retrieved skill the planner may reuse.
 * Spec §6.3 rule 6: "if a retrieved skill or memory matches a step, use it
 * and say so in the step title."
 */
export interface SkillDigestLine {
  /** Skill name as registered in the skill library (U2). */
  name: string;
  /** One-line description written for the model. */
  description: string;
  /** Retrieval affinity score in [0, 1]; higher = stronger match. */
  score: number;
}

/**
 * The planner's view of the world at planning time (Spec §6.3: the planner
 * prompt contains the context summary, tool digest and goal).
 *
 * Everything in here is ALREADY compacted by the context engine — the
 * planner never receives raw observations, only digests and pointers.
 * `renderPlannerContext` (./contextBlock.ts) renders this deterministically.
 */
export interface PlannerContext {
  /**
   * The authoritative goal text. Restated here so every prompt builder can
   * re-state the goal at the top (Spec §6.6 anti-drift guardrail) without a
   * second parameter drifting out of sync with the first.
   */
  goal: string;
  /** Absolute workspace root — tools resolve relative paths against it. */
  workspaceRoot: string;
  /** Top-5 memory lines, ranked by the memory engine; one line each. */
  memoryDigest: MemoryDigestLine[];
  /** Skills retrieved for this goal (possibly empty), ranked by score. */
  skillsDigest: SkillDigestLine[];
  /**
   * Compact `seq type digest` lines for recent run events, last 20.
   * Example: `#000042 step.observation s3 fs.read ok 812B`.
   */
  recentEvents: string[];
  /** Current living todo.md content, if one exists (Spec §3.3 protocol). */
  todoMd?: string;
}

// ---------------------------------------------------------------------------
// Event ports — callbacks matching the plan.* event payload shapes
// ---------------------------------------------------------------------------

/** Payload shape of the `plan.depth_selected` event. */
export type PlanDepthSelectedEvent = EventPayloadMap["plan.depth_selected"];
/** Payload shape of the `plan.proposed` event. */
export type PlanProposedEvent = EventPayloadMap["plan.proposed"];
/** Payload shape of the `plan.validation_failed` event. */
export type PlanValidationFailedEvent = EventPayloadMap["plan.validation_failed"];
/** Payload shape of the `plan.replanned` event (emitted by the replan path). */
export type PlanReplannedEvent = EventPayloadMap["plan.replanned"];

/**
 * Event sink for the planner. The runtime wires this to the EventLedger;
 * the planner itself only knows the callback shapes. Methods are optional
 * so a partial sink (or `{}`) is a valid wiring.
 *
 * Callbacks are invoked synchronously after the corresponding state change;
 * a throwing sink surfaces to the run loop (the ledger append is itself the
 * audit point — the planner never swallows sink errors).
 */
export interface PlannerEvents {
  /** Fires when a planning depth has been chosen (auto mode or explicit). */
  depthSelected?(payload: PlanDepthSelectedEvent): void;
  /** Fires when a plan passed validation and is proposed for approval. */
  proposed?(payload: PlanProposedEvent): void;
  /** Fires when a plan failed validation after its repair round. */
  validationFailed?(payload: PlanValidationFailedEvent): void;
  /** Fires when a replan produced a validated plan delta. */
  replanned?(payload: PlanReplannedEvent): void;
}

// ---------------------------------------------------------------------------
// Policy pre-check port
// ---------------------------------------------------------------------------

/** One policy violation found during plan pre-check (Spec §6.4 check 5). */
export interface PlanPolicyViolation {
  /** Stable machine code, e.g. `policy.forbidden_tool`, `policy.path_escape`. */
  code: string;
  /** Human-readable explanation surfaced in the repair round or to the user. */
  message: string;
  /** Offending step, when the violation is step-scoped. */
  stepId?: string;
}

/**
 * Port for the governance policy engine's plan-level pre-check. Failing at
 * planning time (not mid-execution) is the deliberate UX: "a far better user
 * experience than aborting at step 7 of 10" (Spec §6.4).
 *
 * Implemented by the governance module; the planner only sees this narrow
 * synchronous surface. `evaluate` must be pure — it never performs I/O.
 */
export interface PlanPolicyCheck {
  /**
   * Evaluate a candidate plan against deny rules and policy constraints.
   *
   * @param plan - the normalized plan to inspect; never mutated.
   * @returns violations — empty means the plan is policy-clean.
   */
  evaluate(plan: Plan): { violations: PlanPolicyViolation[] };
}

// ---------------------------------------------------------------------------
// Validation issues
// ---------------------------------------------------------------------------

/** Severity of a plan issue. `warn` issues are informational and never fail. */
export type PlanIssueSeverity = "error" | "warn";

/**
 * A single finding produced by plan validation (./validate.ts) or by plan
 * delta application (./replan.ts). Mirrors the `plan.validation_failed`
 * payload fields so issues can flow to events without translation.
 */
export interface PlanIssue {
  /** Stable machine code, e.g. `plan.cycle`, `plan.unknown_tool`, `ref.unverifiable`. */
  code: string;
  /** Human-readable explanation (also fed verbatim into repair prompts). */
  message: string;
  /** Dotted path into the plan document, e.g. `steps[2].args.path`. */
  path?: string;
  /** Offending step id, when the issue is step-scoped. */
  stepId?: string;
  /** `error` issues fail validation; `warn` issues are surfaced but pass. */
  severity: PlanIssueSeverity;
}

// ---------------------------------------------------------------------------
// Planner failure envelope
// ---------------------------------------------------------------------------

/** Where in the planner pipeline a failure occurred — for routing and UI. */
export type PlannerFailureStage =
  | "depth"
  | "draft"
  | "critique"
  | "revision"
  | "repair"
  | "validation"
  | "replan"
  | "reflect";

/**
 * Operational failure envelope returned (never thrown) by planner entry
 * points when a plan cannot be produced. Callers branch on `code` to decide
 * between retry, degradation and surfacing to the user.
 */
export interface PlannerFailure {
  /** Stable machine code, e.g. `planner.gateway_failure`, `planner.validation_failed`. */
  code: string;
  /** Human-readable summary of what went wrong. */
  message: string;
  /** Pipeline stage that produced the failure. */
  stage: PlannerFailureStage;
  /** Structured issues (validation errors, delta rejections) when available. */
  errors?: PlanIssue[];
  /** Additional structured context (gateway failure kind, model, etc.). */
  detail?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// The planner dependency bundle
// ---------------------------------------------------------------------------

/**
 * Everything the planner needs injected. The engine core is pure — no
 * `Date.now`, no direct model access, no globals — so all environment
 * capabilities arrive here.
 *
 * `registry` and `policyCheck` are optional: without a registry the planner
 * cannot build the tool digest and validation skips tool-contract checks
 * (structural checks still run); without a policy check the policy stage is
 * skipped. Production wiring always provides both.
 */
export interface PlannerDeps {
  /** The model gateway port — all model traffic flows through it. */
  gateway: IGateway;
  /** Optional event sink for `plan.*` events; defaults to no-op. */
  events?: PlannerEvents;
  /** Injected clock (ISO string) for `plan.createdAt`; never `Date.now` inline. */
  clock: () => string;
  /**
   * Tool registry — used for the prompt digest and tool-contract validation.
   * Optional; planning without a registry is degraded but functional.
   */
  registry?: ToolRegistry;
  /**
   * Policy pre-check port; optional. When absent, the policy validation
   * stage is skipped (the permission gate still runs at execution time).
   */
  policyCheck?: PlanPolicyCheck;
}
