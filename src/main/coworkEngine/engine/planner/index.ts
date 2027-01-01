// planner/index.ts — the planner module's public barrel.

/**
 * The planner module surface (Spec §3.1 F1, §6). The composition root and
 * the runtime import planner capabilities exclusively from here; internal
 * files may be restructured without breaking consumers.
 *
 * Surface map:
 *
 * - `createPlanner` / `Planner` — the facade (generate / replan / reflect).
 * - Depth selection — `selectDepth` + types.
 * - Prompts — stable system blocks + deterministic builders.
 * - Schema + normalization — `LLMPlanSchema`, `normalizePlan`, critique schema.
 * - Validation — `validatePlan`, `validateArgsWithRefs`, `planIssuesToPayload`.
 * - Refs — `collectRefs`, `refStep`, `stripRefs`, `remapRefs`.
 * - Replanning — `replan`, `applyDelta`, `toPlanDelta`, delta schemas/types.
 * - Reflection — `reflect`.
 * - Staleness — `planStaleness`.
 * - Context rendering — `renderPlannerContext`, `renderPlanSummary`.
 * - Ports & types — `PlannerDeps`, `PlannerEvents`, `PlanPolicyCheck`, ...
 */

// -- facade & factory ---------------------------------------------------------
export { Planner } from "./generate";
export type {
  PlannerGenerateInput,
  PlannerGenerateOk,
  PlannerGenerateFailure,
  PlannerGenerateResult,
} from "./generate";
export { createPlanner, defaultPlannerClock, permissivePolicyCheck, noOpPlannerEvents } from "./createPlanner";
export type { CreatePlannerInit } from "./createPlanner";

// -- ports & shared types ------------------------------------------------------
export type {
  MemoryDigestLine,
  SkillDigestLine,
  PlannerContext,
  PlannerEvents,
  PlanPolicyCheck,
  PlanPolicyViolation,
  PlanIssue,
  PlanIssueSeverity,
  PlannerFailure,
  PlannerFailureStage,
  PlannerDeps,
  PlanDepthSelectedEvent,
  PlanProposedEvent,
  PlanValidationFailedEvent,
  PlanReplannedEvent,
} from "./types";

// -- depth selection ------------------------------------------------------------
export {
  selectDepth,
  describeDepthRules,
  DEPTH_ACTION_VERBS,
  DEPTH_BLAST_RADIUS_PATTERNS,
  DEPTH_NOVELTY_MARKERS,
  DEPTH_LIST_MARKER_PATTERNS,
} from "./depth";
export type { DepthDecision, DepthHeuristics, DepthSignals, DepthRuleDescription } from "./depth";

// -- prompts (stable blocks + deterministic builders) -----------------------------
export {
  PLANNER_SYSTEM,
  CRITIC_SYSTEM,
  REPAIR_SYSTEM,
  REVISION_SYSTEM,
  REPLAN_SYSTEM,
  REFLECT_SYSTEM,
  buildContextBlock,
  buildToolDigestBlock,
  buildGoalBlock,
  buildPlanDraftBlock,
  buildCritiqueBlock,
  buildValidationErrorsBlock,
  buildOutputContractBlock,
  buildWorkedExampleBlock,
  buildFailureContextBlock,
  buildReflectionBlock,
  buildPlanSummaryBlock,
  buildDeltaContractBlock,
  renderDeltaSummary,
} from "./prompts";

// -- LLM output schemas + normalization ---------------------------------------------
export {
  LLMPlanSchema,
  LLMStepSchema,
  LLMCheckSchema,
  LLCritiqueSchema,
  TOOL_VERSION_ARG_KEY,
  parseLLMPlan,
  normalizePlan,
  normalizeLLMStep,
} from "./planSchema";
export type {
  LLMPlan,
  LLMStep,
  LLMCheck,
  LLCritique,
  NormalizePlanMeta,
  NormalizePlanResult,
} from "./planSchema";

// -- validation ------------------------------------------------------------------------
export {
  validatePlan,
  validatePlanStructure,
  validateDependencyGraph,
  validatePolicy,
  computeTopologicalAncestors,
  planIssuesToPayload,
  MAX_PLAN_STEPS,
  MAX_STEP_TITLE_LENGTH,
  MAX_GOAL_LENGTH,
} from "./validate";
export type {
  PlanValidationDeps,
  PlanValidationOk,
  PlanValidationFailed,
  PlanValidationResult,
} from "./validate";
export {
  validateToolContracts,
  validateRefs,
  validateChecks,
  validateArgsWithRefs,
} from "./validateTools";
export type { ArgsValidationResult } from "./validateTools";
export {
  explainPlanIssue,
  describeValidationResult,
  PLAN_ISSUE_GLOSSARY,
  PLAN_MUTATORS,
  mutatePlan,
} from "./issues";
export type { PlanIssueExplanation, PlanMutator } from "./issues";

// -- $ref utilities ------------------------------------------------------------------------
export {
  collectRefs,
  refStep,
  refFieldPath,
  isExactRef,
  stripRefs,
  removeRefKeys,
  remapRefs,
  REF_SENTINEL,
} from "./refs";
export type { CollectedRef, RefKind } from "./refs";

// -- replanning -------------------------------------------------------------------------------
export { replan, buildReplanUserMessage } from "./replan";
export type {
  ReplanInput,
  ReplanResult,
  ReplanOk,
  ReplanFailure,
  ReplanTrigger,
  ReplanFailureContext,
} from "./replan";
export {
  applyDelta,
  toPlanDelta,
  LLMDeltaSchema,
  LLMDeltaOpSchema,
  LLMDeltaAddOpSchema,
  LLMDeltaRemoveOpSchema,
  LLMDeltaModifyOpSchema,
  LLMDeltaRestatusOpSchema,
  PATCHABLE_STEP_FIELDS,
} from "./delta";
export type { ApplyDeltaResult, LLMDelta } from "./delta";

// -- reflection --------------------------------------------------------------------------------
export { reflect, reflectWithMetadata, buildReflectUserMessage, buildFallbackReflection } from "./reflect";
export type { ReflectInput, ReflectDeps, ReflectOutcome } from "./reflect";
export {
  REFLECT_OBSERVATION_MAX_CHARS,
  REFLECT_OUTPUT_MAX_CHARS,
} from "./reflect";

// -- staleness + replan policy -------------------------------------------------------------------
export {
  planStaleness,
  countExecutedSteps,
  evaluateReplanPolicy,
  stepIsRetryable,
  PLAN_STALENESS_THRESHOLD,
  MAX_STEP_ATTEMPTS_BEFORE_REPLAN,
  MAX_REPLANS_PER_RUN,
} from "./staleness";
export type { PlanStalenessResult, ReplanPolicyInput, ReplanPolicyDecision } from "./staleness";

// -- context rendering ----------------------------------------------------------------------------
export {
  renderPlannerContext,
  renderPlanSummary,
  renderStepSummaryLine,
  formatMemoryLine,
  formatSkillLine,
  formatRecentEventLine,
  clipTodoMd,
  normalizePlannerContext,
  MEMORY_DIGEST_MAX_LINES,
  RECENT_EVENT_MAX_LINES,
  TODO_MD_MAX_CHARS,
} from "./contextBlock";
export type { RenderContextOptions } from "./contextBlock";
