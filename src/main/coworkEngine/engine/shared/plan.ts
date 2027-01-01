/**
 * The Plan contract — the typed step DAG that everything else consumes
 * (executor schedules it, validator checks it, UI renders it, todo.md is
 * derived from it).
 *
 * Spec §3.1 (F1) — schema is normative. `resultRef` stores results in the
 * run store instead of the context (the ReWOO trick). `checks` make every
 * step verifiable. `assumptions`/`openQuestions` surface unstated premises
 * before code is written (Kiro-style).
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Check contracts
// ---------------------------------------------------------------------------

/** Check kinds — mechanically verifiable acceptance criteria (Spec §3.1). */
export const StepCheckKindSchema = z.enum([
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
export type StepCheckKind = z.infer<typeof StepCheckKindSchema>;

/**
 * Per-check spec payloads. Each kind has its own zod shape; `custom` carries
 * a free-form payload graded by the small model against a rubric.
 */
export const CheckSpecSchema = z.object({
  /** For file_* checks: workspace-relative path. */
  path: z.string().optional(),
  /** For file_contains: substring or regex (with `isRegex`). */
  pattern: z.string().optional(),
  isRegex: z.boolean().default(false),
  /** For command_exit_zero / test_pass: the command array (policy-checked). */
  command: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().positive().default(30_000).optional(),
  /** For schema_valid: the expected JSON-schema-ish shape, validated by zod at runtime. */
  jsonShape: z.record(z.string(), z.unknown()).optional(),
  /** For diff_reviewed: hash of the expected diff content, or `reviewer: "human"`. */
  expectedDiffHash: z.string().optional(),
  /** For output_nonempty: which result field must be non-empty. */
  field: z.string().optional(),
  /** For custom: a rubric sentence the grader model scores 0..1. */
  rubric: z.string().optional(),
  /** Generic extension point — never interpreted by the engine itself. */
  extra: z.record(z.string(), z.unknown()).optional(),
});
export type CheckSpec = z.infer<typeof CheckSpecSchema>;

/** One acceptance check attached to a step. */
export const StepCheckSchema = z.object({
  id: z.string(),
  kind: StepCheckKindSchema,
  spec: CheckSpecSchema,
  /** Must pass before the step counts as done. Non-strict = advisory. */
  strict: z.boolean().default(true),
});
export type StepCheck = z.infer<typeof StepCheckSchema>;

// ---------------------------------------------------------------------------
// Step / plan
// ---------------------------------------------------------------------------

export const StepStatusSchema = z.enum([
  "pending",
  "ready",
  "running",
  "done",
  "failed",
  "skipped",
  "awaiting_approval",
]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

export const RiskLevelSchema = z.enum(["low", "medium", "high"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

/**
 * A plan step. `args` may contain `$ref` placeholders (Spec §6.5) which the
 * executor binds from dependency results at dispatch time.
 */
export const PlanStepSchema = z.object({
  id: z.string(),
  title: z.string().max(80),
  /** Tool name, `llm.reason`, or `skill.<name>` marker consumed by executor. */
  action: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
  dependsOn: z.array(z.string()).default([]),
  checks: z.array(StepCheckSchema).default([]),
  riskLevel: RiskLevelSchema.default("medium"),
  status: StepStatusSchema.default("pending"),
  /** Path in the run store; never an inline blob. */
  resultRef: z.string().nullable().default(null),
  attempts: z.number().int().min(0).default(0),
  /** Human-facing note shown in plan review (why this step exists). */
  rationale: z.string().max(400).optional(),
  /** Skill used by this step, if any — captured for the flywheel (U2). */
  usesSkill: z.string().nullable().default(null),
});
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const PlanningDepthSchema = z.enum(["fast", "deep"]);
export type PlanningDepth = z.infer<typeof PlanningDepthSchema>;

/** The plan document exchanged planner → gate → executor. */
export const PlanSchema = z.object({
  goal: z.string().min(1),
  assumptions: z.array(z.string()).default([]),
  steps: z.array(PlanStepSchema),
  openQuestions: z.array(z.string()).default([]),
  createdAt: z.string(),
  modelUsed: z.string(),
  depth: PlanningDepthSchema.default("fast"),
  /** Bumped on every replan; replans are deltas against the same lineage. */
  revision: z.number().int().min(0).default(0),
});
export type Plan = z.infer<typeof PlanSchema>;

// ---------------------------------------------------------------------------
// Plan deltas (replanning, Spec §6.6)
// ---------------------------------------------------------------------------

export const PlanDeltaOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    step: PlanStepSchema,
    /** Insert position hint for todo.md ordering; append when absent. */
    afterStepId: z.string().nullable().default(null),
    reason: z.string(),
  }),
  z.object({
    op: z.literal("remove"),
    stepId: z.string(),
    reason: z.string(),
  }),
  z.object({
    op: z.literal("modify"),
    stepId: z.string(),
    patch: z.record(z.string(), z.unknown()),
    reason: z.string(),
  }),
  z.object({
    op: z.literal("restatus"),
    stepId: z.string(),
    status: StepStatusSchema,
    reason: z.string(),
  }),
]);
export type PlanDeltaOp = z.infer<typeof PlanDeltaOpSchema>;

export const PlanDeltaSchema = z.object({
  revisionFrom: z.number().int(),
  revisionTo: z.number().int(),
  trigger: z.enum(["check_failed", "stale_plan", "user_input", "outer_verifier", "budget", "manual"]),
  reflection: z.string(),
  ops: z.array(PlanDeltaOpSchema),
});
export type PlanDelta = z.infer<typeof PlanDeltaSchema>;

// ---------------------------------------------------------------------------
// DAG helpers shared by planner validation, executor scheduling and the UI
// ---------------------------------------------------------------------------

/** Result of a topological sort; `cycle` is non-empty when the DAG is bad. */
export interface TopoResult {
  order: string[];
  cycle: string[];
  /** Depth of each node (longest path from a root) — used by layered layout. */
  depth: Map<string, number>;
}

/**
 * Topological sort over steps with `dependsOn` edges. Deterministic:
 * ties broken by input order, so the same plan always sorts identically
 * (Spec §3.3 determinism). Detects cycles and reports one representative.
 */
export function topologicalSort(steps: ReadonlyArray<{ id: string; dependsOn: string[] }>): TopoResult {
  const byId = new Map<string, { id: string; dependsOn: string[] }>();
  for (const s of steps) byId.set(s.id, s);
  const depth = new Map<string, number>();
  const order: string[] = [];
  const cycle: string[] = [];
  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited 1=in-stack 2=done

  const visit = (id: string, stack: string[]): boolean => {
    const st = state.get(id) ?? 0;
    if (st === 2) return true;
    if (st === 1) {
      const at = stack.indexOf(id);
      cycle.push(...stack.slice(at === -1 ? 0 : at), id);
      return false;
    }
    state.set(id, 1);
    const node = byId.get(id);
    if (!node) return false; // unknown dependency — validator reports separately
    let nodeDepth = 0;
    let ok = true;
    for (const dep of node.dependsOn) {
      const depOk = visit(dep, [...stack, id]);
      if (!depOk) {
        ok = false;
        break;
      }
      const depDepth = depth.get(dep) ?? 0;
      nodeDepth = Math.max(nodeDepth, depDepth + 1);
    }
    state.set(id, 2);
    if (ok) {
      depth.set(id, nodeDepth);
      order.push(id);
    }
    return ok;
  };

  for (const s of steps) {
    if ((state.get(s.id) ?? 0) === 0) {
      if (!visit(s.id, [])) break;
    }
  }
  if (cycle.length === 0 && order.length !== steps.length) {
    // Some nodes never resolved (unknown deps) — surface as cycle-free partial.
    cycle.push(...steps.filter((s) => !order.includes(s.id)).map((s) => s.id));
  }
  return { order, cycle, depth };
}

/** Steps whose dependencies are all done — the ready set (Spec §3.1). */
export function computeReadySteps(plan: Plan): PlanStep[] {
  const byId = new Map(plan.steps.map((s) => [s.id, s] as const));
  return plan.steps.filter(
    (s) =>
      s.status === "pending" &&
      s.dependsOn.every((d) => byId.get(d)?.status === "done" || byId.get(d)?.status === "skipped"),
  );
}

/** Render a plan to its todo.md representation (Spec §3.3 protocol). */
export function planToTodoMd(plan: Plan, running: ReadonlySet<string> = new Set()): string {
  const statusMark = (s: PlanStep): string => {
    if (s.status === "done") return "x";
    if (s.status === "failed") return "!";
    if (s.status === "skipped") return "-";
    if (s.status === "running" || running.has(s.id)) return ">";
    if (s.status === "awaiting_approval") return "?";
    return " ";
  };
  const lines: string[] = [
    `# Plan — ${plan.goal}`,
    "",
    `- revision: ${plan.revision} · depth: ${plan.depth} · model: ${plan.modelUsed}`,
    "",
  ];
  if (plan.assumptions.length) {
    lines.push("## Assumptions", "");
    for (const a of plan.assumptions) lines.push(`- ${a}`);
    lines.push("");
  }
  if (plan.openQuestions.length) {
    lines.push("## Open questions", "");
    for (const q of plan.openQuestions) lines.push(`- ? ${q}`);
    lines.push("");
  }
  lines.push("## Steps", "");
  for (const s of plan.steps) {
    const mark = statusMark(s);
    const risk = s.riskLevel === "high" ? " ⚠high" : s.riskLevel === "medium" ? "" : "";
    const deps = s.dependsOn.length ? ` (after ${s.dependsOn.join(", ")})` : "";
    lines.push(`- [${mark}] ${s.id} — ${s.title}${deps}${risk}`);
    for (const c of s.checks) {
      lines.push(`    · check ${c.id} [${c.kind}]${c.strict ? "" : " (advisory)"}`);
    }
    if (s.rationale) lines.push(`    · why: ${s.rationale}`);
  }
  lines.push("");
  return lines.join("\n");
}

/** Parse the minimal checklist state back out of a todo.md (for user edits). */
export function todoMdToStatuses(text: string): Map<string, StepStatus> {
  const out = new Map<string, StepStatus>();
  for (const line of text.split("\n")) {
    const m = /^- \[([ x!>?-])\] (s\d+) —/.exec(line.trim());
    if (!m) continue;
    const raw = m[1]!;
    const id = m[2]!;
    const status: StepStatus =
      raw === "x" ? "done"
      : raw === "!" ? "failed"
      : raw === "-" ? "skipped"
      : raw === ">" ? "running"
      : raw === "?" ? "awaiting_approval"
      : "pending";
    out.set(id, status);
  }
  return out;
}
