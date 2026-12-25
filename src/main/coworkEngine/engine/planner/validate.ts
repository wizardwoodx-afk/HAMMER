// planner/validate.ts — deterministic plan validation (Spec §6.4).

/**
 * The plan validator: deterministic code that runs before any execution and
 * catches what the model gets wrong. A plan that fails validation never
 * reaches the executor — it goes back to the model for ONE repair round
 * (./generate.ts) and then to the user.
 *
 * This file owns the STRUCTURAL checks and the orchestrator:
 *
 * 1. {@link validatePlanStructure} — duplicates, sizes, enum validity.
 * 2. {@link validateDependencyGraph} — acyclicity (shared topologicalSort),
 *    unknown/self dependencies.
 * 3. {@link validatePolicy} — injected `PlanPolicyCheck` pre-check (fail at
 *    planning, not mid-execution).
 *
 * The tool-aware stages live in ./validateTools.ts (args vs tool schemas
 * with `$refs` allowed, registry contracts, ref targets, check
 * feasibility); the human-facing issue catalog lives in ./issues.ts.
 * {@link validatePlan} runs everything in fixed order: structure → graph →
 * tools → refs → checks → policy. `warn`-severity issues are returned but
 * never fail the plan.
 */

import type { Plan } from "../shared/plan";
import { topologicalSort } from "../shared/plan";
import type { ToolRegistry } from "../shared/tool";
import { ValidationError } from "../shared/errors";
import { isExactRef } from "./refs";
import type { PlanIssue, PlanPolicyCheck } from "./types";
import { makeIssue, makeWarnIssue } from "./validateTools";
import { validateChecks, validateRefs, validateToolContracts } from "./validateTools";

// ---------------------------------------------------------------------------
// Limits (fixed, shared with prompts and tests)
// ---------------------------------------------------------------------------

/** Hard cap on plan steps — beyond this the goal must be decomposed further. */
export const MAX_PLAN_STEPS = 32;
/** Step title length cap (Plan schema enforces 80; this is the same rule). */
export const MAX_STEP_TITLE_LENGTH = 80;
/** Plan goal length cap. */
export const MAX_GOAL_LENGTH = 4000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Dependencies of validation; both optional (see PlannerDeps for why). */
export interface PlanValidationDeps {
  /** Tool registry; when absent, tool-contract checks are skipped. */
  registry?: ToolRegistry;
  /** Policy pre-check port; when absent, the policy stage is skipped. */
  policyCheck?: PlanPolicyCheck;
}

/** Successful validation: no errors; warnings may still be present. */
export interface PlanValidationOk {
  ok: true;
  /** Non-fatal findings (e.g. `ref.unverifiable`) — surfaced, not blocking. */
  warnings: PlanIssue[];
}

/** Failed validation: at least one error-severity issue. */
export interface PlanValidationFailed {
  ok: false;
  /** Fatal issues — every one must be fixed (fed to the repair round). */
  errors: PlanIssue[];
  /** Non-fatal findings accompanying the failure. */
  warnings: PlanIssue[];
}

/** The result of {@link validatePlan}. */
export type PlanValidationResult = PlanValidationOk | PlanValidationFailed;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Defensive structural probe: a Plan arriving here must be plan-shaped. */
function assertPlanShape(plan: Plan): void {
  if (plan === null || typeof plan !== "object") {
    throw new ValidationError("plan.malformed", "validatePlan received a non-object plan");
  }
  if (!Array.isArray(plan.steps)) {
    throw new ValidationError("plan.malformed", "validatePlan received a plan without a steps array");
  }
  if (typeof plan.goal !== "string") {
    throw new ValidationError("plan.malformed", "validatePlan received a plan without a goal string");
  }
}

/** Valid statuses/risk levels per the shared plan schema (runtime probe). */
const VALID_RISK_LEVELS: ReadonlySet<string> = new Set(["low", "medium", "high"]);
const VALID_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "ready",
  "running",
  "done",
  "failed",
  "skipped",
  "awaiting_approval",
]);
const VALID_CHECK_KINDS: ReadonlySet<string> = new Set([
  "command_exit_zero",
  "file_exists",
  "file_contains",
  "file_absent",
  "schema_valid",
  "test_pass",
  "diff_reviewed",
  "output_nonempty",
  "custom",
]);

// ---------------------------------------------------------------------------
// Check 1 — structure
// ---------------------------------------------------------------------------

/**
 * Structural checks: goal present, steps non-empty and within
 * {@link MAX_PLAN_STEPS}, unique step ids, title/risk/status enum validity,
 * attempts sanity, per-step check id uniqueness.
 *
 * These run even when a registry is absent — a structurally broken plan is
 * broken regardless of tools.
 *
 * @param plan - the plan to inspect.
 * @returns error-severity issues (never warnings).
 */
export function validatePlanStructure(plan: Plan): PlanIssue[] {
  const issues: PlanIssue[] = [];

  if (plan.goal.trim().length === 0) {
    issues.push(makeIssue("plan.empty_goal", "Plan goal is empty"));
  }
  if (plan.goal.length > MAX_GOAL_LENGTH) {
    issues.push(
      makeIssue(
        "plan.goal_too_long",
        `Plan goal is ${plan.goal.length} chars (max ${MAX_GOAL_LENGTH})`,
      ),
    );
  }
  if (plan.steps.length === 0) {
    issues.push(
      makeIssue("plan.empty_plan", "Plan has no steps — even a single llm.reason step is required"),
    );
  }
  if (plan.steps.length > MAX_PLAN_STEPS) {
    issues.push(
      makeIssue(
        "plan.too_many_steps",
        `Plan has ${plan.steps.length} steps (max ${MAX_PLAN_STEPS}) — decompose or defer to openQuestions`,
      ),
    );
  }

  const seenIds = new Set<string>();
  for (const step of plan.steps) {
    if (typeof step.id !== "string" || step.id.length === 0) {
      issues.push(makeIssue("plan.invalid_step_id", `Step "${step.title}" has an empty id`));
      continue;
    }
    if (seenIds.has(step.id)) {
      issues.push(
        makeIssue("plan.duplicate_step_id", `Duplicate step id "${step.id}"`, { stepId: step.id }),
      );
    }
    seenIds.add(step.id);

    if (step.title.length > MAX_STEP_TITLE_LENGTH) {
      issues.push(
        makeIssue(
          "plan.title_too_long",
          `Step ${step.id} title is ${step.title.length} chars (max ${MAX_STEP_TITLE_LENGTH})`,
          { stepId: step.id, path: `${step.id}.title` },
        ),
      );
    }
    if (!VALID_RISK_LEVELS.has(step.riskLevel)) {
      issues.push(
        makeIssue(
          "plan.invalid_risk_level",
          `Step ${step.id} has invalid riskLevel "${String(step.riskLevel)}"`,
          { stepId: step.id, path: `${step.id}.riskLevel` },
        ),
      );
    }
    if (!VALID_STATUSES.has(step.status)) {
      issues.push(
        makeIssue(
          "plan.invalid_status",
          `Step ${step.id} has invalid status "${String(step.status)}"`,
          { stepId: step.id, path: `${step.id}.status` },
        ),
      );
    }
    if (!Number.isInteger(step.attempts) || step.attempts < 0) {
      issues.push(
        makeIssue(
          "plan.invalid_attempts",
          `Step ${step.id} has invalid attempts ${String(step.attempts)}`,
          { stepId: step.id, path: `${step.id}.attempts` },
        ),
      );
    }
    if (typeof step.action !== "string" || step.action.length === 0) {
      issues.push(
        makeIssue("plan.invalid_action", `Step ${step.id} has an empty action`, { stepId: step.id }),
      );
    }

    const checkIds = new Set<string>();
    for (const check of step.checks) {
      if (typeof check.id !== "string" || check.id.length === 0) {
        issues.push(
          makeIssue("plan.invalid_check_id", `Step ${step.id} has a check without an id`, {
            stepId: step.id,
          }),
        );
        continue;
      }
      if (checkIds.has(check.id)) {
        issues.push(
          makeIssue(
            "plan.duplicate_check_id",
            `Step ${step.id} has duplicate check id "${check.id}"`,
            { stepId: step.id, path: `${step.id}.checks` },
          ),
        );
      }
      checkIds.add(check.id);
      if (!VALID_CHECK_KINDS.has(check.kind)) {
        issues.push(
          makeIssue(
            "plan.invalid_check_kind",
            `Step ${step.id} check ${check.id} has invalid kind "${String(check.kind)}"`,
            { stepId: step.id, path: `${step.id}.checks.${check.id}.kind` },
          ),
        );
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Check 2 — dependency graph
// ---------------------------------------------------------------------------

/**
 * Dependency-graph checks: every `dependsOn` id exists, no step depends on
 * itself, and the graph is acyclic (via the shared `topologicalSort`, whose
 * cycle report is surfaced verbatim).
 *
 * @param plan - the plan to inspect.
 * @returns error-severity issues.
 */
export function validateDependencyGraph(plan: Plan): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const idSet = new Set(plan.steps.map((s) => s.id));

  for (const step of plan.steps) {
    for (const dep of step.dependsOn) {
      if (dep === step.id) {
        issues.push(
          makeIssue("plan.self_dependency", `Step ${step.id} depends on itself`, { stepId: step.id }),
        );
      } else if (!idSet.has(dep)) {
        issues.push(
          makeIssue("plan.unknown_dependency", `Step ${step.id} depends on unknown step "${dep}"`, {
            stepId: step.id,
            path: `${step.id}.dependsOn`,
          }),
        );
      }
    }
  }

  const topo = topologicalSort(plan.steps);
  if (topo.cycle.length > 0) {
    issues.push(
      makeIssue("plan.cycle", `Plan graph contains a cycle: ${topo.cycle.join(" → ")}`, {
        path: "steps",
      }),
    );
  }
  return issues;
}

/**
 * Compute the transitive ancestors of every step over `dependsOn` edges
 * (only edges to existing steps are followed). Cycles are tolerated: a node
 * currently on the DFS stack contributes nothing (the cycle itself is
 * reported by {@link validateDependencyGraph}).
 *
 * @param steps - steps with `id` and `dependsOn`.
 * @returns map step id → set of all transitive dependency ids.
 */
export function computeTopologicalAncestors(
  steps: ReadonlyArray<{ id: string; dependsOn: string[] }>,
): Map<string, Set<string>> {
  const byId = new Map(steps.map((s) => [s.id, s] as const));
  const memo = new Map<string, Set<string>>();

  const ancestorsOf = (id: string, visiting: Set<string>): Set<string> => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return new Set(); // cycle guard — reported elsewhere
    visiting.add(id);
    const result = new Set<string>();
    const node = byId.get(id);
    if (node !== undefined) {
      for (const dep of node.dependsOn) {
        if (!byId.has(dep)) continue; // unknown dep — reported elsewhere
        result.add(dep);
        for (const far of ancestorsOf(dep, visiting)) result.add(far);
      }
    }
    visiting.delete(id);
    memo.set(id, result);
    return result;
  };

  for (const step of steps) {
    ancestorsOf(step.id, new Set());
  }
  return memo;
}

// ---------------------------------------------------------------------------
// Check 6 — policy pre-check
// ---------------------------------------------------------------------------

/**
 * Run the injected policy pre-check and surface every violation as an error
 * (Spec §6.4: "no step violates a deny policy — fail at planning, not
 * mid-execution").
 *
 * @param plan - the plan to inspect.
 * @param policyCheck - the governance port.
 * @returns error-severity issues (empty when the port is not injected).
 */
export function validatePolicy(plan: Plan, policyCheck?: PlanPolicyCheck): PlanIssue[] {
  if (policyCheck === undefined) return [];
  const { violations } = policyCheck.evaluate(plan);
  return violations.map((v) =>
    makeIssue(
      "plan.policy_violation",
      `Policy violation (${v.code}): ${v.message}`,
      v.stepId !== undefined ? { stepId: v.stepId, path: `${v.stepId}.*` } : {},
    ),
  );
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/** Dedupe issues by identity fields, preserving first-seen order. */
function dedupeIssues(all: PlanIssue[]): PlanIssue[] {
  const seen = new Set<string>();
  const out: PlanIssue[] = [];
  for (const i of all) {
    const key = `${i.severity}|${i.code}|${i.stepId ?? ""}|${i.path ?? ""}|${i.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(i);
  }
  return out;
}

/**
 * Validate a plan deterministically. Runs every check in fixed order
 * (structure → graph → tools → refs → checks → policy); a plan is valid
 * iff zero error-severity issues were produced. Warnings never fail.
 *
 * @param plan - the normalized plan (malformed plans throw — that is a
 *   programmer error, not a validation failure).
 * @param deps - registry and policy port, both optional (degraded mode).
 * @returns `{ ok: true, warnings }` or `{ ok: false, errors, warnings }`.
 * @example
 * ```ts
 * const result = validatePlan(plan, { registry, policyCheck });
 * if (!result.ok) emit.validationFailed(planIssuesToPayload(result.errors));
 * ```
 */
export function validatePlan(plan: Plan, deps: PlanValidationDeps = {}): PlanValidationResult {
  assertPlanShape(plan);

  const errors: PlanIssue[] = [];
  const warnings: PlanIssue[] = [];

  errors.push(...validatePlanStructure(plan));
  errors.push(...validateDependencyGraph(plan));

  if (deps.registry !== undefined) {
    const toolResult = validateToolContracts(plan, deps.registry);
    errors.push(...toolResult.issues);
    warnings.push(...toolResult.warnings);
  }

  const refResult = validateRefs(plan, computeTopologicalAncestors(plan.steps), deps.registry);
  errors.push(...refResult.issues);
  warnings.push(...refResult.warnings);

  errors.push(...validateChecks(plan, deps.registry));
  errors.push(...validatePolicy(plan, deps.policyCheck));
  errors.push(...validateNoTemplateSyntax(plan));

  const dedupedErrors = dedupeIssues(errors);
  const dedupedWarnings = dedupeIssues(warnings);
  if (dedupedErrors.length === 0) {
    return { ok: true, warnings: dedupedWarnings };
  }
  return { ok: false, errors: dedupedErrors, warnings: dedupedWarnings };
}

// ---------------------------------------------------------------------------
// Template-syntax guard
// ---------------------------------------------------------------------------

/**
 * Reject template-engine syntax in string args ({{handlebars}}, <% ejs %>).
 *
 * WHY a hard error, not a warning (design review): the executor evaluates NO
 * template engine — such text would be written to files verbatim, producing
 * broken artifacts that only the outer verifier catches AFTER burning a full
 * execute cycle. Failing at validation routes the plan through the repair
 * round where the model must write LITERAL content (with embedded $refs for
 * dynamic values) — one cheap model call instead of a wasted execution.
 *
 * @param plan - the plan to inspect.
 * @returns up to 5 errors, one per offending arg path.
 */
export function validateNoTemplateSyntax(plan: Plan): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const patterns: Array<{ re: RegExp; engine: string }> = [
    { re: /\{\{[^}\n]{1,120}\}\}/, engine: "handlebars" },
    { re: /<%[^%\n]{1,120}%>/, engine: "ejs" },
  ];
  const scan = (value: unknown, path: string, stepId: string): void => {
    if (issues.length >= 5) return;
    if (typeof value === "string") {
      for (const p of patterns) {
        if (p.re.test(value)) {
          issues.push(
            makeIssue(
              "plan.template_syntax",
              `Step ${stepId} arg "${path}" contains ${p.engine} template syntax — the executor evaluates NO template engine; write LITERAL content and use embedded $refs for dynamic values`,
              { stepId, path: `${stepId}.args.${path}` },
            ),
          );
          return;
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => scan(v, `${path}[${i}]`, stepId));
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        scan(v, path ? `${path}.${k}` : k, stepId);
      }
    }
  };
  for (const step of plan.steps) {
    scan(step.args, "", step.id);
    if (issues.length >= 5) break;
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Payload mapping
// ---------------------------------------------------------------------------

/**
 * Map validation issues to the `plan.validation_failed` event payload shape
 * (events/schema.ts): step ids fold into the path so the payload stays
 * within its declared fields.
 *
 * @param errors - the issues to map (error and/or warn severity).
 * @returns the payload object matching `PlanValidationFailedPayload`.
 */
export function planIssuesToPayload(
  errors: ReadonlyArray<PlanIssue>,
): { errors: Array<{ code: string; message: string; path?: string }> } {
  return {
    errors: errors.map((e) => ({
      code: e.code,
      message: e.message,
      path: e.path ?? (e.stepId !== undefined ? `steps.${e.stepId}` : undefined),
    })),
  };
}

/** Warn-issue factory re-export for sibling modules (single definition). */
export { makeWarnIssue };

/** Re-exported for callers that want the ref predicate alongside validation. */
export { isExactRef };
