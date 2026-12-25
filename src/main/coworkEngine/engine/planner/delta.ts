// planner/delta.ts — the plan delta: LLM schema, conversion, pure application.

/**
 * The delta half of replanning (Spec §6.6): the op vocabulary
 * (add/remove/modify/restatus), the LLM-facing schema, the converter that
 * canonicalizes model output into a shared {@link PlanDelta}, and the PURE
 * `applyDelta` function. The gateway-driven replan entry point lives in
 * ./replan.ts; this file is deliberately side-effect free so delta
 * application can be unit-tested and replayed without a gateway.
 *
 * Guardrails encoded here:
 *
 * - `modify` patches may touch only {@link PATCHABLE_STEP_FIELDS}; status
 *   changes are legal ONLY through `restatus` ops (tamper rejection).
 * - Added steps get canonical ids continuing after the plan's max `sN`
 *   index, never colliding with any existing id.
 * - Provisional model ids flow through one id map; `dependsOn` and `$ref`s
 *   in added steps and patches are remapped through it.
 * - Removing a step auto-heals dependents' `dependsOn` edges (with a
 *   warning) instead of leaving dangling ids for the validator.
 * - Structural soundness (unique ids, acyclic graph) is verified after the
 *   ops; a broken result fails the application.
 */

import { z } from "zod";
import type { Plan, PlanDelta, PlanDeltaOp, PlanStep, StepCheck, StepStatus } from "../shared/plan";
import { StepCheckSchema, topologicalSort } from "../shared/plan";
import { deepClone } from "../shared/json";
import type { PlanIssue } from "./types";
import { LLMStepSchema, normalizeLLMStep } from "./planSchema";
import { remapRefs } from "./refs";
import { MAX_PLAN_STEPS } from "./validate";
import type { ReplanTrigger } from "./replan";

// ---------------------------------------------------------------------------
// LLM-facing delta schema (lenient op shapes; applyDelta is the enforcer)
// ---------------------------------------------------------------------------

/** `add` op as the model emits it (step ids assigned by the converter). */
export const LLMDeltaAddOpSchema = z.object({
  op: z.literal("add"),
  step: LLMStepSchema,
  /** Insert position hint; null/absent appends at the end. */
  afterStepId: z.string().min(1).max(40).nullable().default(null),
  reason: z.string().min(1).max(800),
});

/** `remove` op as the model emits it. */
export const LLMDeltaRemoveOpSchema = z.object({
  op: z.literal("remove"),
  stepId: z.string().min(1).max(40),
  reason: z.string().min(1).max(800),
});

/** `modify` op — patch fields are restricted by `applyDelta`, not the schema. */
export const LLMDeltaModifyOpSchema = z.object({
  op: z.literal("modify"),
  stepId: z.string().min(1).max(40),
  patch: z.record(z.string(), z.unknown()).default({}),
  reason: z.string().min(1).max(800),
});

/** `restatus` op — status string validated during conversion. */
export const LLMDeltaRestatusOpSchema = z.object({
  op: z.literal("restatus"),
  stepId: z.string().min(1).max(40),
  status: z.string().min(1).max(24),
  reason: z.string().min(1).max(800),
});

/** One delta op as the model emits it. */
export const LLMDeltaOpSchema = z.discriminatedUnion("op", [
  LLMDeltaAddOpSchema,
  LLMDeltaRemoveOpSchema,
  LLMDeltaModifyOpSchema,
  LLMDeltaRestatusOpSchema,
]);

/** The delta payload the replanner model returns. */
export const LLMDeltaSchema = z.object({
  ops: z.array(LLMDeltaOpSchema).max(64).default([]),
  notes: z.string().max(800).optional(),
});
export type LLMDelta = z.output<typeof LLMDeltaSchema>;

// ---------------------------------------------------------------------------
// Id assignment and patch vocabulary
// ---------------------------------------------------------------------------
/** Fields a `modify` patch may legally touch (everything else is rejected). */
export const PATCHABLE_STEP_FIELDS: readonly string[] = [
  "title",
  "args",
  "dependsOn",
  "checks",
  "riskLevel",
  "rationale",
];

/** Valid statuses for restatus ops (runtime probe). */
const VALID_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "ready",
  "running",
  "done",
  "failed",
  "skipped",
  "awaiting_approval",
]);

/**
 * Highest `sN` number used by a plan's step ids (`0` when none match the
 * canonical pattern). New step ids continue after this index (Spec §6.6:
 * "append new ids after max existing index").
 */
function maxStepIndex(steps: ReadonlyArray<{ id: string }>): number {
  let max = 0;
  for (const step of steps) {
    const m = /^s(\d+)$/.exec(step.id);
    if (m !== null) {
      const n = Number.parseInt(m[1]!, 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max;
}


// ---------------------------------------------------------------------------
// Conversion: LLM delta → shared PlanDelta
// ---------------------------------------------------------------------------

/**
 * Convert an LLM delta into a shared {@link PlanDelta}.
 *
 * - Add-step ids are assigned canonically: `s<max+1>`, `s<max+2>`, ... where
 *   max is the highest existing `sN` index, never colliding with ANY
 *   existing id (non-canonical ids included).
 * - Every declared id (existing steps' ids + added steps' declared ids)
 *   flows through one id map, and `dependsOn` + `$ref`s in added steps and
 *   modify patches are remapped through it, so the model's provisional ids
 *   become canonical.
 * - Ops that are structurally unfixable at conversion time (invalid restatus
 *   status) are DROPPED with an error-severity issue rather than poisoning
 *   the delta — the repair round sees the issue and re-emits.
 *
 * @param plan - the plan the delta applies to (source of existing ids).
 * @param llmDelta - the gateway-validated LLM payload.
 * @param trigger - the replan trigger.
 * @param reflection - the reflection text carried into the delta record.
 * @returns the PlanDelta plus conversion issues (dropped ops, notes).
 */
export function toPlanDelta(
  plan: Plan,
  llmDelta: LLMDelta,
  trigger: ReplanTrigger,
  reflection: string,
): { delta: PlanDelta; issues: PlanIssue[] } {
  const issues: PlanIssue[] = [];
  const notes: string[] = [];
  const takenIds = new Set<string>(plan.steps.map((s) => s.id));
  const idMap = new Map<string, string>();
  for (const step of plan.steps) idMap.set(step.id, step.id);

  // Pass 1: assign canonical ids to added steps, extending the id map with
  // their declared ids so later refs to them remap correctly.
  const addSteps: PlanStep[] = [];
  const addOps: Array<z.output<typeof LLMDeltaAddOpSchema>> = [];
  let nextIndex = maxStepIndex(plan.steps);
  for (const op of llmDelta.ops) {
    if (op.op !== "add") continue;
    nextIndex += 1;
    let candidate = `s${nextIndex}`;
    while (takenIds.has(candidate)) {
      nextIndex += 1;
      candidate = `s${nextIndex}`;
    }
    takenIds.add(candidate);
    idMap.set(candidate, candidate);
    const declared = op.step.id?.trim();
    if (declared !== undefined && declared.length > 0 && declared !== candidate) {
      if (!idMap.has(declared)) idMap.set(declared, candidate);
    }
    addSteps.push(normalizeLLMStep(op.step, candidate, idMap, notes));
    addOps.push(op);
  }

  // Pass 2: materialize ops in emission order.
  const ops: PlanDeltaOp[] = [];
  let addCursor = 0;
  for (const op of llmDelta.ops) {
    if (op.op === "add") {
      const step = addSteps[addCursor];
      const addOp = addOps[addCursor];
      addCursor += 1;
      if (step === undefined || addOp === undefined) continue; // guards noUncheckedIndexedAccess
      ops.push({ op: "add", step, afterStepId: addOp.afterStepId, reason: addOp.reason });
    } else if (op.op === "remove") {
      ops.push({ op: "remove", stepId: op.stepId, reason: op.reason });
    } else if (op.op === "modify") {
      // Remap $refs and dependsOn inside the patch through the id map.
      const patch: Record<string, unknown> = { ...op.patch };
      if (patch.args !== null && typeof patch.args === "object" && !Array.isArray(patch.args)) {
        patch.args = remapRefs(patch.args, idMap);
      }
      if (Array.isArray(patch.dependsOn)) {
        patch.dependsOn = patch.dependsOn
          .filter((d): d is string => typeof d === "string")
          .map((d) => idMap.get(d) ?? d);
      }
      ops.push({ op: "modify", stepId: op.stepId, patch, reason: op.reason });
    } else {
      if (!VALID_STATUSES.has(op.status)) {
        issues.push({
          code: "plan.delta_invalid_status",
          message: `restatus op for ${op.stepId} used invalid status "${op.status}" — op dropped`,
          stepId: op.stepId,
          severity: "error",
        });
        continue;
      }
      ops.push({
        op: "restatus",
        stepId: op.stepId,
        status: op.status as StepStatus,
        reason: op.reason,
      });
    }
  }

  for (const note of notes) {
    issues.push({ code: "plan.delta_normalized", message: note, severity: "warn" });
  }

  return {
    delta: {
      revisionFrom: plan.revision,
      revisionTo: plan.revision + 1,
      trigger,
      reflection,
      ops,
    },
    issues,
  };
}

// ---------------------------------------------------------------------------
// Pure delta application
// ---------------------------------------------------------------------------

/** Outcome of {@link applyDelta}. */
export interface ApplyDeltaResult {
  /** True when the delta produced a structurally sound new plan. */
  ok: boolean;
  /** The new plan (revision + 1). On failure, returned for inspection only. */
  plan: Plan;
  /** Number of ops actually applied. */
  applied: number;
  /** Op rejections (error severity) and auto-heal notes (warn severity). */
  issues: PlanIssue[];
}

/**
 * Apply a {@link PlanDelta} to a plan — PURE function, returns a NEW plan
 * with `revision + 1`; the input plan is never mutated.
 *
 * Op semantics:
 *
 * - `add` — insert the (pre-normalized) step after `afterStepId`, or append
 *   when null/unknown (unknown position hint → warn). Hard-capped at
 *   {@link MAX_PLAN_STEPS} total steps.
 * - `remove` — drop the step; dependent steps' `dependsOn` entries pointing
 *   at it are auto-removed with a `plan.delta_dangling_dependency` warning
 *   (the alternative — leaving dangling ids — would fail validation with a
 *   worse error message).
 * - `modify` — patch restricted to {@link PATCHABLE_STEP_FIELDS}; patching
 *   `id`, `status`, `resultRef`, `attempts` or `usesSkill` rejects the WHOLE
 *   op with `plan.delta_forbidden_patch_field` (status changes are legal
 *   only via `restatus`). Field values are validated per field; a bad value
 *   rejects the op, not the whole delta.
 * - `restatus` — the only legal status mutation; invalid enum values reject
 *   the op.
 *
 * After the ops, structural soundness (unique ids, acyclic graph) is
 * verified; a cycle or duplicate id introduced by the delta fails the
 * application with `plan.cycle` / `plan.duplicate_step_id`.
 *
 * `ok` is false when: ops were requested but NONE could be applied, or the
 * result is structurally unsound. Zero requested ops is a VALID no-op
 * (`ok: true`, `applied: 0`) — the replanner signaling "nothing to change"
 * or "goal unreachable, see notes"; the runtime decides how to surface it.
 *
 * @param plan - the plan to patch (never mutated).
 * @param delta - the delta to apply; `revisionFrom` mismatching the plan's
 *   revision produces a warning (stale delta) but still applies.
 * @returns the application outcome with the new plan and all issues.
 * @example
 * ```ts
 * const result = applyDelta(plan, delta);
 * if (result.ok) todoMd = planToTodoMd(result.plan);
 * ```
 */
export function applyDelta(plan: Plan, delta: PlanDelta): ApplyDeltaResult {
  const issues: PlanIssue[] = [];
  const steps: PlanStep[] = deepClone(plan.steps);
  let applied = 0;

  if (delta.revisionFrom !== plan.revision) {
    issues.push({
      code: "plan.delta_revision_mismatch",
      message: `delta was computed against revision ${delta.revisionFrom} but the plan is at revision ${plan.revision} — applying anyway`,
      severity: "warn",
    });
  }

  for (const op of delta.ops) {
    if (applyOp(steps, op, issues)) applied += 1;
  }

  // --- structural soundness of the result -----------------------------------
  const ids = new Set<string>();
  for (const step of steps) {
    if (ids.has(step.id)) {
      issues.push({
        code: "plan.duplicate_step_id",
        message: `delta produced duplicate step id "${step.id}"`,
        stepId: step.id,
        severity: "error",
      });
    }
    ids.add(step.id);
  }
  const topo = topologicalSort(steps);
  if (topo.cycle.length > 0) {
    issues.push({
      code: "plan.cycle",
      message: `delta introduced a cycle: ${topo.cycle.join(" → ")}`,
      path: "steps",
      severity: "error",
    });
  }

  const newPlan: Plan = { ...plan, steps, revision: plan.revision + 1 };
  const structuralFailure = issues.some(
    (i) => i.code === "plan.cycle" || i.code === "plan.duplicate_step_id",
  );
  const ok = !structuralFailure && (delta.ops.length === 0 || applied > 0);
  return { ok, plan: newPlan, applied, issues };
}

/** Apply one op to the mutable step list; true when the op was applied. */
function applyOp(steps: PlanStep[], op: PlanDeltaOp, issues: PlanIssue[]): boolean {
  if (op.op === "add") {
    if (steps.some((s) => s.id === op.step.id)) {
      issues.push({
        code: "plan.delta_duplicate_add",
        message: `add op for "${op.step.id}" collides with an existing step id — op rejected`,
        stepId: op.step.id,
        severity: "error",
      });
      return false;
    }
    if (steps.length + 1 > MAX_PLAN_STEPS) {
      issues.push({
        code: "plan.too_many_steps",
        message: `add op for "${op.step.id}" would exceed the ${MAX_PLAN_STEPS}-step cap — op rejected`,
        stepId: op.step.id,
        severity: "error",
      });
      return false;
    }
    const insertAt = op.afterStepId !== null ? steps.findIndex((s) => s.id === op.afterStepId) : -1;
    if (op.afterStepId !== null && insertAt === -1) {
      issues.push({
        code: "plan.delta_unknown_after_step",
        message: `add op for "${op.step.id}" references unknown afterStepId "${op.afterStepId}" — appended at the end`,
        stepId: op.step.id,
        severity: "warn",
      });
      steps.push(deepClone(op.step));
      return true;
    }
    if (insertAt === -1) {
      steps.push(deepClone(op.step));
    } else {
      steps.splice(insertAt + 1, 0, deepClone(op.step));
    }
    return true;
  }

  if (op.op === "remove") {
    const idx = steps.findIndex((s) => s.id === op.stepId);
    if (idx === -1) {
      issues.push({
        code: "plan.delta_unknown_step",
        message: `remove op references unknown step "${op.stepId}" — op rejected`,
        stepId: op.stepId,
        severity: "error",
      });
      return false;
    }
    steps.splice(idx, 1);
    for (const step of steps) {
      const at = step.dependsOn.indexOf(op.stepId);
      if (at !== -1) {
        step.dependsOn.splice(at, 1);
        issues.push({
          code: "plan.delta_dangling_dependency",
          message: `step ${step.id} depended on removed ${op.stepId} — edge auto-removed`,
          stepId: step.id,
          severity: "warn",
        });
      }
    }
    return true;
  }

  if (op.op === "modify") {
    const step = steps.find((s) => s.id === op.stepId);
    if (step === undefined) {
      issues.push({
        code: "plan.delta_unknown_step",
        message: `modify op references unknown step "${op.stepId}" — op rejected`,
        stepId: op.stepId,
        severity: "error",
      });
      return false;
    }
    const forbidden = Object.keys(op.patch).filter((k) => !PATCHABLE_STEP_FIELDS.includes(k));
    if (forbidden.length > 0) {
      issues.push({
        code: "plan.delta_forbidden_patch_field",
        message: `modify op on ${op.stepId} patches forbidden field(s) ${forbidden
          .map((k) => `"${k}"`)
          .join(", ")} — only ${PATCHABLE_STEP_FIELDS.join(
          ", ",
        )} are patchable; status changes go through restatus ops — op rejected`,
        stepId: op.stepId,
        severity: "error",
      });
      return false;
    }
    return applyPatch(step, op.patch, issues);
  }

  // restatus — the only legal status mutation.
  const step = steps.find((s) => s.id === op.stepId);
  if (step === undefined) {
    issues.push({
      code: "plan.delta_unknown_step",
      message: `restatus op references unknown step "${op.stepId}" — op rejected`,
      stepId: op.stepId,
      severity: "error",
    });
    return false;
  }
  if (!VALID_STATUSES.has(op.status)) {
    issues.push({
      code: "plan.delta_invalid_status",
      message: `restatus op for ${op.stepId} used invalid status "${String(
        op.status,
      )}" — op rejected`,
      stepId: op.stepId,
      severity: "error",
    });
    return false;
  }
  step.status = op.status;
  return true;
}

/** Apply a validated patch to one step; false rejects the whole op. */
function applyPatch(step: PlanStep, patch: Record<string, unknown>, issues: PlanIssue[]): boolean {
  const reject = (code: string, message: string): boolean => {
    issues.push({ code, message, stepId: step.id, severity: "error" });
    return false;
  };

  if (patch.title !== undefined) {
    if (typeof patch.title !== "string" || patch.title.trim().length === 0) {
      return reject("plan.delta_invalid_patch", `${step.id}: patch.title must be a non-empty string`);
    }
    step.title = patch.title.slice(0, 80);
  }
  if (patch.args !== undefined) {
    if (patch.args === null || typeof patch.args !== "object" || Array.isArray(patch.args)) {
      return reject("plan.delta_invalid_patch", `${step.id}: patch.args must be an object`);
    }
    step.args = deepClone(patch.args) as Record<string, unknown>;
  }
  if (patch.dependsOn !== undefined) {
    if (!Array.isArray(patch.dependsOn) || !patch.dependsOn.every((d) => typeof d === "string")) {
      return reject("plan.delta_invalid_patch", `${step.id}: patch.dependsOn must be an array of step ids`);
    }
    const deps: string[] = [];
    for (const dep of patch.dependsOn as unknown[]) {
      const depId = dep as string;
      if (depId === step.id) {
        issues.push({
          code: "plan.self_dependency",
          message: `${step.id}: self-dependency "${depId}" dropped from patch`,
          stepId: step.id,
          severity: "warn",
        });
        continue;
      }
      if (!deps.includes(depId)) deps.push(depId);
    }
    step.dependsOn = deps;
  }
  if (patch.checks !== undefined) {
    if (!Array.isArray(patch.checks)) {
      return reject("plan.delta_invalid_patch", `${step.id}: patch.checks must be an array`);
    }
    const parsedChecks: StepCheck[] = [];
    for (const raw of patch.checks) {
      const parsed = StepCheckSchema.safeParse(raw);
      if (!parsed.success) {
        return reject(
          "plan.delta_invalid_patch",
          `${step.id}: patch.checks contains an invalid check (${parsed.error.issues
            .map((i) => i.message)
            .join("; ")})`,
        );
      }
      parsedChecks.push(parsed.data);
    }
    step.checks = parsedChecks;
  }
  if (patch.riskLevel !== undefined) {
    if (
      patch.riskLevel !== "low" &&
      patch.riskLevel !== "medium" &&
      patch.riskLevel !== "high"
    ) {
      return reject("plan.delta_invalid_patch", `${step.id}: patch.riskLevel must be low|medium|high`);
    }
    step.riskLevel = patch.riskLevel;
  }
  if (patch.rationale !== undefined) {
    if (typeof patch.rationale !== "string") {
      return reject("plan.delta_invalid_patch", `${step.id}: patch.rationale must be a string`);
    }
    step.rationale = patch.rationale.slice(0, 400);
  }
  return true;
}

