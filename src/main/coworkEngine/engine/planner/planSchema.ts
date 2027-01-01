// planner/planSchema.ts — the LLM output schema and plan normalizer.

/**
 * The planner's model-facing output contract and the normalizer that turns
 * a validated LLM payload into a canonical {@link Plan} (Spec §3.1 / §6.3).
 *
 * Two deliberate gaps between the LLM schema and the internal Plan schema:
 *
 * 1. The LLM schema is LENIENT where models are sloppy (`kind` is any
 *    string, `riskLevel` optional, ids optional) — the normalizer repairs
 *    these deterministically and records what it changed as notes.
 * 2. The LLM schema is STRICT where models must not improvise (structure:
 *    steps/actions/args shapes) — the gateway's structured-output support
 *    enforces this before the planner ever sees the payload.
 *
 * The normalizer assigns canonical ids `s1..sN` (remapping `dependsOn` and
 * `$ref`s through the same map), check ids `c1..cN`, fresh execution state
 * (status pending, attempts 0, resultRef null), and stamps plan-level
 * metadata from injected values (depth, model, clock) — never from
 * `Date.now()` inline.
 */

import { z } from "zod";
import type { CheckSpec, Plan, PlanStep, StepCheck, StepCheckKind } from "../shared/plan";
import { CheckSpecSchema, RiskLevelSchema, StepCheckKindSchema } from "../shared/plan";
import { remapRefs } from "./refs";
import type { PlanningDepth } from "../shared/plan";

// ---------------------------------------------------------------------------
// LLM-facing schemas (lenient where models are sloppy)
// ---------------------------------------------------------------------------

/** Tool-version pin carried by plans; validator resolves it via the registry. */
export const TOOL_VERSION_ARG_KEY = "__toolVersion";

/** A check as the model emits it — `kind` is repaired by the normalizer. */
export const LLMCheckSchema = z.object({
  /** Any string; normalized to the closed kind set (unknown → `custom`). */
  kind: z.string().min(1).max(64),
  /** Check-specific payload; feasibility validated in ./validate.ts. */
  spec: z.record(z.string(), z.unknown()).default({}),
  /** Strict checks gate step completion; advisory checks only report. */
  strict: z.boolean().default(true),
});
export type LLMCheck = z.output<typeof LLMCheckSchema>;

/** A step as the model emits it — id optional, risk level optional. */
export const LLMStepSchema = z.object({
  /** Optional; the model may pre-number steps s1..sN but is not required to. */
  id: z.string().min(1).max(40).optional(),
  /** Human-readable; normalizer clips to the plan's 80-char limit. */
  title: z.string().min(1).max(160),
  /** Tool name, `llm.reason`, or `skill.<name>`. */
  action: z.string().min(1).max(120),
  /** May contain `$ref` tokens (Spec §6.5); validated with refs allowed. */
  args: z.record(z.string(), z.unknown()).default({}),
  /** Step ids this step needs results from; normalized + remapped. */
  dependsOn: z.array(z.string().min(1).max(40)).default([]),
  checks: z.array(LLMCheckSchema).default([]),
  /** Repaired to the closed enum; invalid/missing → `medium` (with note). */
  riskLevel: z.string().max(16).optional(),
  /** Why this step exists — shown in plan review. */
  rationale: z.string().max(600).optional(),
  /** Semver pin; moved into `args.__toolVersion` by the normalizer. */
  toolVersion: z.string().min(1).max(32).optional(),
});
export type LLMStep = z.output<typeof LLMStepSchema>;

/** The full plan payload the planner model returns. */
export const LLMPlanSchema = z.object({
  /** Echo of the goal; the normalizer always keeps the input goal instead. */
  goal: z.string().max(4000).optional(),
  assumptions: z.array(z.string().max(600)).default([]),
  steps: z.array(LLMStepSchema).min(1).max(64),
  openQuestions: z.array(z.string().max(600)).default([]),
});
export type LLMPlan = z.output<typeof LLMPlanSchema>;

/** The critic's structured output (deep mode, Spec §6.2). */
export const LLCritiqueSchema = z.object({
  verdict: z.enum(["sound", "needs_revision", "unsalvageable"]),
  issues: z
    .array(
      z.object({
        severity: z.enum(["blocker", "major", "minor"]),
        category: z.enum([
          "missing_dependency",
          "unrealistic_check",
          "unstated_assumption",
          "risk_cluster",
          "unbound_value",
          "ordering",
          "redundancy",
          "other",
        ]),
        /** Step id or path the issue points at. */
        pointer: z.string().max(120).default(""),
        message: z.string().min(1).max(800),
      }),
    )
    .default([]),
});
export type LLCritique = z.output<typeof LLCritiqueSchema>;

// ---------------------------------------------------------------------------
// Boundary parse helper
// ---------------------------------------------------------------------------

/**
 * Parse an untrusted value as an {@link LLMPlan}. Used at boundaries where
 * the payload may not already have been validated by the gateway (tests,
 * replay fixtures, direct callers). The gateway's own schema support is the
 * primary enforcement; this is the defensive inner ring.
 *
 * @param value - untrusted JSON value.
 * @returns the parsed plan, or the zod issues for error reporting.
 */
export function parseLLMPlan(
  value: unknown,
): { ok: true; plan: LLMPlan } | { ok: false; issues: Array<{ path: string; message: string }> } {
  const result = LLMPlanSchema.safeParse(value);
  if (result.success) return { ok: true, plan: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      // SAFETY: zod paths are PropertyKey[]; String() is lossless for our
      // string/number segments and never throws for symbols.
      path: (issue.path ?? []).map((p) => String(p)).join("."),
      message: issue.message,
    })),
  };
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/** Metadata stamped onto the normalized plan — all injected, never ambient. */
export interface NormalizePlanMeta {
  /** The authoritative goal (always wins over the model's echo). */
  goal: string;
  /** Planning depth used to produce the draft. */
  depth: PlanningDepth;
  /** Model id from the gateway response that produced the draft. */
  modelUsed: string;
  /** ISO timestamp from the injected clock. */
  createdAt: string;
}

/** Normalization outcome: the canonical plan plus everything that was repaired. */
export interface NormalizePlanResult {
  plan: Plan;
  /** Human-readable repair notes (duplicated ids, dropped self-deps, ...). */
  notes: string[];
}

/** Internal: known check kinds as a set for O(1) membership. */
const KNOWN_CHECK_KINDS: ReadonlySet<string> = new Set(
  StepCheckKindSchema.options as readonly string[],
);

/** Internal: known risk levels for normalizer repair. */
const KNOWN_RISK_LEVELS: ReadonlySet<string> = new Set(
  RiskLevelSchema.options as readonly string[],
);

/**
 * Normalize one LLM check into a canonical {@link StepCheck}.
 *
 * Repairs: unknown `kind` → `custom` with a rubric note preserving the
 * model's intent; missing rubric on `custom` → fallback rubric; assigned
 * check id `c<n>` in list order.
 *
 * @param check - the model-emitted check.
 * @param index - 1-based position within the step's check list.
 * @param stepTitle - for note strings (audit trail of repairs).
 * @param notes - accumulator for repair notes.
 * @returns the canonical check.
 */
function normalizeCheck(
  check: LLMCheck,
  index: number,
  stepTitle: string,
  notes: string[],
): StepCheck {
  const id = `c${index}`;
  let kind: StepCheckKind;
  const spec: Record<string, unknown> = { isRegex: false, ...(check.spec ?? {}) };

  // The spec payload is model-authored and open-world: parse it through the
  // shared CheckSpecSchema so zod defaults (isRegex) materialize and garbage
  // values (a string timeoutMs, a nested object where a string belongs) are
  // caught HERE, with the raw spec stashed for the repair round.
  const specParse = CheckSpecSchema.safeParse(spec);
  let canonicalSpec: CheckSpec;
  if (specParse.success) {
    canonicalSpec = specParse.data;
  } else {
    canonicalSpec = { isRegex: false, extra: { raw: check.spec ?? {} } };
    notes.push(
      `check ${id} on "${stepTitle}": spec failed schema parse — raw spec stashed in extra.raw`,
    );
  }

  if (KNOWN_CHECK_KINDS.has(check.kind)) {
    kind = check.kind as StepCheckKind;
  } else {
    // Unknown check kind: degrade to a graded rubric check, preserving the
    // model's intent in the rubric text so the repair round (or the user)
    // can tighten it later.
    kind = "custom";
    const originalRubric =
      typeof canonicalSpec.rubric === "string" ? canonicalSpec.rubric : "";
    const suffix = `[normalized from unknown check kind "${check.kind}" on step "${stepTitle}"]`;
    canonicalSpec = {
      ...canonicalSpec,
      rubric:
        originalRubric.length > 0
          ? `${originalRubric} ${suffix}`
          : `The step achieves what its author meant by check kind "${check.kind}". ${suffix}`,
    };
    notes.push(`check ${id} on "${stepTitle}": unknown kind "${check.kind}" normalized to custom`);
  }

  if (
    kind === "custom" &&
    (typeof canonicalSpec.rubric !== "string" || canonicalSpec.rubric.trim().length === 0)
  ) {
    canonicalSpec = {
      ...canonicalSpec,
      rubric: `Step "${stepTitle}" completed its stated purpose (fallback rubric: model omitted one).`,
    };
    notes.push(`check ${id} on "${stepTitle}": custom check missing rubric — fallback added`);
  }

  return { id, kind, spec: canonicalSpec, strict: check.strict };
}

/**
 * Normalize one LLM step into a canonical {@link PlanStep} with the given
 * assigned id. Shared by whole-plan normalization and replan `add` ops
 * (which assign ids after the plan's max index).
 *
 * Repairs: title clipped to 80; risk level defaulted to `medium`; duplicate
 * dependsOn entries de-duplicated preserving order; self-dependencies
 * dropped; `toolVersion` folded into `args.__toolVersion`; `$ref`s remapped
 * through `idMap`.
 *
 * @param step - the model-emitted step.
 * @param assignedId - canonical id (`sN`).
 * @param idMap - model id → canonical id, used to remap dependsOn + $refs.
 * @param notes - accumulator for repair notes.
 * @returns the canonical step with fresh execution state.
 */
export function normalizeLLMStep(
  step: LLMStep,
  assignedId: string,
  idMap: ReadonlyMap<string, string>,
  notes: string[],
): PlanStep {
  // --- title ----------------------------------------------------------------
  let title = step.title.trim();
  if (title.length > 80) {
    notes.push(`step ${assignedId}: title clipped from ${title.length} to 80 chars`);
    title = title.slice(0, 80);
  }
  if (title.length === 0) {
    title = `${step.action} (untitled)`;
    notes.push(`step ${assignedId}: empty title replaced with action name`);
  }

  // --- risk level -------------------------------------------------------------
  let riskLevel: PlanStep["riskLevel"] = "medium";
  if (step.riskLevel !== undefined) {
    if (KNOWN_RISK_LEVELS.has(step.riskLevel)) {
      riskLevel = step.riskLevel as PlanStep["riskLevel"];
    } else {
      notes.push(`step ${assignedId}: invalid riskLevel "${step.riskLevel}" defaulted to medium`);
    }
  }

  // --- dependsOn: remap, drop self-deps, dedupe (order-preserving) -------------
  const deps: string[] = [];
  for (const rawDep of step.dependsOn) {
    const mapped = idMap.get(rawDep) ?? rawDep;
    if (mapped === assignedId) {
      notes.push(`step ${assignedId}: self-dependency "${rawDep}" dropped`);
      continue;
    }
    if (!deps.includes(mapped)) deps.push(mapped);
  }

  // --- args: fold toolVersion pin, remap $refs ---------------------------------
  const args: Record<string, unknown> = { ...(step.args ?? {}) };
  if (step.toolVersion !== undefined && args[TOOL_VERSION_ARG_KEY] === undefined) {
    args[TOOL_VERSION_ARG_KEY] = step.toolVersion;
  }
  const argsWithRemappedRefs = remapRefs(args, idMap) as Record<string, unknown>;

  // --- checks --------------------------------------------------------------------
  const checks = (step.checks ?? []).map((check, i) =>
    normalizeCheck(check, i + 1, title, notes),
  );

  // --- skill marker -----------------------------------------------------------------
  const usesSkill = step.action.startsWith("skill.")
    ? step.action.slice("skill.".length)
    : null;

  return {
    id: assignedId,
    title,
    action: step.action,
    args: argsWithRemappedRefs,
    dependsOn: deps,
    checks,
    riskLevel,
    status: "pending",
    resultRef: null,
    attempts: 0,
    rationale: step.rationale !== undefined ? step.rationale.slice(0, 400) : undefined,
    usesSkill,
  };
}

/**
 * Build the model-id → canonical-id map for a draft's steps.
 *
 * Collision policy (documented resolution): when the model reuses an id for
 * two steps, the FIRST occurrence owns the canonical mapping; later
 * duplicates still receive unique canonical ids but do not steal the map
 * entry (references pointing at the duplicated id bind to the first
 * occurrence, which matches how a human would read the draft). A note is
 * recorded so the repair round can disambiguate if it matters.
 *
 * @param steps - model-emitted steps, in emission order.
 * @param notes - accumulator for collision notes.
 * @returns map from every model-declared id (and every canonical id) to the
 *   canonical id.
 */
function buildIdMap(steps: LLMStep[], notes: string[]): Map<string, string> {
  const idMap = new Map<string, string>();
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const canonical = `s${i + 1}`;
    idMap.set(canonical, canonical); // model already used canonical numbering
    const declared = step.id?.trim();
    if (declared === undefined || declared.length === 0) continue;
    if (idMap.has(declared) && idMap.get(declared) !== canonical) {
      notes.push(
        `duplicate step id "${declared}" — references bind to its first occurrence (${idMap.get(declared)})`,
      );
      continue;
    }
    idMap.set(declared, canonical);
  }
  return idMap;
}

/**
 * Normalize a validated LLM plan payload into a canonical {@link Plan}.
 *
 * Guarantees (Spec §6.4 — the validator trusts these):
 * - step ids are exactly `s1..sN`, unique, in emission order;
 * - `dependsOn` entries are remapped through the id map, self-free,
 *   duplicate-free; entries the map does not know are preserved verbatim so
 *   the validator reports them as unknown dependencies (a silent drop would
 *   hide a real defect);
 * - `$ref`s inside args are remapped through the same id map;
 * - check ids are `c1..cN` within each step, kinds are in the closed set;
 * - execution state is fresh: statuses `pending`, attempts 0, resultRef null;
 * - plan-level metadata (`goal`, `depth`, `modelUsed`, `createdAt`, revision
 *   0) comes exclusively from `meta` — the model's goal echo is discarded
 *   (anti-drift) with a note when it differs materially.
 *
 * @param llmPlan - the gateway-validated LLM payload.
 * @param meta - injected metadata (goal, depth, model, clock).
 * @returns the canonical plan plus repair notes.
 * @example
 * ```ts
 * const { plan, notes } = normalizePlan(llmPlan, {
 *   goal, depth: "fast", modelUsed: response.model, createdAt: clock(),
 * });
 * ```
 */
export function normalizePlan(llmPlan: LLMPlan, meta: NormalizePlanMeta): NormalizePlanResult {
  const notes: string[] = [];
  const steps = llmPlan.steps ?? [];

  const idMap = buildIdMap(steps, notes);
  const planSteps = steps.map((step, i) => normalizeLLMStep(step, `s${i + 1}`, idMap, notes));

  if (meta.goal.trim().length === 0) {
    notes.push("empty goal provided — the plan's goal will fail schema validation");
  } else if (
    llmPlan.goal !== undefined &&
    llmPlan.goal.trim().length > 0 &&
    llmPlan.goal.trim() !== meta.goal.trim()
  ) {
    notes.push("model restated the goal differently — the input goal was kept (anti-drift)");
  }

  const plan: Plan = {
    goal: meta.goal,
    assumptions: (llmPlan.assumptions ?? []).map((a) => a.slice(0, 600)),
    steps: planSteps,
    openQuestions: (llmPlan.openQuestions ?? []).map((q) => q.slice(0, 600)),
    createdAt: meta.createdAt,
    modelUsed: meta.modelUsed,
    depth: meta.depth,
    revision: 0,
  };
  return { plan, notes };
}

