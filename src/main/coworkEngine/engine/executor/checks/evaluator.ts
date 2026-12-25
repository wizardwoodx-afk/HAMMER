// Check evaluation — the inner verifier horizon (Spec §3.1 checks, U4).
/**
 * Every step carries mechanically verifiable acceptance checks; a step
 * without a passing check is a step the agent cannot prove it completed.
 * This module evaluates all nine check kinds against a step's observation:
 *
 * - `command_exit_zero` / `test_pass` — run a command through the injected
 *   {@link CheckCommandRunner} (POLICY-CHECKED by the runtime; the executor's
 *   default runner fails closed) and require exit code 0.
 * - `file_exists` / `file_absent` / `file_contains` — HostFs probes against
 *   workspace-confined paths (deny-by-default: escaping paths fail the check
 *   with a detail, they never reach the fs).
 * - `schema_valid` — recursive structural match of the result against a
 *   JSON-Schema-lite `jsonShape` (see `./matchesShape`).
 * - `output_nonempty` — a result field (or the whole result) must be present
 *   and non-empty.
 * - `diff_reviewed` — the observation's content digest must equal the
 *   expected diff hash (review-by-hash, Spec §3.1).
 * - `custom` — delegated to the injected {@link CustomCheckGrader}
 *   (LLM-as-grader seam; default fails closed).
 *
 * Verdict semantics (Spec §3.1 `strict`): **strict failures fail the step**;
 * advisory failures are recorded in the rows (and in `verifier.inner`) but
 * do not flip `allPassed`. `allPassed` therefore means "the step is
 * acceptable", not "every row is green" — the per-row `passed` + `strict`
 * fields carry the full picture for the UI.
 *
 * Every check evaluation is fail-closed: an internal error becomes
 * `passed: false` with a diagnostic detail, never a thrown error.
 */

import { getPath } from "../../shared/json";
import { assertNever } from "../../shared/errors";
import { oneLineDigest } from "../../shared/text";
import type { PlanStep, StepCheck, StepCheckKind } from "../../shared/plan";
import { confinePath } from "../checkpoints";
import type { Observation } from "../observation";
import { observationDigest } from "../observation";
import type { ExecutorDeps } from "../types";
import { matchesShape, describeShape, flattenShapePaths } from "./matchesShape";

// ---------------------------------------------------------------------------
// Result shapes
// ---------------------------------------------------------------------------

/** One evaluated check row — matches the `step.checks_evaluated` payload rows. */
export interface CheckEvaluation {
  checkId: string;
  kind: string;
  passed: boolean;
  strict: boolean;
  detail?: string;
}

/** Verdict for a step's whole check set. */
export interface ChecksVerdict {
  results: CheckEvaluation[];
  /** True iff every STRICT check passed (advisory failures don't flip it). */
  allPassed: boolean;
  /** Strict-failure descriptions for `verifier.inner` + replan reflection. */
  failures: string[];
}

/** Internal per-check evaluation outcome (detail always present on failure). */
interface CheckPass {
  passed: boolean;
  detail?: string;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Evaluate every check attached to a step against its observation.
 *
 * Checks run in plan order, sequentially (they are typically cheap probes;
 * command checks share the policy-checked runner and must not stampede it).
 * Each check is wrapped fail-closed: validation problems in the spec itself
 * (missing path/command/shape) evaluate to `passed: false` with a precise
 * detail — the planner gets fixable feedback instead of a crashed step.
 *
 * After evaluation the inner-verifier event is emitted through the events
 * port: `verifier.inner { stepId, passed, failures }` where `passed` mirrors
 * {@link ChecksVerdict.allPassed} and `failures` lists strict failures.
 *
 * @param step - the step whose checks are evaluated (ids/kinds/specs).
 * @param observation - the step's observation (result value + digest + ref).
 * @param deps - resolved executor deps (fs, commands, grader, events, config).
 * @returns the verdict rows plus the step-acceptance flag.
 */
export async function evaluateChecks(
  step: PlanStep,
  observation: Observation,
  deps: ExecutorDeps,
): Promise<ChecksVerdict> {
  const results: CheckEvaluation[] = [];
  const failures: string[] = [];

  for (const check of step.checks) {
    const row = await evaluateOne(check, step.id, observation, deps);
    results.push(row);
    if (!row.passed && check.strict) {
      failures.push(`${row.checkId} [${row.kind}]: ${row.detail ?? "failed"}`);
    }
  }

  const allPassed = failures.length === 0;

  await deps.events["verifier.inner"]({
    stepId: step.id,
    passed: allPassed,
    failures,
  });

  return { results, allPassed, failures };
}

// ---------------------------------------------------------------------------
// Rendering & pre-flight helpers
// ---------------------------------------------------------------------------

/**
 * Human one-line label for a check — the trace console and todo.md
 * annotations use it: `c2 [file_contains] "rateLimit" in src/routes.ts`.
 *
 * @param check - the check to describe.
 * @returns compact label (kind + the spec's distinguishing field).
 */
export function describeCheck(check: StepCheck): string {
  const spec = check.spec;
  const target =
    spec.command !== undefined ? (Array.isArray(spec.command) ? spec.command.join(" ") : String(spec.command))
    : spec.path !== undefined ? spec.path
    : spec.field !== undefined ? `result.${spec.field}`
    : spec.pattern !== undefined ? `"${spec.pattern}"${spec.isRegex ? " (regex)" : ""}`
    : spec.expectedDiffHash !== undefined ? `hash ${spec.expectedDiffHash.slice(0, 8)}…`
    : spec.rubric !== undefined ? "rubric"
    : "whole result";
  const advisory = check.strict ? "" : " (advisory)";
  return `${check.id} [${check.kind}] ${target}${advisory}`;
}

/**
 * Compact pass/fail summary of a verdict — one line per step for outcome
 * errors and replan reflections when the full rows are too verbose.
 *
 * @param verdict - a verdict from {@link evaluateChecks}.
 * @returns e.g. `3/4 passed (c2 failed: exit 1)`.
 */
export function summarizeVerdict(verdict: ChecksVerdict): string {
  const total = verdict.results.length;
  const passed = verdict.results.filter((r) => r.passed).length;
  if (total === 0) return "no checks";
  if (passed === total) return `${total}/${total} passed`;
  const firstFailure = verdict.results.find((r) => !r.passed);
  const head = firstFailure ? ` (${firstFailure.checkId} failed: ${firstFailure.detail ?? "?"})` : "";
  return `${passed}/${total} passed${head}`;
}

/** Capability a check kind needs to be able to run at all. */
export type CheckCapability = "commands" | "fs" | "grader" | "result";

/** Which external capability each check kind requires (exhaustive). */
const KIND_CAPABILITY: Readonly<Record<StepCheckKind, CheckCapability>> = {
  command_exit_zero: "commands",
  test_pass: "commands",
  file_exists: "fs",
  file_absent: "fs",
  file_contains: "fs",
  schema_valid: "result",
  output_nonempty: "result",
  diff_reviewed: "result",
  custom: "grader",
};

/** A check that cannot run because its capability is not wired. */
export interface UnavailableCheck {
  checkId: string;
  kind: StepCheckKind;
  capability: CheckCapability;
}

/**
 * Pre-flight a step's checks against the wired capabilities — the runtime
 * calls this (or `describeDefaults`) BEFORE dispatch to warn that command or
 * custom checks will fail closed without their seams:
 *
 * - `commands`: requires `deps.commands` ≠ the unwired default;
 * - `grader`: requires `deps.grader` ≠ the fail-closed default;
 * - `fs` / `result`: always available (HostFs is mandatory wiring and
 *   result checks are pure).
 *
 * @param step - the step whose checks are pre-flighted.
 * @param wired - which capabilities are actually wired (the runtime derives
 *   this from its own injection decisions; a conservative default assumes
 *   only fs/result).
 * @returns the checks that cannot run, empty when all can.
 */
export function unavailableChecks(
  step: Pick<PlanStep, "checks">,
  wired: Readonly<Record<CheckCapability, boolean>> = {
    commands: false,
    fs: true,
    grader: false,
    result: true,
  },
): UnavailableCheck[] {
  const out: UnavailableCheck[] = [];
  for (const check of step.checks) {
    const capability = KIND_CAPABILITY[check.kind];
    if (!wired[capability]) {
      out.push({ checkId: check.id, kind: check.kind, capability });
    }
  }
  return out;
}

/** Evaluate a single check with fail-closed wrapping. */
async function evaluateOne(
  check: StepCheck,
  stepId: string,
  observation: Observation,
  deps: ExecutorDeps,
): Promise<CheckEvaluation> {
  let verdict: CheckPass;
  try {
    verdict = await evaluateByKind(check.kind, check, stepId, observation, deps);
  } catch (error) {
    // Fail closed with a diagnosable detail (CONVENTIONS §4: never swallow).
    verdict = {
      passed: false,
      detail: `internal error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return {
    checkId: check.id,
    kind: check.kind,
    passed: verdict.passed,
    strict: check.strict,
    detail: verdict.detail,
  };
}

// ---------------------------------------------------------------------------
// Kind dispatch
// ---------------------------------------------------------------------------

/** Dispatch one check to its evaluator; exhaustiveness is compile-checked. */
async function evaluateByKind(
  kind: StepCheckKind,
  check: StepCheck,
  stepId: string,
  observation: Observation,
  deps: ExecutorDeps,
): Promise<CheckPass> {
  switch (kind) {
    case "command_exit_zero":
      return evaluateCommandCheck(check, deps, /* requireTestOutput */ false);
    case "test_pass":
      return evaluateCommandCheck(check, deps, /* requireTestOutput */ true);
    case "file_exists":
      return evaluateFileExists(check, deps);
    case "file_absent":
      return evaluateFileAbsent(check, deps);
    case "file_contains":
      return evaluateFileContains(check, deps);
    case "schema_valid":
      return evaluateSchemaValid(check, observation);
    case "output_nonempty":
      return evaluateOutputNonempty(check, observation);
    case "diff_reviewed":
      return evaluateDiffReviewed(check, observation);
    case "custom":
      return evaluateCustom(check, stepId, observation, deps);
    default:
      return assertNever(kind, `Unhandled check kind: ${String(kind)}`);
  }
}

// ---------------------------------------------------------------------------
// command_exit_zero / test_pass
// ---------------------------------------------------------------------------

/**
 * Run a check command and require exit code 0.
 *
 * The command comes from a PLAN (model output) — untrusted by construction.
 * It runs only through the injected {@link CheckCommandRunner}, which the
 * runtime wires to a policy-checked spawn; the executor's default runner
 * fails closed (see `createExecutor.ts`). `cwd` defaults to the workspace
 * root and is confined to it — an escaping cwd fails the check, it never
 * reaches the runner.
 *
 * `test_pass` additionally surfaces the stdout tail in the detail (test
 * summaries live there) so the replanner sees WHICH test failed.
 */
async function evaluateCommandCheck(
  check: StepCheck,
  deps: ExecutorDeps,
  requireTestOutput: boolean,
): Promise<CheckPass> {
  const command = check.spec.command;
  if (!Array.isArray(command) || command.length === 0 || command.some((c) => typeof c !== "string")) {
    return { passed: false, detail: "spec.command missing or not a non-empty string[]" };
  }

  const cwdSpec = check.spec.cwd;
  const cwd = cwdSpec && cwdSpec.trim().length > 0 ? confinePath(deps.workspaceRoot, cwdSpec) : deps.workspaceRoot;
  if (cwd === null) {
    return { passed: false, detail: `cwd "${cwdSpec ?? ""}" escapes the workspace root` };
  }

  const timeoutMs = check.spec.timeoutMs ?? 30_000;
  let run: Awaited<ReturnType<ExecutorDeps["commands"]["run"]>>;
  try {
    run = await deps.commands.run(command, cwd, timeoutMs);
  } catch (error) {
    return {
      passed: false,
      detail: `runner error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (run.code === null) {
    const tail = oneLineDigest(run.stderr || run.stdout, 160);
    return {
      passed: false,
      detail: `command could not run (or timed out after ${timeoutMs}ms): ${tail}`,
    };
  }
  if (run.code !== 0) {
    const tail = oneLineDigest(run.stderr || run.stdout, 160);
    return { passed: false, detail: `exit ${run.code}: ${tail}` };
  }
  if (requireTestOutput) {
    // A passing test suite says something; capture its summary line as evidence.
    const summary = summarizeTestOutput(run.stdout);
    return { passed: true, detail: summary ?? undefined };
  }
  return { passed: true };
}

/** Extract the most test-summary-looking line from test runner output. */
function summarizeTestOutput(stdout: string): string | null {
  const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  // Common shapes: "3 passed, 0 failed", "Tests: 3 passed", "PASS src/x.test.ts".
  const summaryLine = lines.find((l) =>
    /\b(\d+\s+(passed|failed)|tests?\s*:|✓|✔|PASS\b)/i.test(l),
  );
  return summaryLine ? oneLineDigest(summaryLine, 120) : lines.length > 0
    ? oneLineDigest(lines[lines.length - 1] ?? "", 120)
    : null;
}

// ---------------------------------------------------------------------------
// file_exists / file_absent / file_contains
// ---------------------------------------------------------------------------

/** Resolve a check's path against the workspace root, fail-closed. */
function confineCheckPath(check: StepCheck, deps: ExecutorDeps): { path: string } | { error: string } {
  const specPath = check.spec.path;
  if (typeof specPath !== "string" || specPath.trim().length === 0) {
    return { error: "spec.path missing" };
  }
  const confined = confinePath(deps.workspaceRoot, specPath);
  if (confined === null) {
    return { error: `path "${specPath}" escapes the workspace root` };
  }
  return { path: confined };
}

/** `file_exists`: the confined path must exist as a regular file. */
async function evaluateFileExists(check: StepCheck, deps: ExecutorDeps): Promise<CheckPass> {
  const resolved = confineCheckPath(check, deps);
  if ("error" in resolved) return { passed: false, detail: resolved.error };
  const stat = await deps.fs.stat(resolved.path);
  if (stat === null) return { passed: false, detail: `not found: ${check.spec.path}` };
  if (stat.kind !== "file") return { passed: false, detail: `exists but is a ${stat.kind}` };
  return { passed: true, detail: `${stat.bytes} bytes` };
}

/** `file_absent`: the confined path must NOT exist as a regular file. */
async function evaluateFileAbsent(check: StepCheck, deps: ExecutorDeps): Promise<CheckPass> {
  const resolved = confineCheckPath(check, deps);
  if ("error" in resolved) return { passed: false, detail: resolved.error };
  const stat = await deps.fs.stat(resolved.path);
  if (stat === null) return { passed: true, detail: "absent" };
  if (stat.kind === "dir") return { passed: true, detail: "a directory exists at the path (no file)" };
  return { passed: false, detail: `file exists (${stat.bytes} bytes)` };
}

/**
 * `file_contains`: the file's content must include a substring, or match a
 * RegExp when `spec.isRegex`. Invalid regex patterns FAIL the check with the
 * compile error as detail (escape-safety: the pattern is compiled inside
 * try/catch — a hostile pattern must never crash the step loop).
 */
async function evaluateFileContains(check: StepCheck, deps: ExecutorDeps): Promise<CheckPass> {
  const resolved = confineCheckPath(check, deps);
  if ("error" in resolved) return { passed: false, detail: resolved.error };

  const pattern = check.spec.pattern;
  if (typeof pattern !== "string" || pattern.length === 0) {
    return { passed: false, detail: "spec.pattern missing" };
  }

  const read = await deps.fs.readFile(resolved.path, { maxBytes: deps.config.checkReadMaxBytes });
  if (!read.ok) {
    return { passed: false, detail: `unreadable: ${read.message}` };
  }
  const content = read.content;

  if (check.spec.isRegex) {
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, "m");
    } catch (error) {
      return {
        passed: false,
        detail: `invalid regex ${JSON.stringify(pattern)}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const match = regex.exec(content);
    return match
      ? { passed: true, detail: `matched ${JSON.stringify(oneLineDigest(match[0], 60))}` }
      : { passed: false, detail: `no regex match for ${JSON.stringify(oneLineDigest(pattern, 60))}` };
  }

  return content.includes(pattern)
    ? { passed: true, detail: `contains ${JSON.stringify(oneLineDigest(pattern, 60))}` }
    : { passed: false, detail: `substring ${JSON.stringify(oneLineDigest(pattern, 60))} not present` };
}

// ---------------------------------------------------------------------------
// schema_valid / output_nonempty / diff_reviewed / custom
// ---------------------------------------------------------------------------

/**
 * `schema_valid`: the observation's primary result must match the spec's
 * `jsonShape` structurally (keys present, types match — `./matchesShape`).
 * When `spec.field` is set, the check targets that sub-path of the result
 * instead of the whole result (e.g. `field: "routes"`).
 */
function evaluateSchemaValid(check: StepCheck, observation: Observation): CheckPass {
  const shape = check.spec.jsonShape;
  if (shape === undefined || shape === null || typeof shape !== "object" || Array.isArray(shape)) {
    return { passed: false, detail: "spec.jsonShape missing or not an object" };
  }

  const field = check.spec.field;
  const target =
    typeof field === "string" && field.length > 0
      ? getPath(observation.result, field)
      : observation.result;

  if (target === undefined) {
    return { passed: false, detail: `result path "${field ?? ""}" is missing` };
  }

  const verdict = matchesShape(target, shape, typeof field === "string" && field ? `$.${field}` : "$.result");
  if (verdict.matched) {
    return { passed: true, detail: `matches ${describeShape(shape)}`.slice(0, 160) };
  }
  const expected = flattenShapePaths(shape, typeof field === "string" && field ? `$.${field}` : "$.result")
    .slice(0, 3)
    .map((row) => `${row.path}: ${row.expects}`)
    .join("; ");
  return {
    passed: false,
    detail: `shape mismatch: ${verdict.mismatches.slice(0, 3).join("; ")}${verdict.mismatches.length > 3 ? ` (+${verdict.mismatches.length - 3} more)` : ""}${expected ? ` | expected ${expected}` : ""}`.slice(0, 400),
  };
}

/**
 * `output_nonempty`: the result (or the sub-path named by `spec.field`) must
 * be present and non-empty — non-empty string, non-empty array, object with
 * at least one key; numbers and booleans count as present values.
 */
function evaluateOutputNonempty(check: StepCheck, observation: Observation): CheckPass {
  const field = check.spec.field;
  const target =
    typeof field === "string" && field.length > 0
      ? getPath(observation.result, field)
      : observation.result;

  if (target === undefined) return { passed: false, detail: `result path "${field ?? "(root)"}" is missing` };
  if (target === null) return { passed: false, detail: `result path "${field ?? "(root)"}" is null` };
  if (typeof target === "string") {
    return target.length > 0
      ? { passed: true, detail: `${target.length} chars` }
      : { passed: false, detail: "empty string" };
  }
  if (Array.isArray(target)) {
    return target.length > 0
      ? { passed: true, detail: `${target.length} items` }
      : { passed: false, detail: "empty array" };
  }
  if (typeof target === "object") {
    const keys = Object.keys(target).length;
    return keys > 0 ? { passed: true, detail: `${keys} keys` } : { passed: false, detail: "empty object" };
  }
  return { passed: true, detail: `${typeof target} value` };
}

/**
 * `diff_reviewed`: the content digest of the observation's full output must
 * equal `spec.expectedDiffHash` — the "review by hash" contract (Spec §3.1:
 * the plan pins exactly which diff content is acceptable). Digest comparison
 * is plain equality: these are change-detection fingerprints, not secrets
 * (timing-safe comparison is for tokens, CONVENTIONS §6).
 */
function evaluateDiffReviewed(check: StepCheck, observation: Observation): CheckPass {
  const expected = check.spec.expectedDiffHash;
  if (typeof expected !== "string" || expected.length === 0) {
    return { passed: false, detail: "spec.expectedDiffHash missing" };
  }
  const actual = observationDigest(observation.fullOutput);
  if (actual === expected) {
    return { passed: true, detail: `digest ${actual} matches` };
  }
  return { passed: false, detail: `content digest ${actual} != expected ${expected}` };
}

/**
 * `custom`: delegate to the injected grader (LLM-as-grader seam). The default
 * grader fails closed with a clear message — a runtime that wants `custom`
 * checks must wire `deps.grader` to the gateway small model.
 */
async function evaluateCustom(
  check: StepCheck,
  stepId: string,
  observation: Observation,
  deps: ExecutorDeps,
): Promise<CheckPass> {
  const rubric = check.spec.rubric;
  if (typeof rubric !== "string" || rubric.trim().length === 0) {
    return { passed: false, detail: "spec.rubric missing" };
  }
  let grade: Awaited<ReturnType<ExecutorDeps["grader"]["grade"]>>;
  try {
    grade = await deps.grader.grade(rubric, {
      stepId,
      digest: observation.digest,
      result: observation.result,
      resultRef: observation.resultRef,
    });
  } catch (error) {
    return {
      passed: false,
      detail: `grader error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const detail = `score ${grade.score.toFixed(2)}${grade.notes ? ` — ${oneLineDigest(grade.notes, 120)}` : ""}`;
  return grade.passed ? { passed: true, detail } : { passed: false, detail };
}
