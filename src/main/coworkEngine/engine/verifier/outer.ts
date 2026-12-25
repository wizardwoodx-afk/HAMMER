/**
 * Outer verifier — horizon 2 of the Verifier Loop (Spec §5.4, table row 2).
 *
 * The evaluator-optimizer pattern applied to whole runs:
 *
 * 1. `collectEvidence` — read-only inspection of the finished run: files the
 *    plan's fs-steps targeted are read back (bounded 32KB), shell steps are
 *    re-verified against their RECORDED observations (tools are never
 *    re-run at grading time — replay must stay free and side-effect-free,
 *    Spec §5.3), artifacts are referenced by pointer.
 * 2. `localPreChecks` — deterministic ground truth BEFORE any model call:
 *    every world-changing step earned a passing strict check, every file
 *    promised by a check exists, and the step tally sums to zero (done +
 *    failed + skipped == total).
 * 3. `grade` — one big-model grading call (task `grade`) over goal / plan
 *    table / evidence lines / answer, then {@link reconcile} merges model
 *    judgment with local truth: local failures force `passed: false` and cap
 *    the score below 0.5 — the model's optimism is graded DOWN, never up.
 * 4. One REPAIR attempt — when failed and a fix note exists, the outcome
 *    carries `repairAttempted: true` plus the self-critique hint the
 *    runtime turns into a single replan. The verifier itself never loops
 *    (Spec §5.4: one fix-forward).
 */

import { z } from "zod";
import { assertNever } from "../shared/errors";
import { ValidationError } from "../shared/errors";
import { checkAbort } from "../shared/async";
import type { ModelCallFailure } from "../shared/gateway";
import { contentFingerprint } from "../shared/json";
import { clipLines } from "../shared/text";
import type { Plan, PlanStep } from "../shared/plan";
import type {
  CollectEvidenceInput,
  GradeInput,
  GradeOutcome,
  LocalFailure,
  LocalVerdict,
  ModelGrade,
  ObservationDigest,
  OuterEvidence,
  PromisedFileCheck,
  StepCheckFold,
  StepTally,
  VerifierDeps,
  WorldChangingStepCheck,
} from "./types";
import { emptyInnerSummary, foldStepChecks, strictCheckStatus, summarizeInner } from "./inner";
import {
  GRADER_MAX_TOKENS,
  GRADER_SYSTEM,
  OuterGradeModelSchema,
  buildGraderUser,
  buildPlanTable,
  buildRepairHint,
  clampModelGrade,
} from "./rubrics";
import type { OuterGradeModel } from "./rubrics";
// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Read cap per evidence file — 32KB per the outer-verifier contract. */
export const EVIDENCE_FILE_MAX_BYTES = 32 * 1024;
/** Max distinct files inspected per run (bounds grading cost). */
export const MAX_EVIDENCE_FILES = 64;
/**
 * Excerpt budget per file digest line, split HEAD+TAIL (design review fix:
# head-only excerpts made trailing requirements — footers, signature lines,
 * closing tags — permanently unverifiable, so graders failed correct work).
 */
export const EVIDENCE_EXCERPT_CHARS = 160;
/** Max artifact pointers retained in evidence. */
export const MAX_ARTIFACT_REFS = 32;
/** Max evidence lines passed to the grader before a log-roller cut. */
export const MAX_EVIDENCE_LINES = 120;

/**
 * Head+tail one-line digest: first half of the budget from the top, second
 * half from the bottom, with an explicit gap marker. A 30-line report with a
 * required closing line now grades on its actual ending, not its head.
 */
function headTailDigest(content: string, budget: number): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  if (collapsed.length <= budget) return collapsed;
  const half = Math.floor((budget - 5) / 2);
  const head = collapsed.slice(0, half);
  const tail = collapsed.slice(collapsed.length - half);
  return `${head} …[${collapsed.length - head.length - tail.length} chars]… ${tail}`;
}

// ---------------------------------------------------------------------------
// Parse boundary — local mirror of `step.observation`
// ---------------------------------------------------------------------------
// SAFETY: observation payloads arrive as `unknown` from a (possibly foreign)
// ledger; this zod shape mirrors the catalog schema. Malformed entries are
// skipped — grading then sees "no recorded observation", which is itself a
// signal, never a crash.

const StepObservationShape = z.object({
  stepId: z.string().min(1),
  tool: z.string().min(1),
  ok: z.boolean(),
  digest: z.string(),
  resultRef: z.string().nullable(),
  durationMs: z.number(),
  truncated: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Path confinement (CONVENTIONS §6 — reject traversal before any fs op)
// ---------------------------------------------------------------------------

/** Outcome of joining a workspace-relative path onto the workspace root. */
export type JoinedPath = { ok: true; path: string } | { ok: false; code: string; message: string };

/**
 * Normalize a workspace-relative path and join it onto the root, rejecting
 * anything that escapes the workspace (CONVENTIONS §6: paths are resolved
 * and confined before any fs operation). Pure string arithmetic — no Node
 * path module in the engine core.
 *
 * Rules:
 * - `rel` must be relative (leading "/" rejected — plan paths are
 *   workspace-relative by contract, the planner validator enforces it).
 * - `.` segments are dropped; `..` may never pop above the join point.
 * - Backslashes are NOT separators (posix-style workspace paths only).
 *
 * @param root - Absolute workspace root (trailing slashes tolerated).
 * @param rel - Workspace-relative path from plan args / check specs.
 * @returns The confined absolute path, or a typed failure.
 */
export function joinWorkspacePath(root: string, rel: string): JoinedPath {
  const cleanRoot = root.trim().replace(/\/+$/, "");
  if (!cleanRoot.startsWith("/")) {
    return { ok: false, code: "path.root_not_absolute", message: `workspace root must be absolute: "${root}"` };
  }
  const trimmed = rel.trim();
  if (!trimmed) return { ok: false, code: "path.empty", message: "empty workspace-relative path" };
  if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, code: "path.absolute", message: `plan paths must be workspace-relative, got "${trimmed}"` };
  }
  const segments: string[] = [];
  for (const part of trimmed.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) {
        return { ok: false, code: "path.escape", message: `"${rel}" escapes the workspace root` };
      }
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  if (segments.length === 0) {
    return { ok: false, code: "path.empty", message: `"${rel}" resolves to the workspace root itself` };
  }
  return { ok: true, path: `${cleanRoot}/${segments.join("/")}` };
}

// ---------------------------------------------------------------------------
// Tool classification (world-changing = mutating)
// ---------------------------------------------------------------------------

/** fs tools that only read — never treated as world-changing. */
const READONLY_FS_TOOLS = new Set(["fs.read", "fs.list", "fs.stat", "fs.exists", "fs.glob", "fs.grep", "fs.search"]);
/** git tools that only read. */
const READONLY_GIT_TOOLS = new Set(["git.status", "git.log", "git.diff", "git.show"]);
/** Read-only action prefixes (exploration, reasoning, retrieval). */
const READONLY_ACTION_PREFIXES = ["explore.", "llm.", "memory.search", "skill.match", "web.search", "web.fetch", "web.get"];

/**
 * Whether a plan action can change the world (workspace files, shell state,
 * external services). Deny-by-default: unknown tools count as world-changing
 * so the "world-changing steps need a passing strict check" pre-check can
 * never be bypassed by an unclassified tool name (CONVENTIONS §6 posture).
 *
 * @param action - Plan step action / tool name, e.g. `fs.patch`, `llm.reason`.
 * @returns True when the action is (potentially) mutating.
 */
export function isWorldChangingTool(action: string): boolean {
  if (READONLY_FS_TOOLS.has(action)) return false;
  if (READONLY_GIT_TOOLS.has(action)) return false;
  for (const prefix of READONLY_ACTION_PREFIXES) {
    if (action.startsWith(prefix)) return false;
  }
  return true; // fs.*, shell.*, git.*, mcp.*, and everything unknown
}

/** Argument keys that carry a workspace-relative target path. */
const PATH_ARG_KEYS = ["path", "file", "target", "dest", "destination", "outputPath", "output"] as const;

/**
 * Extract the workspace-relative target paths of a plan step from its args.
 * Handles the common single-path keys plus a `files` array. Pure and
 * defensive: non-string values are ignored.
 *
 * @param step - The plan step.
 * @returns Paths in deterministic (key-order) order, possibly empty.
 */
export function extractStepPaths(step: PlanStep): string[] {
  const out: string[] = [];
  for (const key of PATH_ARG_KEYS) {
    const value = step.args[key];
    if (typeof value === "string" && value.trim().length > 0) out.push(value.trim());
  }
  const files = step.args["files"];
  if (Array.isArray(files)) {
    for (const entry of files) {
      if (typeof entry === "string" && entry.trim().length > 0) out.push(entry.trim());
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Evidence collection
// ---------------------------------------------------------------------------

/**
 * Collect read-only evidence over a finished run (Spec §5.4 outer horizon:
 * "using read-only tools to inspect evidence").
 *
 * What is collected, in deterministic plan-step order:
 * - file digest lines for every fs-step target (+ `touchedPaths`), each read
 *   back through the host fs with a 32KB cap;
 * - recorded observations for tool steps (shell steps especially) — NO tool
 *   is ever re-run;
 * - artifact pointers (`resultRef`) from observations and plan steps;
 * - the inner-horizon fold (from `events`, or the caller-supplied summary);
 * - the structured pre-check inputs: step tally, promised files (existence
 *   re-verified NOW — catches later deletions), world-changing step checks.
 *
 * @param deps - Verifier deps (host fs + clock are used here).
 * @param input - Workspace root, executed plan, optional ledger events.
 * @returns The evidence bundle for {@link OuterVerifier.grade}.
 * @throws {AbortError} When `input.signal` fires between file reads.
 */
export async function collectEvidence(
  deps: VerifierDeps,
  input: CollectEvidenceInput,
): Promise<OuterEvidence> {
  if (!input.workspaceRoot.trim()) {
    throw new ValidationError("verifier.evidence_root", "workspaceRoot must be a non-empty absolute path");
  }
  if (!input.plan || !Array.isArray(input.plan.steps)) {
    throw new ValidationError("verifier.evidence_plan", "plan with steps array is required");
  }

  // -- inner fold ----------------------------------------------------------
  const inner = input.events ? summarizeInner(input.events) : (input.inner ?? emptyInnerSummary());
  const folds: ReadonlyMap<string, StepCheckFold> = input.events ? foldStepChecks(input.events) : new Map();

  // -- observations (recorded only — never re-run) --------------------------
  const observations = new Map<string, ObservationDigest>();
  for (const ev of input.events ?? []) {
    if (ev.type !== "step.observation") continue;
    const parsed = StepObservationShape.safeParse(ev.payload);
    if (!parsed.success) continue; // SAFETY: skip malformed foreign payload
    observations.set(parsed.data.stepId, {
      stepId: parsed.data.stepId,
      tool: parsed.data.tool,
      ok: parsed.data.ok,
      digest: parsed.data.digest,
      truncated: parsed.data.truncated ?? false,
      durationMs: parsed.data.durationMs,
      resultRef: parsed.data.resultRef,
    });
  }

  // -- step tally -----------------------------------------------------------
  const stepTally = tallySteps(input.plan);

  // -- world-changing step checks -------------------------------------------
  const worldChanging: WorldChangingStepCheck[] = [];
  for (const step of input.plan.steps) {
    if (!isWorldChangingTool(step.action)) continue;
    worldChanging.push({
      stepId: step.id,
      tool: step.action,
      status: step.status,
      hasPassedStrictCheck: strictCheckStatus(folds.get(step.id)),
    });
  }

  // -- promised files (done steps only) --------------------------------------
  const promisedFiles: PromisedFileCheck[] = [];
  const promisedPaths = new Set<string>();
  for (const step of input.plan.steps) {
    if (step.status !== "done") continue;
    for (const check of step.checks) {
      if (check.kind !== "file_exists" && check.kind !== "file_contains") continue;
      const path = typeof check.spec.path === "string" ? check.spec.path.trim() : "";
      if (!path) continue;
      const key = `${step.id}/${check.id}/${path}`;
      if (promisedPaths.has(key)) continue;
      promisedPaths.add(key);
      const exists = await pathExists(deps, input.workspaceRoot, path);
      promisedFiles.push({ stepId: step.id, checkId: check.id, kind: check.kind, path, exists });
    }
  }

  // -- file digest lines ------------------------------------------------------
  const digestLines: string[] = [];
  const seenPaths = new Set<string>();
  const readTargets: Array<{ stepId: string; rel: string }> = [];
  for (const step of input.plan.steps) {
    if (!step.action.startsWith("fs.")) continue;
    for (const rel of extractStepPaths(step)) {
      if (seenPaths.has(rel)) continue;
      seenPaths.add(rel);
      readTargets.push({ stepId: step.id, rel });
    }
  }
  for (const rel of input.touchedPaths ?? []) {
    const trimmed = rel.trim();
    if (!trimmed || seenPaths.has(trimmed)) continue;
    seenPaths.add(trimmed);
    readTargets.push({ stepId: "touched", rel: trimmed });
  }

  let filesRead = 0;
  for (const target of readTargets) {
    if (filesRead >= MAX_EVIDENCE_FILES) {
      digestLines.push(`[… ${readTargets.length - filesRead} more file targets not read (cap ${MAX_EVIDENCE_FILES})]`);
      break;
    }
    checkAbort(input.signal, "collectEvidence.fileRead");
    const joined = joinWorkspacePath(input.workspaceRoot, target.rel);
    if (!joined.ok) {
      digestLines.push(`s:${target.stepId} ${target.rel} → UNREADABLE (${joined.code})`);
      filesRead += 1;
      continue;
    }
    const read = await deps.fs.readFile(joined.path, { maxBytes: EVIDENCE_FILE_MAX_BYTES });
    filesRead += 1;
    if (!read.ok) {
      digestLines.push(`s:${target.stepId} ${target.rel} → MISSING (${read.code})`);
      continue;
    }
    const digest = contentFingerprint(read.content);
    const excerpt = headTailDigest(read.content, EVIDENCE_EXCERPT_CHARS);
    digestLines.push(`s:${target.stepId} ${target.rel} → ${digest} + ${excerpt}`);
  }

  // -- observation lines -------------------------------------------------------
  const artifactRefs: string[] = [];
  const pushRef = (ref: string | null | undefined): void => {
    if (!ref || artifactRefs.includes(ref) || artifactRefs.length >= MAX_ARTIFACT_REFS) return;
    artifactRefs.push(ref);
  };
  for (const step of input.plan.steps) {
    const obs = observations.get(step.id);
    if (step.action.startsWith("shell.") || obs) {
      if (obs) {
        digestLines.push(
          `s:${step.id} obs ${obs.tool} ok=${obs.ok} digest=${obs.digest}` +
            `${obs.truncated ? " truncated" : ""}${obs.resultRef ? ` ref=${obs.resultRef}` : ""}`,
        );
        pushRef(obs.resultRef);
      } else if (step.status === "done") {
        digestLines.push(`s:${step.id} obs MISSING for ${step.action} step (no recorded observation)`);
      }
    }
    pushRef(step.resultRef);
  }
  for (const ref of artifactRefs.slice()) {
    digestLines.push(`artifact ${ref}`);
  }

  return {
    workspaceRoot: input.workspaceRoot,
    collectedAt: deps.clock.nowIso(),
    digestLines,
    inner,
    stepTally,
    promisedFiles,
    worldChanging,
    observations: [...observations.values()],
    artifactRefs,
  };
}

/** Terminal-status tally over plan steps. */
function tallySteps(plan: Plan): StepTally {
  const tally: StepTally = { total: plan.steps.length, done: 0, failed: 0, skipped: 0, open: 0 };
  for (const step of plan.steps) {
    switch (step.status) {
      case "done":
        tally.done += 1;
        break;
      case "failed":
        tally.failed += 1;
        break;
      case "skipped":
        tally.skipped += 1;
        break;
      default:
        tally.open += 1;
        break;
    }
  }
  return tally;
}

/** Confined existence probe (never trusts a raw path). */
async function pathExists(deps: VerifierDeps, root: string, rel: string): Promise<boolean> {
  const joined = joinWorkspacePath(root, rel);
  if (!joined.ok) return false;
  return deps.fs.exists(joined.path);
}

// ---------------------------------------------------------------------------
// Local deterministic pre-checks
// ---------------------------------------------------------------------------

/**
 * The deterministic pre-checks — ground truth applied BEFORE the grading
 * model and enforced AFTER it via {@link reconcile}:
 *
 * 1. **World-changing verification** — every `done` step that can mutate the
 *    world must have ≥1 passing strict check (deny-by-default: missing
 *    ledger data for such a step is a failure, not a pass).
 * 2. **Promised files** — every `file_exists`/`file_contains` check on a
 *    `done` step must still hold at verification time (catches files deleted
 *    by later steps).
 * 3. **Zero-sum sanity** — done + failed + skipped == total; any `open`
 *    step means the run was graded before reaching a quiescent state.
 *
 * @param evidence - The collected evidence bundle.
 * @returns The verdict plus machine-readable failures.
 */
export function localPreChecks(evidence: OuterEvidence): LocalVerdict {
  const failures: LocalFailure[] = [];
  const warnings: string[] = [];

  for (const step of evidence.worldChanging) {
    if (step.status !== "done") {
      if (step.status !== "failed" && step.status !== "skipped") {
        warnings.push(`world-changing step ${step.stepId} (${step.tool}) is ${step.status}, not graded here`);
      }
      continue;
    }
    if (step.hasPassedStrictCheck === true) continue;
    if (step.hasPassedStrictCheck === null) {
      failures.push({
        kind: "world_changing_unverified",
        stepId: step.stepId,
        detail: `no inner-check data for world-changing step ${step.stepId} (${step.tool}) — ledger events missing`,
      });
    } else {
      failures.push({
        kind: "world_changing_unverified",
        stepId: step.stepId,
        detail: `world-changing step ${step.stepId} (${step.tool}) has no passing strict check`,
      });
    }
  }

  for (const promised of evidence.promisedFiles) {
    if (promised.exists) continue;
    failures.push({
      kind: "promised_file_missing",
      stepId: promised.stepId,
      path: promised.path,
      detail: `file ${promised.path} promised by check ${promised.checkId} (${promised.kind}) of step ${promised.stepId} does not exist at verification time`,
    });
  }

  const tally = evidence.stepTally;
  if (tally.done + tally.failed + tally.skipped !== tally.total) {
    failures.push({
      kind: "zero_sum_violation",
      detail: `step tally does not sum to zero: ${tally.done} done + ${tally.failed} failed + ${tally.skipped} skipped ≠ ${tally.total} total (${tally.open} still open)`,
    });
  }

  return { passed: failures.length === 0, failures, warnings };
}

/**
 * Render local failures as `[local]` evidence lines (they enter both the
 * grader prompt and the outcome evidence — the model sees ground truth).
 *
 * @param failures - Local pre-check failures.
 * @returns One line per failure, in input order.
 */
export function localFailureLines(failures: readonly LocalFailure[]): string[] {
  return failures.map((failure) => {
    switch (failure.kind) {
      case "world_changing_unverified":
        return `[local] world-changing step ${failure.stepId ?? "?"} unverified: ${failure.detail}`;
      case "promised_file_missing":
        return `[local] promised file missing: ${failure.path ?? "?"} (${failure.detail})`;
      case "zero_sum_violation":
        return `[local] ${failure.detail}`;
      default:
        return assertNever(failure.kind, `Unhandled local failure kind ${String(failure.kind)}`);
    }
  });
}

// ---------------------------------------------------------------------------
// Reconcile — local truth meets model judgment
// ---------------------------------------------------------------------------

/** Score penalty per local hard failure (documented grading-down policy). */
const LOCAL_FAILURE_PENALTY = 0.35;
/** Absolute cap on the score of a locally-failing run — below passing. */
const LOCAL_FAIL_SCORE_CAP = 0.49;

/**
 * Combine the deterministic local verdict with the grading model's judgment.
 *
 * Policy (WHY: the evaluator-optimizer loop collapses when the evaluator is
 * optimistic — Spec §5.4 "grade honestly"; the local checks are the only
 * part of grading that cannot be charmed):
 *
 * 1. `passed = modelGrade.passed && local.passed` — a local failure forces
 *    failure REGARDLESS of the model.
 * 2. Score is `min(modelScore, localCap)` where `localCap` is 1.0 when local
 *    checks pass and `min(0.49, 1 − 0.35·failures)` otherwise — the model's
 *    optimism is graded DOWN, never up; a failing run can never score ≥ 0.5.
 * 3. Notes lead with the local failure count so a human sees ground truth
 *    first; model notes follow within the 500-char budget.
 * 4. Evidence = local failure lines first, then the model's gaps.
 * 5. Model absent (gateway failure): the honest verdict is `passed: false`
 *    with score 0.5 when local checks pass (goal judgment impossible) and 0
 *    when they fail — grading never crashes the run (Spec §5.3 offline rule).
 *
 * @param local - Deterministic pre-check verdict.
 * @param modelGrade - Clamped model grade, or `null` when unavailable.
 * @param modelWarning - Why the model was unavailable (notes only).
 * @returns The merged outcome (repair fields are filled by the caller).
 */
export function reconcile(
  local: LocalVerdict,
  modelGrade: ModelGrade | null,
  modelWarning?: string | null,
): GradeOutcome {
  const localLines = localFailureLines(local.failures);
  const failureCount = local.failures.length;

  if (modelGrade === null) {
    const base = local.passed
      ? "grading model unavailable — local pre-checks passed, but goal-level judgment was not possible"
      : `grading model unavailable — local pre-checks failed (${failureCount})`;
    const notes = [modelWarning ? `${base} (${modelWarning})` : base].join(" ");
    return {
      passed: false,
      score: local.passed ? 0.5 : 0,
      notes: clampNotes(notes),
      evidence: [...localLines, "grading model unavailable — no goal-level judgment"].slice(0, 10),
      repairAttempted: false,
    };
  }

  const localCap = local.passed ? 1 : Math.max(0, Math.min(LOCAL_FAIL_SCORE_CAP, 1 - LOCAL_FAILURE_PENALTY * failureCount));
  const score = Math.round(Math.min(modelGrade.score, localCap) * 10_000) / 10_000;
  const passed = modelGrade.passed && local.passed;

  const notesParts: string[] = [];
  if (!local.passed) {
    notesParts.push(`Local pre-checks FAILED (${failureCount}): ${localLines[0] ?? "unknown local failure"}`);
  }
  if (modelGrade.notes) notesParts.push(modelGrade.notes);
  if (modelWarning) notesParts.push(`(grading warning: ${modelWarning})`);

  const evidence = [...localLines.slice(0, 5), ...modelGrade.evidenceGaps].slice(0, 10);

  return {
    passed,
    score,
    notes: clampNotes(notesParts.join(" · ")),
    evidence,
    repairAttempted: false,
  };
}

/** Deterministic 500-char clamp with an explicit cut marker. */
function clampNotes(notes: string): string {
  const trimmed = notes.trim();
  if (trimmed.length <= 500) return trimmed;
  return `${trimmed.slice(0, 499)}…`;
}

/** Human-readable reason for a failed gateway call (exhaustive). */
export function describeGradeFailure(failure: ModelCallFailure): string {
  switch (failure.kind) {
    case "budget_exceeded":
      return `grading call blocked by budget: ${failure.message}`;
    case "no_provider":
      return `no provider for ${failure.modelClass}/${failure.task}: ${failure.message}`;
    case "provider_error":
      return `grading provider failed after ${failure.attempts} attempts: ${failure.lastError}`;
    case "aborted":
      return `grading call aborted: ${failure.message}`;
    case "invalid_output":
      return "grading model returned unparseable structured output";
    default:
      return assertNever(failure, `Unhandled model call failure ${String(failure)}`);
  }
}

// ---------------------------------------------------------------------------
// OuterVerifier
// ---------------------------------------------------------------------------

/**
 * The per-run grading horizon. One instance per composition root; holds no
 * per-run state (all state flows through {@link GradeInput}), so it is safe
 * to reuse across runs.
 */
export class OuterVerifier {
  private readonly deps: VerifierDeps;

  /** @param deps - Injected capabilities (see {@link VerifierDeps}). */
  constructor(deps: VerifierDeps) {
    this.deps = deps;
  }

  /** Evidence-collection delegate (see {@link collectEvidence}). */
  collectEvidence(input: CollectEvidenceInput): Promise<OuterEvidence> {
    return collectEvidence(this.deps, input);
  }

  /**
   * Grade a finished run against its goal — the full evaluator pass.
   *
   * Sequence: local pre-checks → grader prompt (goal, plan table, evidence
   * lines including `[local]` ground truth, answer) → one big-model `grade`
   * call (temperature 0, structured output) → {@link reconcile} → one repair
   * attempt when failed (fix note attached, `repairAttempted: true`) → emit
   * the exact `verifier.outer.grade` payload.
   *
   * The verifier NEVER loops on a failed grade and NEVER re-runs tools; the
   * single repair attempt is handed to the runtime as a replan trigger
   * (Spec §5.4: "either fix forward (one repair attempt ...) or replan").
   *
   * @param input - Goal, plan, evidence, answer, run id.
   * @returns The final {@link GradeOutcome}.
   * @throws {ValidationError} On malformed input (programmer error).
   * @throws {AbortError} When `input.signal` fires before the model call.
   */
  async grade(input: GradeInput): Promise<GradeOutcome> {
    if (!input.goal.trim()) {
      throw new ValidationError("verifier.grade_goal", "goal must be a non-empty string");
    }
    if (!input.runId.trim()) {
      throw new ValidationError("verifier.grade_run", "runId must be a non-empty string");
    }
    if (!input.evidence) {
      throw new ValidationError("verifier.grade_evidence", "evidence bundle is required (run collectEvidence first)");
    }
    checkAbort(input.signal, "OuterVerifier.grade");

    // 1. Deterministic ground truth.
    const local = localPreChecks(input.evidence);
    const localLines = localFailureLines(local.failures);
    for (const warning of local.warnings) localLines.push(`[local] note: ${warning}`);
    // Claim-citation audit: unbacked answer claims are shown to the grader as
    // ground truth ("no benefit of the doubt", made mechanical).
    for (const claim of uncitedClaims(input.answer)) {
      localLines.push(`[local] claim without citation: ${claim}`);
    }

    // 2. Build the prompt (stable section order — Spec §5.5 cache discipline).
    const evidenceBlock = clipLines(
      [...input.evidence.digestLines, ...localLines].join("\n"),
      MAX_EVIDENCE_LINES,
      "run ledger",
    );
    const userPrompt = buildGraderUser({
      goal: input.goal,
      planTable: buildPlanTable(input.plan),
      evidenceLines: evidenceBlock.text.split("\n"),
      answer: input.answer,
    });

    // 3. One grading call through the shared gateway port.
    const response = await this.deps.gateway.call<OuterGradeModel>({
      modelClass: "big",
      task: "grade",
      messages: [
        { role: "system", content: GRADER_SYSTEM },
        { role: "user", content: userPrompt },
      ],
      schema: OuterGradeModelSchema,
      temperature: 0,
      maxTokens: GRADER_MAX_TOKENS,
      cacheGroup: "verifier.outer",
      idempotencyKey: `verifier.outer.grade:${input.runId}`,
      note: `outer-grade:${input.runId}`,
      signal: input.signal,
    });

    let modelGrade: ModelGrade | null = null;
    let modelWarning: string | null = null;
    if (response.ok) {
      modelGrade = clampModelGrade(response.response.output);
      for (const warning of response.response.warnings) {
        modelWarning = modelWarning ? `${modelWarning}; ${warning}` : warning;
      }
    } else {
      modelWarning = describeGradeFailure(response.failure);
    }

    // 4. Merge: local truth caps the model's optimism.
    let outcome = reconcile(local, modelGrade, modelWarning);

    // 5. One repair attempt (fix-forward with the self-critique note; no loop).
    if (!outcome.passed) {
      const fix =
        modelGrade && modelGrade.suggestedFix
          ? modelGrade.suggestedFix
          : local.failures.length > 0
            ? buildRepairHint({
                goal: input.goal,
                failures: local.failures,
                gaps: modelGrade?.evidenceGaps ?? [],
                suggestedFix: "",
              })
            : "";
      if (fix) {
        outcome = {
          ...outcome,
          repairAttempted: true,
          suggestedFix: fix,
          notes: clampNotes(`${outcome.notes} [repair attempt #1 prepared: see suggestedFix]`),
        };
      }
    }

    // 6. Emit the exact catalog payload.
    this.deps.events?.onOuterGrade?.({
      passed: outcome.passed,
      score: outcome.score,
      notes: outcome.notes,
      evidence: outcome.evidence,
      repairAttempted: outcome.repairAttempted,
    });
    return outcome;
  }
}

// ---------------------------------------------------------------------------
// Human-readable evidence report (trace console / dashboards)
// ---------------------------------------------------------------------------

/**
 * Render the evidence bundle as a human-readable multi-line report for the
 * Trace Console's verifier tab — the "what did the outer verifier actually
 * look at" view (Spec §4.3 inspectability: diagnostics, not a transcript
 * you squint at). Deterministic; safe to append to notes/events.
 *
 * @param evidence - The collected evidence bundle.
 * @returns The report (header + counts + digest lines).
 */
export function explainEvidence(evidence: OuterEvidence): string {
  const lines: string[] = [];
  const tally = evidence.stepTally;
  lines.push(
    `outer-verifier evidence @ ${evidence.collectedAt} (workspace ${evidence.workspaceRoot})`,
    `steps: ${tally.done} done / ${tally.failed} failed / ${tally.skipped} skipped / ${tally.open} open of ${tally.total}`,
    `inner horizon: ${evidence.inner.stepsPassed}/${evidence.inner.stepsChecked} steps passed, ${evidence.inner.strictFailures.length} strict failure(s)`,
    `world-changing steps tracked: ${evidence.worldChanging.length}; promised files: ${evidence.promisedFiles.length}; observations: ${evidence.observations.length}; artifacts: ${evidence.artifactRefs.length}`,
  );
  const missing = evidence.promisedFiles.filter((file) => !file.exists);
  if (missing.length > 0) {
    lines.push(`MISSING promised files: ${missing.map((file) => `${file.path} (s:${file.stepId}/${file.checkId})`).join(", ")}`);
  }
  const unverified = evidence.worldChanging.filter(
    (step) => step.status === "done" && step.hasPassedStrictCheck !== true,
  );
  if (unverified.length > 0) {
    lines.push(`UNVERIFIED world-changing steps: ${unverified.map((step) => `${step.stepId} (${step.tool})`).join(", ")}`);
  }
  lines.push("digest lines:");
  lines.push(...(evidence.digestLines.length > 0 ? evidence.digestLines : ["(none)"]));
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Claim-citation checking (Spec §7.5 step 6: "synthesis writes the final
// answer with evidence citations") — deterministic support for the grader
// ---------------------------------------------------------------------------

/** Matches step-id citations of the shapes `s1`, `s12`, `step s3`, `[s2]`. */
const STEP_CITATION_PATTERN = /\b(?:step\s+)?\[?(s\d+)\]?\b/gi;
/** Matches artifact-ref citations of the shape `artifact <ref>` or `ref=<ref>`. */
const ARTIFACT_CITATION_PATTERN = /\b(?:artifact|ref)[:=]\s*([^\s)]+)/gi;
/** Sentence splitter for claim extraction (crude but deterministic). */
const SENTENCE_PATTERN = /[^.!?\n]+[.!?]?/g;

/**
 * Extract every step id cited in a text (e.g. an answer). Deterministic,
 * order-preserving with duplicates removed — the "which steps does the
 * answer claim to rest on" set.
 *
 * @param text - The answer (or notes) to scan.
 * @returns Cited step ids, first-seen order (e.g. `["s1", "s3"]`).
 */
export function extractCitedStepIds(text: string): string[] {
  const cited: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(STEP_CITATION_PATTERN)) {
    const id = (match[1] ?? "").toLowerCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cited.push(id);
  }
  return cited;
}

/**
 * Extract artifact references cited in a text (`artifact <ref>` / `ref=<ref>`).
 *
 * @param text - The text to scan.
 * @returns Cited refs, first-seen order.
 */
export function extractCitedArtifactRefs(text: string): string[] {
  const refs: string[] = [];
  for (const match of text.matchAll(ARTIFACT_CITATION_PATTERN)) {
    const ref = (match[1] ?? "").trim().replace(/[.,;]$/, "");
    if (ref && !refs.includes(ref)) refs.push(ref);
  }
  return refs;
}

/**
 * Find UNCITED claims: sentences in the answer that assert something (skip
 * pure headers, list markers and questions) but cite neither a step id nor
 * an artifact ref. These become `[local] claim without citation` lines in
 * the grader prompt — the model sees exactly which claims are unbacked, and
 * "no benefit of the doubt" becomes mechanical instead of aspirational.
 *
 * @param answer - The synthesized answer under review.
 * @param maxClaims - Max returned claim lines (default 5, matches the gap cap).
 * @returns Short claim excerpts (≤120 chars each), document order.
 */
export function uncitedClaims(answer: string, maxClaims = 5): string[] {
  const citedSteps = new Set(extractCitedStepIds(answer));
  const citedRefs = new Set(extractCitedArtifactRefs(answer));
  const anyCitation = citedSteps.size > 0 || citedRefs.size > 0;
  const claims: string[] = [];
  for (const raw of answer.match(SENTENCE_PATTERN) ?? []) {
    const sentence = raw.trim();
    if (sentence.length < 24) continue; // headers, fragments, greetings
    if (sentence.endsWith("?")) continue; // questions claim nothing
    if (/^[-*#>|]/.test(sentence)) continue; // markdown structure, not prose
    if (anyCitation && citesSomething(sentence)) continue;
    if (claims.length >= maxClaims) break;
    claims.push(sentence.length > 120 ? `${sentence.slice(0, 119)}…` : sentence);
  }
  return claims;
}

/** Whether one sentence carries a step or artifact citation. */
function citesSomething(sentence: string): boolean {
  return extractCitedStepIds(sentence).length > 0 || extractCitedArtifactRefs(sentence).length > 0;
}

// ---------------------------------------------------------------------------
// Evidence diffing (before/after the repair attempt)
// ---------------------------------------------------------------------------

/**
 * Diff two evidence bundles of the SAME run — what the trace console shows
 * next to a repair attempt ("what changed between grade #1 and grade #2").
 * Compares file digest lines pairwise by their `s:<stepId> <path>` prefix
 * and reports added, removed and changed lines; deterministic order.
 *
 * @param before - The evidence bundle from the previous grade.
 * @param after - The evidence bundle from the current grade.
 * @returns The rendered diff lines (empty when identical).
 */
export function compareEvidence(before: OuterEvidence, after: OuterEvidence): string[] {
  const keyOf = (line: string): string => {
    const match = /^s:(\S+) (\S+) →/.exec(line);
    return match ? `${match[1]} ${match[2]}` : line;
  };
  const beforeByKey = new Map<string, string>();
  for (const line of before.digestLines) beforeByKey.set(keyOf(line), line);
  const afterByKey = new Map<string, string>();
  for (const line of after.digestLines) afterByKey.set(keyOf(line), line);

  const out: string[] = [];
  for (const [key, line] of beforeByKey) {
    const next = afterByKey.get(key);
    if (next === undefined) {
      out.push(`- ${line}`);
    } else if (next !== line) {
      out.push(`~ ${line}`);
      out.push(`+ ${next}`);
    }
  }
  for (const [key, line] of afterByKey) {
    if (!beforeByKey.has(key)) out.push(`+ ${line}`);
  }
  if (out.length === 0 && before.digestLines.length === after.digestLines.length) return [];
  return out;
}

// ---------------------------------------------------------------------------
// Score bands (dashboards + notes)
// ---------------------------------------------------------------------------

/** Label for a grade score — the shared vocabulary of the verifier UI. */
export type ScoreBand = "fail" | "marginal" | "pass" | "exemplary";

/**
 * Map a 0..1 grade score to its band: `< 0.5` fail, `< 0.75` marginal,
 * `< 0.9` pass, `>= 0.9` exemplary. Deterministic; used in notes and the
 * Trace Console so humans and code share one vocabulary.
 *
 * @param score - The grade score (clamped to [0,1] first).
 */
export function scoreBand(score: number): ScoreBand {
  const clamped = Math.min(1, Math.max(0, score));
  if (clamped < 0.5) return "fail";
  if (clamped < 0.75) return "marginal";
  if (clamped < 0.9) return "pass";
  return "exemplary";
}
