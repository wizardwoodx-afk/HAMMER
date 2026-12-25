// planner/issues.ts — the plan issue catalog: glossary, explanations, fuzz mutators.

/**
 * The issue-side companion of validation (./validate.ts, ./validateTools.ts):
 *
 * - {@link PLAN_ISSUE_GLOSSARY} / {@link explainPlanIssue} — every issue
 *   code the planner can emit, mapped to a user-facing summary and a fix
 *   hint. The plan-review UI renders these instead of raw messages.
 * - {@link describeValidationResult} — a validation result as markdown
 *   (errors and warnings separated, glossary annotations inline).
 * - {@link PLAN_MUTATORS} / {@link mutatePlan} — the named mutation catalog
 *   for validation fuzzing (Spec §6.9: "mutation-test the validator —
 *   inject cycles, dangling refs, schema-violating args, check-less
 *   mutations; the validator must reject all of them"). Each mutator
 *   carries the issue code the validator must produce, so the fuzz test is
 *   a table, not prose.
 */

import type { Plan } from "../shared/plan";
import type { PlanIssue } from "./types";
import type { PlanValidationResult } from "./validate";
import { MAX_PLAN_STEPS } from "./validate";

// ---------------------------------------------------------------------------
// Issue glossary — machine codes to human explanations
// ---------------------------------------------------------------------------

/** One glossary entry: what the code means and how to fix it. */
export interface PlanIssueExplanation {
  /** One-line, user-facing summary of the problem. */
  summary: string;
  /** Concrete fix hint (shown in the plan-review UI and repair prompts). */
  fix: string;
}

/**
 * The planner issue-code glossary. Every code this module (and the delta
 * application in ./replan.ts) can emit, mapped to a human explanation and
 * a fix hint. The plan-review UI renders these instead of raw messages;
 * keeping the mapping beside the emitters means it can never go stale by
 * accident (a code missing here falls back to a generic entry, and the
 * exhaustiveness test catches it).
 */
export const PLAN_ISSUE_GLOSSARY: Readonly<Record<string, PlanIssueExplanation>> = {
  "plan.empty_goal": {
    summary: "The plan has no goal text.",
    fix: "Plans are goal-scoped — provide the goal the planner was given.",
  },
  "plan.goal_too_long": {
    summary: "The goal exceeds the 4000-character cap.",
    fix: "Move detail into workspace files and reference them by path.",
  },
  "plan.empty_plan": {
    summary: "The plan has no steps.",
    fix: "Add at least one step (a single llm.reason step is valid).",
  },
  "plan.too_many_steps": {
    summary: "The plan exceeds the 32-step cap.",
    fix: "Decompose: keep the first 32 steps and defer the rest to openQuestions.",
  },
  "plan.duplicate_step_id": {
    summary: "Two steps share an id.",
    fix: "Step ids must be unique s1..sN; renumber and remap dependsOn/$refs.",
  },
  "plan.invalid_step_id": {
    summary: "A step has an empty id.",
    fix: "Assign canonical ids s1..sN in order.",
  },
  "plan.title_too_long": {
    summary: "A step title exceeds 80 characters.",
    fix: "Shorten the title; put detail in `rationale`.",
  },
  "plan.invalid_risk_level": {
    summary: "A step riskLevel is not low/medium/high.",
    fix: "Choose the honest level; high steps require human approval.",
  },
  "plan.invalid_status": {
    summary: "A step status is not one of the seven allowed values.",
    fix: "Use the StepStatus enum; status changes go through restatus ops only.",
  },
  "plan.invalid_attempts": {
    summary: "A step attempts count is not a non-negative integer.",
    fix: "Attempts start at 0 and are incremented by the executor only.",
  },
  "plan.invalid_action": {
    summary: "A step action is empty.",
    fix: "Use a registry tool name, `llm.reason`, or `skill.<name>`.",
  },
  "plan.invalid_check_id": {
    summary: "A check has no id.",
    fix: "Check ids are c1..cN within each step.",
  },
  "plan.duplicate_check_id": {
    summary: "Two checks on one step share an id.",
    fix: "Renumber the step's checks c1..cN.",
  },
  "plan.invalid_check_kind": {
    summary: "A check kind is outside the closed vocabulary.",
    fix: "Use one of the nine documented kinds (or `custom` with a rubric).",
  },
  "plan.self_dependency": {
    summary: "A step depends on itself.",
    fix: "Remove the self-edge; a step never needs its own output first.",
  },
  "plan.unknown_dependency": {
    summary: "A dependsOn entry references a step that does not exist.",
    fix: "Fix the id, or add the missing step.",
  },
  "plan.cycle": {
    summary: "The step graph contains a dependency cycle.",
    fix: "Break the cycle by reordering edges — the DAG must sort topologically.",
  },
  "plan.unknown_tool": {
    summary: "A step uses a tool that is not in the registry.",
    fix: "Use exactly the names from the tool digest, or `llm.reason`/`skill.<name>`.",
  },
  "plan.tool_version_mismatch": {
    summary: "A pinned tool version is not what the registry has.",
    fix: "Drop the `__toolVersion` pin or pin the registry's current version.",
  },
  "plan.tool_version_invalid": {
    summary: "A `__toolVersion` pin is not a string.",
    fix: "Pin versions as semver strings.",
  },
  "plan.args_invalid": {
    summary: "Step args do not satisfy the tool's schema (beyond $ref slots).",
    fix: "Match the tool's documented arg shape; use $refs only for values a dependency produces.",
  },
  "plan.ref_malformed": {
    summary: "A $ref is not a well-formed `$stepId.field.path` token.",
    fix: "Rewrite the value as exactly one $ref token.",
  },
  "plan.ref_unknown_step": {
    summary: "A $ref targets a step that is not in the plan.",
    fix: "Reference an existing step id (sN).",
  },
  "plan.ref_not_dependency": {
    summary: "A $ref targets a step that is not a declared dependency.",
    fix: "Add the producing step to dependsOn (directly or transitively).",
  },
  "plan.ref_field_not_documented": {
    summary: "A $ref binds a field the producing tool does not document.",
    fix: "Reference a field from the tool's resultDoc, or bind the whole result.",
  },
  "ref.unverifiable": {
    summary: "A $ref cannot be statically verified (informational).",
    fix: "No action — the executor verifies the bound value at dispatch time.",
  },
  "ref.embedded": {
    summary: "A $ref is embedded inside a longer string (cannot bind).",
    fix: "Move the $ref to its own field; the executor binds whole values only.",
  },
  "plan.check_spec_missing_fields": {
    summary: "A check spec lacks the fields its kind requires.",
    fix: "Fill the required spec fields for that check kind.",
  },
  "plan.check_spec_invalid": {
    summary: "A check spec field has the wrong shape.",
    fix: "Check the kind's contract (command arrays, positive timeouts, ...).",
  },
  "plan.missing_strict_check": {
    summary: "A world-changing step has no strict check.",
    fix: "Add at least one mechanically verifiable strict check.",
  },
  "plan.policy_violation": {
    summary: "A governance policy rule rejects this plan.",
    fix: "Remove or rework the violating step per the policy message.",
  },
  "plan.delta_unknown_step": {
    summary: "A delta op references a step that does not exist.",
    fix: "Re-emit the delta against the current plan summary.",
  },
  "plan.delta_forbidden_patch_field": {
    summary: "A modify patch touches a protected field.",
    fix: "Patch only title/args/dependsOn/checks/riskLevel/rationale; use restatus for status.",
  },
  "plan.delta_invalid_status": {
    summary: "A restatus op used an invalid status.",
    fix: "Use one of the seven StepStatus values.",
  },
  "plan.delta_invalid_patch": {
    summary: "A patch field value has the wrong type or shape.",
    fix: "Match the step field's declared shape.",
  },
  "plan.delta_duplicate_add": {
    summary: "An add op collides with an existing step id.",
    fix: "Let the planner assign ids; do not reuse existing ones.",
  },
  "plan.delta_unknown_after_step": {
    summary: "An add op's position hint was unknown (appended at the end).",
    fix: "Reference an existing step id in afterStepId, or null.",
  },
  "plan.delta_dangling_dependency": {
    summary: "A removed step was still depended on (edges auto-removed).",
    fix: "Verify the dependents still make sense without the removed step.",
  },
  "plan.delta_revision_mismatch": {
    summary: "The delta was computed against an older plan revision.",
    fix: "Regenerate the delta from the current plan (applied anyway).",
  },
  "plan.delta_normalized": {
    summary: "A delta add-step was normalized (ids/refs repaired).",
    fix: "No action — informational note.",
  },
};

/** Fallback entry for codes missing from the glossary (never crashes the UI). */
const UNKNOWN_ISSUE_EXPLANATION: PlanIssueExplanation = {
  summary: "Unrecognized plan issue code.",
  fix: "Consult the engine documentation for this code.",
};

/**
 * Look up the human explanation for a plan issue code.
 *
 * @param code - the machine code from a {@link PlanIssue}.
 * @returns the glossary entry (summary + fix), or a generic fallback for
 *   unknown codes.
 */
export function explainPlanIssue(code: string): PlanIssueExplanation {
  return PLAN_ISSUE_GLOSSARY[code] ?? UNKNOWN_ISSUE_EXPLANATION;
}

/**
 * Render a validation result as the markdown block the plan-review UI and
 * the `plan.validation_failed` surfaces show: one line per issue, glossary
 * summary first, fix hint indented beneath. Warn issues render separately
 * from errors so the UI can style them differently.
 *
 * @param result - the output of {@link validatePlan}.
 * @returns the markdown block (newline-terminated); "(valid)" when clean.
 */
export function describeValidationResult(result: PlanValidationResult): string {
  const lines: string[] = [];
  const render = (label: string, issues: ReadonlyArray<PlanIssue>): void => {
    if (issues.length === 0) return;
    lines.push(`### ${label} (${issues.length})`, "");
    for (const i of issues) {
      const explanation = explainPlanIssue(i.code);
      const at = i.stepId !== undefined ? ` · ${i.stepId}` : "";
      lines.push(`- **${i.code}**${at}: ${explanation.summary}`);
      lines.push(`  - ${i.message}`);
      lines.push(`  - fix: ${explanation.fix}`);
    }
    lines.push("");
  };
  if (result.ok) {
    render("Warnings", result.warnings);
    if (lines.length === 0) return "Plan is valid.\n";
    return `Plan is valid.\n\n${lines.join("\n")}`;
  }
  render("Errors", result.errors);
  render("Warnings", result.warnings);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Validation fuzzing support (Spec §6.9)
// ---------------------------------------------------------------------------

/** A named plan mutation used by the validator's fuzz tests (Spec §6.9). */
export interface PlanMutator {
  /** Stable mutator id, e.g. `introduce_cycle`. */
  id: string;
  /** What the mutation injects (one line). */
  description: string;
  /** The code the validator MUST report after this mutation. */
  expectedCode: string;
  /** Apply the mutation to a COPY of the plan (never mutates the input). */
  mutate(plan: Plan): Plan;
}

/** Deep-copy helper for mutators (plans are JSON trees). */
function copyPlan(plan: Plan): Plan {
  return { ...plan, steps: plan.steps.map((s) => ({ ...s, args: { ...s.args }, dependsOn: [...s.dependsOn], checks: [...s.checks] })) };
}

/**
 * The built-in mutation catalog for validation fuzzing (Spec §6.9:
 * "mutation-test the validator — inject cycles, dangling refs,
 * schema-violating args, check-less mutations; the validator must reject
 * all of them"). Each mutator carries the issue code the validator is
 * expected to produce, so the fuzz test is a table, not prose.
 */
export const PLAN_MUTATORS: readonly PlanMutator[] = [
  {
    id: "introduce_cycle",
    description: "Makes the last step a dependency of the first.",
    expectedCode: "plan.cycle",
    mutate(plan) {
      const next = copyPlan(plan);
      const first = next.steps[0];
      const last = next.steps[next.steps.length - 1];
      if (first !== undefined && last !== undefined && first.id !== last.id) {
        first.dependsOn = [...first.dependsOn, last.id];
      }
      return next;
    },
  },
  {
    id: "dangling_dependency",
    description: "Adds a dependency on a step id that does not exist.",
    expectedCode: "plan.unknown_dependency",
    mutate(plan) {
      const next = copyPlan(plan);
      const first = next.steps[0];
      if (first !== undefined) first.dependsOn = [...first.dependsOn, "s999"];
      return next;
    },
  },
  {
    id: "self_dependency",
    description: "Makes a step depend on itself.",
    expectedCode: "plan.self_dependency",
    mutate(plan) {
      const next = copyPlan(plan);
      const first = next.steps[0];
      if (first !== undefined) first.dependsOn = [...first.dependsOn, first.id];
      return next;
    },
  },
  {
    id: "duplicate_step_id",
    description: "Duplicates the first step's id onto the second.",
    expectedCode: "plan.duplicate_step_id",
    mutate(plan) {
      const next = copyPlan(plan);
      const first = next.steps[0];
      const second = next.steps[1];
      if (first !== undefined && second !== undefined) second.id = first.id;
      return next;
    },
  },
  {
    id: "malformed_ref",
    description: "Replaces an arg value with a malformed $ref token.",
    expectedCode: "plan.ref_malformed",
    mutate(plan) {
      const next = copyPlan(plan);
      const first = next.steps[0];
      if (first !== undefined) first.args = { ...first.args, probe: "$nodot" };
      return next;
    },
  },
  {
    id: "ref_unknown_step",
    description: "Adds a $ref pointing at a step that does not exist.",
    expectedCode: "plan.ref_unknown_step",
    mutate(plan) {
      const next = copyPlan(plan);
      const first = next.steps[0];
      if (first !== undefined) first.args = { ...first.args, probe: "$s999.result.x" };
      return next;
    },
  },
  {
    id: "ref_not_dependency",
    description: "Adds a $ref to an existing step that is not a dependency.",
    expectedCode: "plan.ref_not_dependency",
    mutate(plan) {
      const next = copyPlan(plan);
      const first = next.steps[0];
      const last = next.steps[next.steps.length - 1];
      if (first !== undefined && last !== undefined && first.id !== last.id) {
        first.args = { ...first.args, probe: `$${last.id}.result.x` };
      }
      return next;
    },
  },
  {
    id: "strip_strict_checks",
    description: "Removes strict checks from a world-changing-looking step.",
    expectedCode: "plan.missing_strict_check",
    mutate(plan) {
      const next = copyPlan(plan);
      const target = next.steps.find((s) => s.action.startsWith("skill.")) ?? next.steps[0];
      if (target !== undefined) {
        target.action = "fs.write";
        target.checks = target.checks.map((c) => ({ ...c, strict: false }));
      }
      return next;
    },
  },
  {
    id: "break_check_spec",
    description: "Empties a command check's spec.",
    expectedCode: "plan.check_spec_missing_fields",
    mutate(plan) {
      const next = copyPlan(plan);
      const target = next.steps[0];
      if (target !== undefined) {
        target.checks = [
          ...target.checks,
          { id: `c${target.checks.length + 1}`, kind: "command_exit_zero", spec: { isRegex: false }, strict: true },
        ];
      }
      return next;
    },
  },
  {
    id: "too_many_steps",
    description: "Pads the plan past the 32-step cap.",
    expectedCode: "plan.too_many_steps",
    mutate(plan) {
      const next = copyPlan(plan);
      const base = next.steps[0];
      if (base === undefined) return next;
      while (next.steps.length <= MAX_PLAN_STEPS) {
        next.steps.push({
          ...base,
          id: `s${next.steps.length + 1}`,
          dependsOn: [],
          checks: [],
          args: {},
        });
      }
      return next;
    },
  },
];

/**
 * Apply a named mutator to a plan (Spec §6.9 fuzz harness entry point).
 *
 * @param plan - the seed plan (never mutated).
 * @param mutatorId - the {@link PlanMutator.id} to apply.
 * @returns the mutated copy, or `null` when the id is unknown.
 */
export function mutatePlan(plan: Plan, mutatorId: string): Plan | null {
  const mutator = PLAN_MUTATORS.find((m) => m.id === mutatorId);
  if (mutator === undefined) return null;
  return mutator.mutate(plan);
}
