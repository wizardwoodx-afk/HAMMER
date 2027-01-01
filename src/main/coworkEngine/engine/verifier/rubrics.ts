/**
 * Outer-verifier rubrics — the prompt fragments and output contract for the
 * per-run grading horizon (Spec §5.4, table row 2: "Agentic QA: a fresh
 * grading pass over the whole run result against the goal").
 *
 * Everything here is a DETERMINISTIC builder: same inputs → byte-identical
 * prompt (CONVENTIONS §4 — anything serialized into a prompt must be stable,
 * so the gateway's prompt-prefix cache keeps hitting; Spec §5.5 U5).
 *
 * The grader is deliberately adversarial ("grade honestly, evidence-only, no
 * benefit of the doubt") because the evaluator-optimizer loop only improves
 * the system when the evaluator refuses to rubber-stamp the optimizer's
 * output — the core lesson of the harness literature (Spec §5.4).
 */

import { z } from "zod";
import { assertNever } from "../shared/errors";
import { dedent, truncateWithMarker } from "../shared/text";
import type { LocalFailure, ModelGrade } from "./types";
import type { Plan } from "../shared/plan";

// ---------------------------------------------------------------------------
// Contract bounds (the model is allowed to overshoot; we clamp deterministically)
// ---------------------------------------------------------------------------

/** Hard cap on grader notes, per the verifier.outer.grade payload contract. */
export const NOTES_MAX_CHARS = 500;
/** Hard cap on evidence gaps listed by the grader. */
export const EVIDENCE_GAPS_MAX = 5;
/** Hard cap on the suggested fix (the self-critique repair hint). */
export const SUGGESTED_FIX_MAX_CHARS = 400;
/** Per-gap character cap after clamping. */
export const EVIDENCE_GAP_MAX_CHARS = 200;
/** Generation budget for the grading call. */
export const GRADER_MAX_TOKENS = 900;
/** Clip applied to the answer text embedded in the grader prompt. */
export const ANSWER_PROMPT_MAX_CHARS = 4_000;

/**
 * The structured-output schema for the grading call. Bounds are LENIENT on
 * purpose: a model that returns score 1.07 or 600-char notes should not fail
 * the whole call — {@link clampModelGrade} enforces the real contract
 * deterministically afterwards (defense in depth).
 */
export const OuterGradeModelSchema = z.object({
  passed: z.boolean(),
  score: z.number(),
  notes: z.string(),
  evidenceGaps: z.array(z.string()),
  suggestedFix: z.string(),
});

/** Parsed shape of {@link OuterGradeModelSchema}. */
export type OuterGradeModel = z.infer<typeof OuterGradeModelSchema>;

/**
 * Clamp a parsed model grade to the verifier contract: score ∈ [0,1] rounded
 * to 4 decimals, notes ≤ {@link NOTES_MAX_CHARS} with an explicit cut marker,
 * ≤ {@link EVIDENCE_GAPS_MAX} gaps of ≤ {@link EVIDENCE_GAP_MAX_CHARS} chars
 * (blank gaps dropped), fix ≤ {@link SUGGESTED_FIX_MAX_CHARS}.
 *
 * @param raw - The gateway-validated structured output.
 * @returns The clamped {@link ModelGrade}; never throws.
 */
export function clampModelGrade(raw: OuterGradeModel): ModelGrade {
  const score = Number.isFinite(raw.score) ? Math.min(1, Math.max(0, raw.score)) : 0;
  const notes = raw.notes.trim();
  const gaps = raw.evidenceGaps
    .map((gap) => gap.trim())
    .filter((gap) => gap.length > 0)
    .slice(0, EVIDENCE_GAPS_MAX)
    .map((gap) => (gap.length > EVIDENCE_GAP_MAX_CHARS ? `${gap.slice(0, EVIDENCE_GAP_MAX_CHARS - 1)}…` : gap));
  const fix = raw.suggestedFix.trim();
  return {
    passed: raw.passed === true,
    score: Math.round(score * 10_000) / 10_000,
    notes:
      notes.length > NOTES_MAX_CHARS
        ? `${notes.slice(0, NOTES_MAX_CHARS - 1)}…`
        : notes,
    evidenceGaps: gaps,
    suggestedFix:
      fix.length > SUGGESTED_FIX_MAX_CHARS ? `${fix.slice(0, SUGGESTED_FIX_MAX_CHARS - 1)}…` : fix,
  };
}

// ---------------------------------------------------------------------------
// System rubric
// ---------------------------------------------------------------------------

/** The grader system prompt — a STABLE block (never inject variables here). */
export const GRADER_SYSTEM = dedent(`
  You are the Outer Verifier of Work, grading a finished agent run against
  its goal. You are the evaluator half of an evaluator-optimizer loop: the
  system only improves if you refuse to rubber-stamp the run's own claims.

  Grade honestly and strictly:
  1. Evidence only. Every judgment must trace to a provided EVIDENCE line or
     to the ANSWER text. No benefit of the doubt, no filling gaps with
     plausible assumptions. If evidence for a claim is missing, the claim is
     unverified — say so in evidenceGaps.
  2. The run's own statements are NOT evidence. Digest lines (file digests,
     recorded observations) and [local] pre-check lines are. [local] lines
     are deterministic facts; they override any optimism in the ANSWER.
  3. Cite step ids (s1, s2, ...) in notes wherever a judgment refers to a
     step, so the repair pass can act on your notes mechanically.
  4. score is calibrated: 1.0 only when the goal is fully met with complete
     evidence; 0.5 when partially met or evidence is inconclusive; 0 when the
     goal is not met or evidence contradicts the ANSWER.
  5. passed = goal met AND promised artifacts complete AND no regression
     shown by the evidence. When in doubt, passed = false and score <= 0.4.
  6. suggestedFix (only when failed): the smallest plan change that would fix
     the failure — which step to add, modify or remove, phrased for a planner
     that will replan once with your note in context.

  Respond ONLY with a JSON object with exactly these fields:
  { "passed": boolean, "score": number (0..1), "notes": string,
    "evidenceGaps": string[] (max 5), "suggestedFix": string }
`);

/**
 * The scoring rubric checklist — the calibration anchor the grader walks
 * before scoring. Embedded as the first section of the user prompt (after
 * the stable system block) so the checklist itself is cache-stable per run.
 */
export const GRADING_RUBRIC = dedent(`
  Score each dimension, then aggregate:
  - Goal satisfaction: does the ANSWER deliver what the GOAL asked, fully
    and literally? (weight 0.4 — partial delivery caps the total at 0.6)
  - Artifact completeness: every file the plan promised exists with the
    promised shape (evidence digest lines). (weight 0.25)
  - No regression: recorded observations show no failing test/command that
    passed before, and no promised file was later removed. (weight 0.2)
  - Evidence quality: the ANSWER's claims are each backed by an evidence
    line; unbacked claims must be listed in evidenceGaps. (weight 0.15)

  Hard rules that override the aggregate:
  - Any [local] failure line means passed = false and score <= 0.49.
  - A missing promised file means passed = false.
  - An ANSWER that contradicts an evidence line means score <= 0.2.
`);

/** Machine-readable description of the evidence line formats (for docs/tests). */
export const EVIDENCE_FORMAT = dedent(`
  Evidence lines are one-fact-per-line records, produced by read-only
  inspection at verification time:
  - "s:<stepId> <path> -> <contentDigest> + <first 160 chars>" — a file the
    step targeted, read back at grading time (32KB cap per file).
  - "s:<stepId> <path> -> MISSING (<code>)" — the targeted file is absent.
  - "s:<stepId> obs <tool> ok=<bool> digest=<digest>[ truncated][ ref=<ref>]"
    — the recorded observation for a tool step; tools are NEVER re-run at
    grading time, recorded observations are the only shell evidence.
  - "artifact <ref>" — a run-store artifact pointer holding full content.
  - "[local] ..." — deterministic pre-check result; ground truth.
`);

// ---------------------------------------------------------------------------
// Prompt builders (deterministic)
// ---------------------------------------------------------------------------

/** Inputs to the grader user prompt; all sections are required. */
export interface GraderPromptInput {
  goal: string;
  /** Compact per-step table from {@link buildPlanTable}. */
  planTable: string;
  /** Evidence digest lines (already includes [local] pre-check lines). */
  evidenceLines: readonly string[];
  /** The answer under review. */
  answer: string;
}

/** The evidence-legend line rendered above the EVIDENCE section. */
const EVIDENCE_LEGEND =
  "Line formats: 's:<stepId> <path> -> <digest> + <excerpt>' = file read back at grading time; " +
  "'s:<stepId> obs <tool> ok=<bool> ...' = recorded observation (tools are never re-run); " +
  "'artifact <ref>' = run-store pointer; '[local] ...' = deterministic pre-check fact.";

/**
 * Build the grader user prompt. Section order is fixed (RUBRIC → GOAL →
 * PLAN → EVIDENCE → ANSWER) so the prefix up to EVIDENCE is stable across
 * grading attempts of the same run — the cache-friendly layout of Spec §5.5
 * (only the tail — late evidence lines and the answer — varies between
 * attempts).
 *
 * @param input - The four prompt sections.
 * @returns The full user message text.
 */
export function buildGraderUser(input: GraderPromptInput): string {
  const evidence =
    input.evidenceLines.length > 0 ? input.evidenceLines.join("\n") : "(no evidence collected)";
  const answer = truncateWithMarker(input.answer, ANSWER_PROMPT_MAX_CHARS, "run-store answer record");
  return dedent(`
    ${GRADING_RUBRIC}

    # GOAL

    ${input.goal.trim()}

    # PLAN (as executed)

    ${input.planTable.trim()}

    # EVIDENCE

    ${EVIDENCE_LEGEND}

    ${evidence}

    # ANSWER UNDER REVIEW

    ${answer.text}
  `);
}

/** Clip width for step titles inside the plan table. */
const PLAN_TITLE_MAX_CHARS = 44;
/** Max checks listed per step row before a marker cuts the cell. */
const PLAN_CHECKS_PER_ROW = 4;

/**
 * Render the executed plan as a compact markdown table — one row per step:
 * `| s1 | fs.write | Write report.md | done | c1:file_exists c2:file_contains(adv) |`.
 * Rows appear in plan order (never topological re-ordering) so the table is
 * byte-stable for the same plan object.
 *
 * @param plan - The executed plan projection (statuses updated).
 * @returns The table text, headed by a one-line summary row.
 */
export function buildPlanTable(plan: Plan): string {
  const header = `| step | tool | title | status | checks |`;
  const divider = `|------|------|-------|--------|--------|`;
  const rows: string[] = [];
  for (const step of plan.steps) {
    const title =
      step.title.length > PLAN_TITLE_MAX_CHARS
        ? `${step.title.slice(0, PLAN_TITLE_MAX_CHARS - 1)}…`
        : step.title;
    const checks =
      step.checks.length === 0
        ? "(none)"
        : step.checks
            .slice(0, PLAN_CHECKS_PER_ROW)
            .map((c) => `${c.id}:${c.kind}${c.strict ? "" : "(adv)"}`)
            .join(" ") +
          (step.checks.length > PLAN_CHECKS_PER_ROW
            ? ` +${step.checks.length - PLAN_CHECKS_PER_ROW} more`
            : "");
    rows.push(`| ${step.id} | ${step.action} | ${title} | ${step.status} | ${checks} |`);
  }
  const meta = `${plan.steps.length} steps · revision ${plan.revision} · depth ${plan.depth} · model ${plan.modelUsed}`;
  return [meta, "", header, divider, ...rows].join("\n");
}

// ---------------------------------------------------------------------------
// Repair hint (self-critique, Spec §6.6 reflection-in-miniature)
// ---------------------------------------------------------------------------

/** Inputs to the repair-hint builder. */
export interface RepairHintInput {
  goal: string;
  /** Local pre-check failures (deterministic ground truth). */
  failures: readonly LocalFailure[];
  /** Model-identified evidence gaps. */
  gaps: readonly string[];
  /** The model's own fix suggestion, when it produced one. */
  suggestedFix: string;
}

/**
 * Build the one-shot repair hint for a failed run — the verbal
 * self-reflection phrased as planner instructions: WHAT WENT WRONG (facts)
 * then WHAT TO CHANGE IN THE PLAN (actions). The runtime injects this note
 * into exactly ONE replan; the verifier never loops on its own (Spec §5.4:
 * "either fix forward (one repair attempt ...) or replan").
 *
 * @param input - Failure facts plus the model's suggestion.
 * @returns The hint, clamped to {@link SUGGESTED_FIX_MAX_CHARS} chars.
 */
export function buildRepairHint(input: RepairHintInput): string {
  const whatWentWrong: string[] = [];
  for (const failure of input.failures) {
    switch (failure.kind) {
      case "world_changing_unverified":
        whatWentWrong.push(
          `step ${failure.stepId ?? "?"} changed the world without a passing strict check (${failure.detail})`,
        );
        break;
      case "promised_file_missing":
        whatWentWrong.push(`promised file ${failure.path ?? "?"} is missing (${failure.detail})`);
        break;
      case "zero_sum_violation":
        whatWentWrong.push(failure.detail);
        break;
      default:
        whatWentWrong.push(assertNever(failure.kind, `Unhandled local failure kind ${String(failure.kind)}`));
    }
  }
  for (const gap of input.gaps.slice(0, EVIDENCE_GAPS_MAX)) {
    whatWentWrong.push(`evidence gap: ${gap}`);
  }

  const whatToChange: string[] = [];
  if (input.suggestedFix) {
    whatToChange.push(input.suggestedFix);
  }
  for (const failure of input.failures) {
    switch (failure.kind) {
      case "world_changing_unverified":
        whatToChange.push(`add a strict acceptance check to ${failure.stepId ?? "the failing step"}`);
        break;
      case "promised_file_missing":
        whatToChange.push(
          `add or repair the step that produces ${failure.path ?? "the missing file"} before the run ends`,
        );
        break;
      case "zero_sum_violation":
        whatToChange.push("drive every step to a terminal status (done/failed/skipped) before synthesis");
        break;
      default:
        whatToChange.push(assertNever(failure.kind, `Unhandled local failure kind ${String(failure.kind)}`));
    }
  }
  if (whatToChange.length === 0) {
    whatToChange.push("re-run the failing steps with the failure context kept in-context");
  }

  const hint = dedent(`
    GOAL (unchanged): ${input.goal.trim()}

    WHAT WENT WRONG:
    ${whatWentWrong.map((line) => `- ${line}`).join("\n") || "- (no deterministic failures; see model notes)"}

    WHAT TO CHANGE IN THE PLAN:
    ${whatToChange.map((line) => `- ${line}`).join("\n")}
  `);
  return hint.length > SUGGESTED_FIX_MAX_CHARS
    ? `${hint.slice(0, SUGGESTED_FIX_MAX_CHARS - 1)}…`
    : hint;
}
