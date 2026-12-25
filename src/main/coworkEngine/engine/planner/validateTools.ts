// planner/validateTools.ts — tool-contract, $ref and check-feasibility validation.

/**
 * The tool-aware half of plan validation (Spec §6.4 checks 3–5). Everything
 * in this file needs to know what a TOOL is — its zod schema, its registry
 * entry, its resultDoc — as opposed to the purely structural checks that
 * live in ./validate.ts.
 *
 * Stages implemented here:
 *
 * - {@link validateArgsWithRefs} — args vs the tool's zod schema, with
 *   whole-value `$ref` placeholders allowed (two-parse algorithm, see the
 *   function doc).
 * - {@link validateToolContracts} — actions exist in the registry (or are
 *   the sanctioned pseudo-tools), pinned `__toolVersion`s resolve exactly,
 *   args pass schema validation.
 * - {@link validateRefs} — every `$ref` targets an existing step that is a
 *   declared dependency (direct or topological ancestor); the referenced
 *   field is documented by the producing tool's resultDoc; embedded refs
 *   are flagged as warnings.
 * - {@link validateChecks} — per-kind check spec feasibility, and strict
 *   checks on every world-changing step.
 *
 * The orchestrator ({@link ./validate.validatePlan}) runs these after the
 * structural checks; `warn`-severity findings never fail a plan.
 */

import type { ZodType } from "zod";
import type { Plan, PlanStep, StepCheck, StepCheckKind } from "../shared/plan";
import type { ToolRegistry } from "../shared/tool";
import { collectRefs, removeRefKeys, stripRefs } from "./refs";
import { TOOL_VERSION_ARG_KEY } from "./planSchema";
import type { PlanIssue } from "./types";

// ---------------------------------------------------------------------------
// Shared issue factories (also used by ./validate.ts)
// ---------------------------------------------------------------------------

/** Make an error issue (factory keeps severity handling in one place). */
export function makeIssue(
  code: string,
  message: string,
  extra: { path?: string; stepId?: string } = {},
): PlanIssue {
  return { code, message, severity: "error", ...extra };
}

/** Make a warning issue — returned but never failing. */
export function makeWarnIssue(
  code: string,
  message: string,
  extra: { path?: string; stepId?: string } = {},
): PlanIssue {
  return { code, message, severity: "warn", ...extra };
}

/** Zod issue path (PropertyKey[]) → dotted/bracketed string, e.g. `items[2].id`. */
function encodeZodPath(path: ReadonlyArray<PropertyKey>): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") {
      out += `[${seg}]`;
    } else {
      const key = String(seg);
      out += out.length === 0 ? key : `.${key}`;
    }
  }
  return out;
}

/** True when the action is the pure-reasoning pseudo-tool. */
function isLlmReasonAction(action: string): boolean {
  return action === "llm.reason";
}

/** True when the action is a skill invocation marker (`skill.<name>`). */
function isSkillAction(action: string): boolean {
  return action.startsWith("skill.") && action.length > "skill.".length;
}

// ---------------------------------------------------------------------------
// Args vs tool schema, with $refs allowed
// ---------------------------------------------------------------------------

/** Result of validating one step's args against a tool schema. */
export interface ArgsValidationResult {
  /** True when no error-severity issues were found. */
  ok: boolean;
  /** Real schema violations (non-ref-attributable). */
  issues: PlanIssue[];
  /** Ref-caused degradations the caller should surface. */
  warnings: PlanIssue[];
}

/**
 * Validate args against a tool's zod schema with `$ref` placeholders allowed.
 *
 * Algorithm (deterministic, documented resolution of the "ref breaks the
 * schema" problem — a bound ref may be ANY type, so a ref-valued field can
 * never be type-checked before dispatch):
 *
 * 1. Collect whole-value refs ({@link collectRefs}, `exact` kind only).
 * 2. If none: plain `safeParse`, all issues reported.
 * 3. Else: `safeParse` the ref-stripped copy ({@link stripRefs}). Issues
 *    whose path sits AT or UNDER a ref path are ref-attributable → ignored.
 * 4. If issues remain that are NOT ref-attributable: re-parse with the
 *    ref-valued object keys REMOVED ({@link removeRefKeys}). An issue whose
 *    path disappears in that second parse is ref-caused (e.g. a
 *    discriminated union keyed on a ref-valued field) → downgraded to a
 *    warning; issues that persist are real violations.
 *
 * The `__toolVersion` pin key (see ./planSchema.ts) is stripped before
 * validation — it is plan metadata, not a tool argument.
 *
 * @param schema - the tool's zod schema (unknown-typed at the port).
 * @param args - the step's args value; non-object values are parsed as-is.
 * @param context - step context for issue paths.
 * @param context.stepId - owning step id.
 * @param context.action - tool name for messages.
 * @returns ok + issues (errors) + warnings (ref-caused degradations).
 */
export function validateArgsWithRefs(
  schema: ZodType<unknown>,
  args: unknown,
  context: { stepId: string; action: string } = { stepId: "?", action: "?" },
): ArgsValidationResult {
  const cleanArgs =
    args !== null && typeof args === "object" && !Array.isArray(args)
      ? stripVersionPin(args as Record<string, unknown>)
      : args;

  const refs = collectRefs(cleanArgs).filter((r) => r.kind === "exact");
  const refPaths = refs.map((r) => r.path);

  const parse = (value: unknown): Array<{ path: string; message: string }> => {
    const result = schema.safeParse(value);
    if (result.success) return [];
    return result.error.issues.map((i) => ({
      path: encodeZodPath(i.path ?? []),
      message: i.message,
    }));
  };

  const makeIssueAt = (p: { path: string; message: string }): PlanIssue =>
    makeIssue(
      "plan.args_invalid",
      `Step ${context.stepId} (${context.action}) args invalid at "${p.path || "<root>"}": ${p.message}`,
      { stepId: context.stepId, path: `args${p.path.length > 0 ? "." : ""}${p.path}` },
    );

  if (refPaths.length === 0) {
    const parsed = parse(cleanArgs);
    return { ok: parsed.length === 0, issues: parsed.map(makeIssueAt), warnings: [] };
  }

  // Parse 1: ref-stripped copy; drop issues at/under ref paths.
  const first = parse(stripRefs(cleanArgs));
  const remaining = first.filter(
    (p) =>
      !refPaths.some(
        (rp) => p.path === rp || p.path.startsWith(`${rp}.`) || p.path.startsWith(`${rp}[`),
      ),
  );
  if (remaining.length === 0) {
    return {
      ok: true,
      issues: [],
      warnings: [
        makeWarnIssue(
          "ref.unverifiable",
          `Step ${context.stepId} args contain ${refPaths.length} $ref placeholder(s) (${refPaths
            .map((p) => `$${p}`)
            .join(", ")}) — their bound types are checked at dispatch time`,
          { stepId: context.stepId, path: "args" },
        ),
      ],
    };
  }

  // Parse 2: ref keys removed — issues that vanish were ref-caused.
  const second = parse(removeRefKeys(cleanArgs));
  const secondPaths = new Set(second.map((p) => p.path));
  const real: PlanIssue[] = [];
  const refCaused: PlanIssue[] = [];
  for (const p of remaining) {
    if (secondPaths.has(p.path)) {
      real.push(makeIssueAt(p));
    } else {
      refCaused.push(
        makeWarnIssue(
          "ref.unverifiable",
          `Step ${context.stepId} args issue at "${p.path || "<root>"}" is caused by an unbound $ref (${p.message}) — verified at dispatch time`,
          { stepId: context.stepId, path: `args${p.path.length > 0 ? "." : ""}${p.path}` },
        ),
      );
    }
  }
  return { ok: real.length === 0, issues: real, warnings: refCaused };
}

/** Remove the `__toolVersion` pin from an args record (copy). */
function stripVersionPin(args: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(args, TOOL_VERSION_ARG_KEY)) return args;
  const out: Record<string, unknown> = { ...args };
  delete out[TOOL_VERSION_ARG_KEY];
  return out;
}

// ---------------------------------------------------------------------------
// Tool registry contracts
// ---------------------------------------------------------------------------

/**
 * Tool-contract checks: every action exists in the registry (or is one of
 * the sanctioned pseudo-tools `llm.reason` / `skill.<name>`), pinned
 * versions resolve exactly, and args pass the tool's schema with refs
 * allowed.
 *
 * Skipped entirely when no registry is injected (degraded mode — see
 * PlannerDeps). `skill.*` steps skip registry lookup (the skills module
 * owns their contracts). `llm.reason` IS a registered tool and its args are
 * validated like any other — the spec demands mechanical verifiability, and
 * a schema mismatch must surface at plan time, not mid-execution.
 *
 * @param plan - the plan to inspect.
 * @param registry - the tool registry.
 * @returns issues (errors) and warnings.
 */
export function validateToolContracts(
  plan: Plan,
  registry: ToolRegistry,
): { issues: PlanIssue[]; warnings: PlanIssue[] } {
  const issues: PlanIssue[] = [];
  const warnings: PlanIssue[] = [];

  for (const step of plan.steps) {
    const action = step.action;
    if (isSkillAction(action)) continue;

    const tool = registry.get(action);
    if (tool === undefined) {
      issues.push(
        makeIssue(
          "plan.unknown_tool",
          `Step ${step.id} uses unknown tool "${action}" — not in the registry`,
          { stepId: step.id, path: `${step.id}.action` },
        ),
      );
      continue;
    }

    // Version pin: exact lookup first; report the available version on miss.
    const pinned = step.args[TOOL_VERSION_ARG_KEY];
    if (pinned !== undefined) {
      if (typeof pinned !== "string" || pinned.length === 0) {
        issues.push(
          makeIssue(
            "plan.tool_version_invalid",
            `Step ${step.id} pins ${TOOL_VERSION_ARG_KEY} as a non-string`,
            { stepId: step.id, path: `${step.id}.args.${TOOL_VERSION_ARG_KEY}` },
          ),
        );
      } else {
        const exact = registry.getVersion(action, pinned);
        if (exact === undefined) {
          issues.push(
            makeIssue(
              "plan.tool_version_mismatch",
              `Step ${step.id} pins tool "${action}" at version "${pinned}" but the registry has "${tool.version}"`,
              { stepId: step.id, path: `${step.id}.args.${TOOL_VERSION_ARG_KEY}` },
            ),
          );
        }
      }
    }

    const argsResult = validateArgsWithRefs(tool.schema, step.args, {
      stepId: step.id,
      action,
    });
    issues.push(...argsResult.issues);
    warnings.push(...argsResult.warnings);
  }
  return { issues, warnings };
}

// ---------------------------------------------------------------------------
// $ref targets
// ---------------------------------------------------------------------------

/** Result-doc field names accepted generically (result envelope roots). */
const RESULT_ROOT_FIELDS: ReadonlySet<string> = new Set([
  "result",
  "output",
  "value",
  "data",
  "ok",
  "error",
  "meta",
  "content",
  "text",
]);

/**
 * Extract the set of field names a tool's `resultDoc` plausibly documents.
 * Generous by design: every word token ≥ 2 characters counts, so prose like
 * "Returns the created issue with its number, title, url" documents
 * `number`, `title` and `url`. False acceptance is preferred to false
 * rejection — the executor still hard-fails on unbindable refs.
 */
function documentedFields(resultDoc: string): Set<string> {
  const fields = new Set<string>();
  for (const token of resultDoc.split(/[^A-Za-z0-9_$]+/)) {
    if (token.length >= 2) fields.add(token);
  }
  return fields;
}

/**
 * Segments of a ref field path, index suffixes stripped:
 * `result.items[2].id` → `["result", "items", "id"]`.
 */
function fieldPathSegments(fieldPath: string): string[] {
  return fieldPath
    .split(".")
    .flatMap((seg) => {
      const m = /^([^(]+)\((\d+)\)$/.exec(seg);
      return m ? [m[1]!, m[2]!] : [seg];
    })
    .map((seg) => seg.replace(/\[\d+\]$/, ""))
    .filter((seg) => seg.length > 0);
}

/**
 * `$ref` target checks. For every exact (whole-value) ref in every step's
 * args:
 *
 * - the target step must exist (`plan.ref_unknown_step`);
 * - the target must be a declared dependency — in `dependsOn` or a
 *   transitive ancestor of it (`plan.ref_not_dependency`) — otherwise the
 *   executor could bind before the producer ran;
 * - the referenced field must be documented by the producing tool's
 *   `resultDoc` (`plan.ref_field_not_documented`), with undocumented-but-
 *   unverifiable cases (no registry entry, `llm.reason`, `skill.*`, empty
 *   resultDoc, whole-result refs) accepted generically as `ref.unverifiable`
 *   warnings;
 * - refs embedded inside longer strings are flagged `ref.embedded`
 *   warnings: the executor binds whole values only, so an embedded token
 *   would silently stay unbound.
 *
 * @param plan - the plan to inspect.
 * @param ancestors - precomputed transitive ancestors
 *   ({@link ./validate.computeTopologicalAncestors}); computed here when
 *   omitted.
 * @param registry - optional registry (absent → field checks degrade to
 *   warnings).
 * @returns issues (errors) and warnings.
 */
export function validateRefs(
  plan: Plan,
  ancestors?: Map<string, Set<string>>,
  registry?: ToolRegistry,
): { issues: PlanIssue[]; warnings: PlanIssue[] } {
  const issues: PlanIssue[] = [];
  const warnings: PlanIssue[] = [];
  const byId = new Map(plan.steps.map((s) => [s.id, s] as const));
  const ancestorMap =
    ancestors ??
    new Map<string, Set<string>>(
      plan.steps.map((s) => [s.id, transitiveDeps(plan.steps, s.id, new Set())] as const),
    );

  for (const step of plan.steps) {
    const found = collectRefs(step.args);
    for (const ref of found) {
      const where = { stepId: step.id, path: `args.${ref.path}` };

      if (ref.kind === "embedded") {
        warnings.push(
          makeWarnIssue(
            "ref.embedded",
            `Step ${step.id} embeds $ref "${ref.ref}" inside a longer string at "${ref.path}" — the executor binds whole values only; move it to its own field`,
            where,
          ),
        );
        continue;
      }

      // Exact refs: structural checks first.
      const targetId = ref.stepId;
      if (targetId === null) {
        issues.push(
          makeIssue(
            "plan.ref_malformed",
            `Step ${step.id} has a malformed $ref "${ref.ref}" at "${ref.path}" (expected $stepId.field.path)`,
            where,
          ),
        );
        continue;
      }
      const target = byId.get(targetId);
      if (target === undefined) {
        issues.push(
          makeIssue(
            "plan.ref_unknown_step",
            `Step ${step.id} references unknown step "${targetId}" via "${ref.ref}"`,
            where,
          ),
        );
        continue;
      }
      const declared =
        step.dependsOn.includes(targetId) || (ancestorMap.get(step.id) ?? new Set<string>()).has(targetId);
      if (!declared) {
        issues.push(
          makeIssue(
            "plan.ref_not_dependency",
            `Step ${step.id} references "${ref.ref}" but does not depend on ${targetId} (directly or transitively)`,
            where,
          ),
        );
      }

      // Field-documentation check (degrades to a warning when unverifiable).
      const fieldPath = ref.fieldPath ?? "";
      const segments = fieldPathSegments(fieldPath);
      const nonRoot = segments.filter((seg) => !RESULT_ROOT_FIELDS.has(seg));

      const tool = registry?.get(target.action);
      if (
        registry === undefined ||
        tool === undefined ||
        isLlmReasonAction(target.action) ||
        isSkillAction(target.action)
      ) {
        warnings.push(
          makeWarnIssue(
            "ref.unverifiable",
            `Ref "${ref.ref}" targets ${target.action} whose result shape is not registry-documented — accepted generically, verified at dispatch`,
            where,
          ),
        );
        continue;
      }
      if (typeof tool.resultDoc !== "string" || tool.resultDoc.trim().length === 0) {
        warnings.push(
          makeWarnIssue(
            "ref.unverifiable",
            `Ref "${ref.ref}" targets tool "${target.action}" with an empty resultDoc — accepted generically`,
            where,
          ),
        );
        continue;
      }
      if (nonRoot.length === 0) {
        warnings.push(
          makeWarnIssue(
            "ref.unverifiable",
            `Ref "${ref.ref}" binds the whole result of ${targetId} — shape verified at dispatch`,
            where,
          ),
        );
        continue;
      }
      const documented = documentedFields(tool.resultDoc);
      const anyDocumented = nonRoot.some((seg) => documented.has(seg));
      if (anyDocumented) {
        warnings.push(
          makeWarnIssue(
            "ref.unverifiable",
            `Ref "${ref.ref}" binds a documented field of ${targetId} (${target.action}) — exact value verified at dispatch`,
            where,
          ),
        );
      } else {
        issues.push(
          makeIssue(
            "plan.ref_field_not_documented",
            `Step ${step.id} refs "${ref.ref}" but tool "${target.action}" does not document field(s) ${nonRoot
              .map((s) => `"${s}"`)
              .join(", ")} (resultDoc: ${tool.resultDoc.slice(0, 120)})`,
            where,
          ),
        );
      }
    }
  }
  return { issues, warnings };
}

/** Transitive dependency closure of one step (cycle-tolerant local DFS). */
function transitiveDeps(
  steps: ReadonlyArray<{ id: string; dependsOn: string[] }>,
  id: string,
  visiting: Set<string>,
): Set<string> {
  if (visiting.has(id)) return new Set(); // cycle guard — reported by the DAG check
  visiting.add(id);
  const out = new Set<string>();
  const node = steps.find((s) => s.id === id);
  if (node !== undefined) {
    for (const dep of node.dependsOn) {
      if (!steps.some((s) => s.id === dep)) continue; // unknown dep — reported elsewhere
      out.add(dep);
      for (const far of transitiveDeps(steps, dep, visiting)) out.add(far);
    }
  }
  visiting.delete(id);
  return out;
}

// ---------------------------------------------------------------------------
// Check feasibility and strict-check coverage
// ---------------------------------------------------------------------------

/** Required spec fields per check kind (feasibility, Spec §6.4 check 4). */
const CHECK_REQUIRED_SPEC_FIELDS: Readonly<Record<StepCheckKind, readonly string[]>> = {
  command_exit_zero: ["command"],
  file_exists: ["path"],
  file_contains: ["path", "pattern"],
  file_absent: ["path"],
  schema_valid: ["jsonShape"],
  test_pass: ["command"],
  diff_reviewed: [], // special-cased: expectedDiffHash OR extra.reviewer === "human"
  output_nonempty: ["field"],
  custom: ["rubric"],
};

/**
 * Check-feasibility validation:
 *
 * - every check's spec carries the required fields for its kind (non-empty
 *   strings; `command` a non-empty string array; `jsonShape` a non-empty
 *   object);
 * - `diff_reviewed` carries `expectedDiffHash` or `extra.reviewer === "human"`;
 * - `timeoutMs`, when present, is a positive integer;
 * - every world-changing step (tool with `readOnly: false`, plus every
 *   `skill.*` step — conservatively world-changing since a skill may do
 *   anything) carries at least one STRICT check.
 *
 * @param plan - the plan to inspect.
 * @param registry - optional registry (absent → strict-coverage checks only
 *   apply to skill steps; tool risk is unknown).
 * @returns error-severity issues.
 */
export function validateChecks(plan: Plan, registry?: ToolRegistry): PlanIssue[] {
  const issues: PlanIssue[] = [];

  for (const step of plan.steps) {
    for (const check of step.checks) {
      issues.push(...validateCheckSpec(check, step));
    }

    // Strict-check coverage on world-changing steps.
    const tool = registry?.get(step.action);
    const worldChanging =
      isSkillAction(step.action) || (tool !== undefined && tool.readOnly === false);
    if (worldChanging) {
      const strict = step.checks.filter((c) => c.strict).length;
      if (strict === 0) {
        issues.push(
          makeIssue(
            "plan.missing_strict_check",
            `Step ${step.id} ("${step.title}", ${step.action}) changes the world but has no strict check — add at least one mechanically verifiable check`,
            { stepId: step.id, path: `${step.id}.checks` },
          ),
        );
      }
    }
  }
  return issues;
}

/** Feasibility of one check's spec against its kind's contract. */
function validateCheckSpec(check: StepCheck, step: PlanStep): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const where = { stepId: step.id, path: `${step.id}.checks.${check.id}` };
  const spec = check.spec ?? {};
  // SAFETY: CheckSpec is a closed object type, but spec payloads are
  // open-world (per-kind fields + the `extra` bag, authored by models);
  // the record view is the documented access path for per-kind probing.
  const specRecord = spec as unknown as Record<string, unknown>;

  if (check.kind === "diff_reviewed") {
    const hasHash = typeof spec.expectedDiffHash === "string" && spec.expectedDiffHash.length > 0;
    const extra = (spec.extra ?? {}) as Record<string, unknown>;
    const humanReviewed = extra.reviewer === "human";
    if (!hasHash && !humanReviewed) {
      issues.push(
        makeIssue(
          "plan.check_spec_missing_fields",
          `Check ${check.id} on ${step.id} (diff_reviewed) needs spec.expectedDiffHash or spec.extra.reviewer === "human"`,
          where,
        ),
      );
    }
  } else {
    for (const field of CHECK_REQUIRED_SPEC_FIELDS[check.kind] ?? []) {
      const value = specRecord[field];
      const missing =
        value === undefined ||
        value === null ||
        (typeof value === "string" && value.trim().length === 0) ||
        (Array.isArray(value) && value.length === 0) ||
        (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
      if (missing) {
        issues.push(
          makeIssue(
            "plan.check_spec_missing_fields",
            `Check ${check.id} on ${step.id} (${check.kind}) is missing required spec field "${field}"`,
            where,
          ),
        );
      }
    }
    if (check.kind === "command_exit_zero" || check.kind === "test_pass") {
      const command = specRecord.command;
      if (Array.isArray(command) && !command.every((c) => typeof c === "string" && c.length > 0)) {
        issues.push(
          makeIssue(
            "plan.check_spec_invalid",
            `Check ${check.id} on ${step.id} (${check.kind}) command must be an array of non-empty strings`,
            where,
          ),
        );
      }
    }
  }

  if (spec.timeoutMs !== undefined) {
    const t = spec.timeoutMs;
    if (typeof t !== "number" || !Number.isInteger(t) || t <= 0) {
      issues.push(
        makeIssue(
          "plan.check_spec_invalid",
          `Check ${check.id} on ${step.id} has invalid timeoutMs ${String(t)} (positive integer required)`,
          where,
        ),
      );
    }
  }
  if (spec.cwd !== undefined && typeof spec.cwd !== "string") {
    issues.push(
      makeIssue("plan.check_spec_invalid", `Check ${check.id} on ${step.id} has non-string cwd`, where),
    );
  }
  return issues;
}
