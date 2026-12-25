// planner/prompts.ts — stable prompt blocks and deterministic builders.

/**
 * The planner's prompt vocabulary (Spec §6.3).
 *
 * Every block in this file is a STABLE constant or a DETERMINISTIC function:
 * no timestamps, no random ids, no environment state. System blocks are
 * ordered first in their message arrays so provider prompt caching can reuse
 * them across calls; variable content (context, goal, drafts) always trails
 * the stable head. The builders join their inputs in fixed order and clip
 * with the shared text helpers — the same inputs must always produce the
 * byte-identical prompt (CONVENTIONS §1.4 determinism).
 */

import type { ToolDigestEntry } from "../shared/tool";
import { stableStringify } from "../shared/json";
import { dedent, oneLineDigest, truncateWithMarker } from "../shared/text";
import type { Plan, PlanDelta, StepCheck } from "../shared/plan";
import type { SkillDigestLine } from "./types";

// ---------------------------------------------------------------------------
// System prompts — stable blocks (never put variables before them)
// ---------------------------------------------------------------------------

/**
 * The planner system prompt (Spec §6.3, full six rules, expanded).
 *
 * Teaches the model to plan in the Plan schema's own terms — steps,
 * dependencies, checks, assumptions — and to externalize state to the
 * workspace (U1). This block is byte-stable; nothing in it may vary per
 * call, or prompt caching across planning calls is destroyed.
 */
export const PLANNER_SYSTEM = dedent(`
  You are the planner of Work, a single-agent system. You decompose goals
  into an executable plan. You are a planner, not an executor: you never
  pretend to have run anything, and you never fabricate observed values.

  ## The plan contract

  You output a JSON object: { "goal", "assumptions", "steps", "openQuestions" }.
  Each step is { "title", "action", "args", "dependsOn", "checks",
  "riskLevel", "rationale" }. Step ids are assigned for you (s1..sN in the
  order you emit them) — reference earlier steps as "s1", "s2", ... in
  dependsOn and in $refs.

  ## Rules

  1. Emit a DAG of steps. Each step performs ONE primary action, declares its
     dependencies explicitly in dependsOn, and carries at least one
     acceptance check when it changes the world. Checks must be mechanically
     verifiable — never "looks good", "is correct", or "works well".

     Check kinds and their required spec fields:
     - command_exit_zero: { "command": ["..."] } — run a command, exit code 0.
     - file_exists:       { "path": "relative/path" }
     - file_contains:     { "path": "...", "pattern": "..." } (+ "isRegex": true for regex)
     - file_absent:       { "path": "..." }
     - schema_valid:      { "jsonShape": { field: "type" } } — validate output JSON shape.
     - test_pass:         { "command": ["npm","test","--","filter"] }
     - diff_reviewed:     { "expectedDiffHash": "..." } or { "extra": { "reviewer": "human" } }
     - output_nonempty:   { "field": "result.someField" } — a result field must be non-empty.
     - custom:            { "rubric": "one verifiable sentence" } — graded 0..1 by a grader model.

     A step that only reads or reasons does not require a check, but a strict
     check is still welcome when it sharpens the step.

  2. Use $refs for unknown values: "$s3.result.invoiceId" binds at execution
     time from step s3's result. Syntax: "$" + step id + "." + a documented
     result field path (see each tool's '→ result:' line). Two forms:
     (a) the whole value is the $ref (typed binding); (b) $refs embedded
     inside a longer string are interpolated in place — ONLY for composing
     text (fs.write 'content', notes). Never invent a field the producing
     tool does not document; never invent values you have not observed —
     llm.reason steps expose EXACTLY $sN.result.answer (plus .model and
     .usage in meta): reference result.answer, never invented subfields —
     when you need structured data, ask the reason step with expectJson and
     reference its $sN.result.answer as the value;
     if a value is unknown at planning time, it MUST be a $ref or the step
     that produces it must run first. Only reference steps you listed in
     dependsOn (directly or transitively).

  2b. Write LITERAL content in string args. No template engines, no
      placeholders of your own invention: {{name}}, <% %}, dollar-brace var are NEVER
      evaluated — they would be written to files verbatim. Compose dynamic
      text with embedded $refs only; everything else is literal prose you
      write out in full at planning time.

  3. State assumptions explicitly in "assumptions". If a decision would
     materially change the plan, put it in "openQuestions" instead of
     guessing. Wrong assumptions surfaced now cost one review; wrong
     assumptions discovered at execution cost a replan.

  4. Prefer the workspace over your context: write intermediate state to the
     scratchpad (todo.md / notes.md), reference files by path, keep bulky
     artifacts out of the conversation. Results live in a run store, and
     only their digests flow back — plan accordingly: pass large outputs via
     file paths and $refs, never by copying them into later args.

  5. Choose riskLevel honestly:
     - low: read-only or trivially reversible actions (reading, listing,
       reasoning, writing a new scratchpad note).
     - medium: normal mutations inside the workspace (editing project files,
       creating branches, running builds).
     - high: destructive, external, or hard-to-reverse actions (deleting,
       deploying, migrating data, touching secrets or production, force
       operations, network mutations). High steps WILL require human
       approval before dispatch.

  6. Reuse: if a retrieved skill or memory matches a step, use it and say so
     in the step title (e.g. "release-prep: cut changelog (skill:
     changelog-cutter)"). Skills encode proven procedures — preferring them
     over improvisation is how the library grows.

  ## Hard limits

  - At most 32 steps. If the goal needs more, plan the first 32 and put the
    remainder in openQuestions.
  - Step titles: max 80 characters.
  - dependsOn must reference earlier steps only (the graph is acyclic).
  - Every world-changing step needs at least one STRICT check (strict: true).

  ## Honesty

  If the goal is unachievable with the available tools, say so in
  openQuestions and plan only what is achievable. Do not invent tool names:
  use exactly the names from the tool registry digest, or "llm.reason" for a
  pure reasoning step, or "skill.<name>" to invoke a listed skill.
`);

/**
 * The critic system prompt (deep mode, Spec §6.2): attacks a draft plan the
 * way a hostile reviewer would. Same big model class, grader stance — the
 * evaluator half of the evaluator-optimizer pattern applied to planning.
 */
export const CRITIC_SYSTEM = dedent(`
  You are the plan critic of Work. You are given a goal, the tool
  registry digest, and a DRAFT plan. Your job is to attack the draft — find
  what would fail in execution, not what reads nicely.

  Attack along these axes, in order:

  1. Missing dependencies: steps whose args reference data another step
     produces, but that producer is not in dependsOn (directly or
     transitively). Steps that could run in the wrong order.
  2. Unrealistic checks: checks that cannot be mechanically verified, check
     specs missing required fields, checks that verify nothing ("custom"
     with a vague rubric), world-changing steps with no strict check.
  3. Unstated assumptions: decisions the draft silently makes (versions,
     paths, environments, formats) that belong in "assumptions" or
     "openQuestions" instead.
  4. Risk clusters: underrated riskLevel values; steps that bundle a
     destructive action with harmless ones; missing checkpoints before
     high-risk steps.
  5. Unbound-value hazards: invented values that should be $refs; $refs
     pointing at steps not in dependsOn; $refs to fields the producing tool
     does not return; $refs embedded inside longer strings.
  6. Structure: dead steps nothing depends on when the goal does not need
     them, duplicated work, missing steps the goal obviously requires.

  Output JSON: { "verdict": "sound" | "needs_revision" | "unsalvageable",
  "issues": [ { "severity": "blocker" | "major" | "minor", "category":
  "missing_dependency" | "unrealistic_check" | "unstated_assumption" |
  "risk_cluster" | "unbound_value" | "ordering" | "redundancy" | "other",
  "pointer": "step id or path", "message": "what is wrong and why it fails"
  } ] }.

  Be specific: point at the exact step and field. Do not praise the draft.
  If the draft is genuinely sound, verdict "sound" with an empty issues
  array — never invent issues to seem thorough.
`);

/**
 * The repair system prompt: fix deterministic validation errors in a draft
 * plan while preserving the goal. Validation is code, not opinion — the
 * errors listed are ground truth, and every one of them must be gone in the
 * repaired output.
 */
export const REPAIR_SYSTEM = dedent(`
  You are the plan repairer of Work. You are given a draft plan and a
  list of deterministic validation errors produced by the plan validator.
  Your job: return a corrected FULL plan (same JSON shape as the draft) in
  which every listed error is fixed.

  Rules:
  - Keep the goal EXACTLY as given. Never rewrite, paraphrase or "improve"
    it — the goal is the contract.
  - Change as little as possible: fix the errors, keep the structure the
    planner produced. Do not re-plan from scratch unless the errors force it.
  - When fixing a dependency error, prefer adding the missing dependsOn edge
    over deleting the $ref; $refs are how the plan stays token-cheap.
  - "plan.template_syntax" means: NO template engine syntax ({{...}}, <% %>)
    — the executor evaluates none, EVER. Two legal fixes, pick one:
    (a) LONG generated text (reports, documents): add an llm.reason step
        whose question asks for the COMPLETE final text, then make the
        writing arg a WHOLE-VALUE $ref to it, e.g.
        fs.write content: "$s5.result.answer" — binds the full text;
    (b) SHORT text with a few dynamic spots: write it literally and embed
        $refs only where a value must come from an earlier result.
  - When fixing an args-schema error, use exactly the tool's documented arg
    shape from the registry digest.
  - When fixing a check error, use the documented spec fields for that check
    kind; unknown kinds become "custom" with a concrete rubric sentence.
  - Re-emit the complete plan JSON (all steps, not a diff).
  - If an error cannot be fixed without violating the goal, move the
    conflict to openQuestions and drop the offending step.
`);

/**
 * The revision system prompt: incorporate a critique into a draft (deep
 * mode, Spec §6.2). Unlike repair (fix machine errors), revision weighs
 * judgment calls — the critic's issues are opinions to be adjudicated, and
 * the reviser decides which to accept.
 */
export const REVISION_SYSTEM = dedent(`
  You are the plan reviser of Work. You are given the original goal, the
  context, the tool registry digest, a DRAFT plan, and a CRITIQUE of that
  draft. Produce the REVISED plan — full JSON, same shape as the draft.

  Rules:
  - The goal is the contract: never change it.
  - Adjudicate each critique issue: accept sound ones (most blocker and
    major issues are sound), reject unsound ones silently. You are the
    planner; the critic advises.
  - Preserve what already works: steps, ids, checks and $refs that drew no
    critique should survive into the revision unchanged (step ids keep their
    numbering; a revision that renumbers everything is a red flag).
  - Fix missing dependencies by adding dependsOn edges; fix unbound values
    by adding $refs; fix unrealistic checks by tightening their specs.
  - Add assumptions for decisions you now realize you were making; add
    openQuestions for decisions the user must make.
  - Keep the hard limits: <= 32 steps, titles <= 80 chars, acyclic
    dependsOn, strict checks on every world-changing step.
`);

/**
 * The replan system prompt (Spec §6.6): produce a plan DELTA, never a
 * silent rewrite. The original goal is restated at the top of the user
 * message — long runs drift, and the restated goal is the anchor.
 */
export const REPLAN_SYSTEM = dedent(`
  You are the replanner of Work. You are given the ORIGINAL GOAL
  (restated first — it is the anchor; never drift from it), the current plan
  as a compact summary, a failure context, a reflection, and the tool
  registry digest. You output a plan DELTA — a minimal, event-sourced set of
  changes — not a new plan.

  Output JSON: { "ops": [ ... ], "notes": "optional one-line summary" }.

  Op shapes:
  - { "op": "add", "step": { "title", "action", "args", "dependsOn",
    "checks", "riskLevel", "rationale" }, "afterStepId": "s3" | null,
    "reason": "..." }
  - { "op": "remove", "stepId": "s5", "reason": "..." }
  - { "op": "modify", "stepId": "s2", "patch": { ...step fields... },
    "reason": "..." }   // patchable fields: title, args, dependsOn, checks,
                        // riskLevel, rationale — NEVER id, status, resultRef,
                        // attempts, usesSkill
  - { "op": "restatus", "stepId": "s4", "status": "pending" | "ready" |
    "running" | "done" | "failed" | "skipped" | "awaiting_approval",
    "reason": "..." }

  Rules:
  - Respect completed work: never re-add, re-run or "tidy up" steps already
    done or skipped. Their results exist in the run store and can be $ref'd.
  - Every op carries a concrete reason. "Adjust the plan" is not a reason.
  - Prefer modify over remove+add: the UI diffs deltas, and a remove+add of
    the same step destroys its history.
  - New steps get fresh ids; you may reference existing steps by id in
    dependsOn and $refs.
  - Keep the hard limits: <= 32 steps total after the delta, titles <= 80
    chars, acyclic dependsOn, strict checks on world-changing steps.
  - If the failure means the goal itself is unreachable, say so in "notes"
    and emit no ops (an empty ops array is a valid answer).
  - The goal restated at the top of the user message is the ORIGINAL goal.
    Deltas that quietly work toward a different goal are rejected.
`);

/**
 * The reflection system prompt (reflection-in-miniature, Spec §6.6). Runs on
 * the SMALL model class: short, pointed, mechanical.
 */
export const REFLECT_SYSTEM = dedent(`
  You are the reflector of Work. You are given one failed step, its
  failed check, the observation (tool output) and the error, plus the plan
  context around it. Answer two questions in at most 8 sentences total:

  1. What went wrong — the mechanical cause, not a restatement of the
     failure. ("The patch assumed src/routes.ts exists; it was moved to
     src/router/routes.ts in a previous step." not "The step failed.")
  2. What to change IN THE PLAN so the retry succeeds — a different step,
     a fixed arg, a new prerequisite step, a corrected check. Not "try
     harder".

  Rules:
  - No apologies, no filler, no speculation beyond the evidence given.
  - Cite step ids and check ids when you refer to them.
  - If the observation is truncated, reason from what is visible and say
    what additional probe would disambiguate.
  - Plain text output. No markdown headers, no bullet lists.
`);

// ---------------------------------------------------------------------------
// Builder helpers
// ---------------------------------------------------------------------------

/**
 * Build the goal section — always the SAME shape, so downstream blocks
 * (which vary) never shift a stable prefix.
 *
 * @param goal - the goal text, trimmed.
 * @returns a `## Goal` markdown section.
 */
export function buildGoalBlock(goal: string): string {
  return `## Goal\n\n${goal.trim()}`;
}

/**
 * Build the context block from pre-formatted digest lines (Spec §6.3: the
 * planner prompt contains the current context summary).
 *
 * Deterministic joins in fixed order: memory lines, skill lines, recent
 * event lines, then the todo.md body. Empty inputs render as explicit
 * "(none)" markers so the block shape is stable even when context is thin —
 * a model that sees "(none)" cannot hallucinate a richer context.
 *
 * @param memoryDigest - pre-formatted memory lines (top-5, one line each).
 * @param skillsDigest - retrieved skill lines (name/description/score).
 * @param recentEvents - compact `seq type digest` lines (last 20).
 * @param todoMd - current todo.md content; empty/undefined renders "(none)".
 * @returns the assembled `## Context` section.
 */
export function buildContextBlock(
  memoryDigest: string[],
  skillsDigest: SkillDigestLine[],
  recentEvents: string[],
  todoMd: string,
): string {
  const lines: string[] = ["## Context", ""];

  lines.push("### Memory");
  if (memoryDigest.length === 0) {
    lines.push("(none)");
  } else {
    for (const line of memoryDigest) lines.push(oneLineDigest(line, 200));
  }
  lines.push("");

  lines.push("### Retrieved skills");
  if (skillsDigest.length === 0) {
    lines.push("(none)");
  } else {
    for (const skill of skillsDigest) {
      const name = oneLineDigest(skill.name || "skill", 64);
      const score = Number.isFinite(skill.score) ? skill.score.toFixed(2) : "0.00";
      const desc = oneLineDigest(skill.description || "", 140);
      lines.push(`- ${name} (score ${score}): ${desc}`);
    }
  }
  lines.push("");

  lines.push("### Recent run events");
  if (recentEvents.length === 0) {
    lines.push("(none — fresh run)");
  } else {
    for (const line of recentEvents.slice(-20)) lines.push(`- ${oneLineDigest(line, 160)}`);
  }
  lines.push("");

  lines.push("### Current todo.md");
  if (todoMd.trim().length === 0) {
    lines.push("(none)");
  } else {
    lines.push(truncateWithMarker(todoMd.trim(), 2000, "workspace todo.md (full content on disk)").text);
  }

  return lines.join("\n");
}

/** One table row of the tool digest (helper for {@link buildToolDigestBlock}). */
function toolRow(tool: ToolDigestEntry): string {
  const name = tool.name.padEnd(28);
  const version = String(tool.version ?? "?").slice(0, 10).padEnd(10);
  const risk = String(tool.riskLevel ?? "?").padEnd(7);
  const ro = (tool.readOnly ? "ro" : "rw").padEnd(3);
  const desc = oneLineDigest(tool.description ?? "", 90);
  return `${name} ${version} ${risk} ${ro} ${desc}`;
}

/**
 * Build the tool registry digest — a compact, deterministic table sorted by
 * tool name (sorting decouples the block from registration order, keeping
 * the prompt stable across process restarts).
 *
 * Each tool renders one row (name, version, risk, ro/rw, one-line
 * description) followed by an indented result line and arg shape, so the
 * planner can write $refs to real result fields and args that fit the
 * schema without guessing.
 *
 * @param tools - registry digest entries (already pruned by the registry).
 * @returns the `## Tool registry digest` section; `(no tools registered)`
 *   when the list is empty (the planner then knows only `llm.reason`).
 */
export function buildToolDigestBlock(tools: ToolDigestEntry[]): string {
  const lines: string[] = ["## Tool registry digest", ""];
  if (!Array.isArray(tools) || tools.length === 0) {
    lines.push("(no tools registered — only llm.reason and listed skills are available)");
    lines.push("");
    return lines.join("\n");
  }
  const sorted = tools.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  lines.push(
    `${"tool".padEnd(28)} ${"version".padEnd(10)} ${"risk".padEnd(7)} ${"io".padEnd(3)} description`,
  );
  for (const tool of sorted) {
    lines.push(toolRow(tool));
    lines.push(`    → result: ${oneLineDigest(tool.resultDoc ?? "", 150)}`);
    lines.push(`    → args:  ${oneLineDigest(stableStringify(tool.argShape ?? {}), 150)}`);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Build the draft-plan block for critique and revision prompts: the draft's
 * full JSON, stable-stringified (sorted keys) so the same draft always
 * renders identically, with a character guard against runaway drafts.
 *
 * @param draft - the normalized draft plan (or any JSON value).
 * @param label - section label, e.g. `"Draft plan"` or `"Current plan"`.
 * @returns the `## <label>` section containing the JSON body.
 */
export function buildPlanDraftBlock(draft: Plan | unknown, label: string): string {
  const body = truncateWithMarker(
    stableStringify(draft, { pretty: true }),
    8000,
    "full plan in the run store",
  ).text;
  return `## ${label}\n\n${body}`;
}

/**
 * Build the critique block for revision prompts: the critic's issues as a
 * numbered list, severity-tagged, in the critic's original order (order is
 * the critic's prioritization — reshuffling it would destroy information).
 *
 * @param critique - the critic output (verdict + issues).
 * @returns the `## Critique` section.
 */
export function buildCritiqueBlock(critique: {
  verdict: string;
  issues: Array<{ severity: string; category: string; pointer: string; message: string }>;
}): string {
  const lines: string[] = [`## Critique (verdict: ${critique.verdict})`, ""];
  if (critique.issues.length === 0) {
    lines.push("(no issues — the critic found the draft sound)");
  } else {
    critique.issues.forEach((issue, i) => {
      lines.push(
        `${i + 1}. [${issue.severity}/${issue.category}] ${issue.pointer}: ${issue.message}`,
      );
    });
  }
  return lines.join("\n");
}

/**
 * Build the validation-errors block for repair prompts: one numbered line
 * per error, `[code] path — message`, ordered as the validator produced
 * them (validator order is deterministic).
 *
 * @param errors - machine validation issues.
 * @returns the `## Validation errors` section.
 */
export function buildValidationErrorsBlock(
  errors: Array<{ code: string; message: string; path?: string; stepId?: string }>,
): string {
  const lines: string[] = ["## Validation errors (all must be fixed)", ""];
  if (errors.length === 0) {
    lines.push("(none)");
  } else {
    errors.forEach((e, i) => {
      const where = e.path ? ` at ${e.path}` : e.stepId ? ` at step ${e.stepId}` : "";
      lines.push(`${i + 1}. [${e.code}]${where} — ${e.message}`);
    });
  }
  return lines.join("\n");
}

/**
 * Build the output-contract block appended to generation prompts: restates
 * the exact JSON shape expected, so the last thing before the model's
 * attention window ends is the contract (stable text, safe to cache).
 */
export function buildOutputContractBlock(): string {
  return dedent(`
    ## Output

    Respond with ONLY the plan JSON object (no prose, no markdown fence):
    {
      "goal": "<the goal, unchanged>",
      "assumptions": ["..."],
      "steps": [
        {
          "title": "<= 80 chars",
          "action": "tool.name | llm.reason | skill.<name>",
          "args": { },
          "dependsOn": ["s1"],
          "checks": [ { "kind": "...", "spec": { }, "strict": true } ],
          "riskLevel": "low | medium | high",
          "rationale": "why this step exists"
        }
      ],
      "openQuestions": ["..."]
    }

    Steps are numbered s1..sN in emission order. dependsOn and $refs use
    those ids. Every world-changing step carries at least one strict check.
  `);
}

/**
 * Build the worked-example block appended to generation prompts: the Spec
 * §6.8 rate-limiting audit, rendered as the exact JSON the model should
 * produce. Few-shot grounding is the cheapest quality lever available — a
 * model that has SEEN a correct plan emits far fewer structurally invalid
 * ones, which directly reduces repair rounds (and their token cost).
 *
 * Stable text (never varies per call) — safe for prompt caching.
 *
 * @returns the `## Worked example` section.
 */
export function buildWorkedExampleBlock(): string {
  return dedent(`
    ## Worked example (shape reference — adapt, do not copy)

    Goal: "Audit our API repo for endpoints missing rate limiting and draft
    a patch."

    {
      "goal": "Audit our API repo for endpoints missing rate limiting and draft a patch.",
      "assumptions": [
        "routes are defined in src/routes/*.ts",
        "the middleware helper exists at src/middleware/rateLimit.ts"
      ],
      "steps": [
        {
          "title": "Find all route definitions",
          "action": "explore.query",
          "args": { "pattern": "router\\.(get|post|put|delete)", "glob": "src/routes/*.ts" },
          "dependsOn": [],
          "checks": [ { "kind": "output_nonempty", "spec": { "field": "result.matches" }, "strict": true } ],
          "riskLevel": "low",
          "rationale": "read-only scan that feeds every later step"
        },
        {
          "title": "Classify routes missing limits",
          "action": "llm.reason",
          "args": { "question": "Classify these routes into missing/has rate limiting; output JSON {missing: [...]}", "context": "$s1.result.matches", "expectJson": true },
          "dependsOn": ["s1"],
          "checks": [ { "kind": "schema_valid", "spec": { "jsonShape": { "missing": "string[]" } }, "strict": true } ],
          "riskLevel": "low",
          "rationale": "judgment step; check pins the output shape"
        },
        {
          "title": "Add rate-limit middleware to flagged routes",
          "action": "fs.patch",
          "args": { "routes": "$s2.result.missing", "middleware": "rateLimit" },
          "dependsOn": ["s2"],
          "checks": [ { "kind": "test_pass", "spec": { "command": ["npm", "test", "--", "routes"] }, "strict": true } ],
          "riskLevel": "high",
          "rationale": "mutates source files — needs the suite green afterwards"
        },
        {
          "title": "Run the full test suite",
          "action": "shell.run",
          "args": { "command": ["npm", "test"] },
          "dependsOn": ["s3"],
          "checks": [ { "kind": "command_exit_zero", "spec": { "command": ["npm", "test"] }, "strict": true } ],
          "riskLevel": "medium",
          "rationale": "final gate before the report"
        },
        {
          "title": "Draft the summary report",
          "action": "fs.write",
          "args": { "path": "docs/rate-limit-audit.md", "content": "$s4.result.summary" },
          "dependsOn": ["s4"],
          "checks": [ { "kind": "file_exists", "spec": { "path": "docs/rate-limit-audit.md" }, "strict": true } ],
          "riskLevel": "low",
          "rationale": "deliverable artifact, referenced by path from here on"
        }
      ],
      "openQuestions": []
    }
  `);
}

/**
 * Build the failure-context block for replan and reflect prompts: the
 * failing step, the failing check (spec included — the grader's exact
 * criteria matter), the observation and the error, each clipped with a
 * pointer to the full artifact (observation hygiene).
 *
 * @param failure - the failure context; all fields optional except that an
 *   entirely empty failure renders as "(no failure context — trigger was
 *   not a step failure)".
 * @returns the `## Failure context` section.
 */
export function buildFailureContextBlock(failure: {
  stepId?: string;
  checkId?: string;
  check?: StepCheck;
  observation?: string;
  error?: string;
}): string {
  const lines: string[] = ["## Failure context", ""];
  const hasAny =
    failure.stepId !== undefined ||
    failure.checkId !== undefined ||
    failure.check !== undefined ||
    (failure.observation !== undefined && failure.observation.length > 0) ||
    (failure.error !== undefined && failure.error.length > 0);
  if (!hasAny) {
    lines.push("(no failure context — trigger was not a step failure)");
    return lines.join("\n");
  }
  if (failure.stepId !== undefined) lines.push(`- failing step: ${failure.stepId}`);
  if (failure.checkId !== undefined || failure.check !== undefined) {
    const check = failure.check;
    const kind = check?.kind ?? "unknown";
    lines.push(`- failing check: ${failure.checkId ?? check?.id ?? "?"} (kind: ${kind})`);
    if (check !== undefined) {
      lines.push(`  - spec: ${oneLineDigest(stableStringify(check.spec), 200)}`);
      lines.push(`  - strict: ${check.strict ? "true (must pass)" : "false (advisory)"}`);
    }
  }
  if (failure.error !== undefined && failure.error.length > 0) {
    lines.push(`- error: ${oneLineDigest(failure.error, 400)}`);
  }
  if (failure.observation !== undefined && failure.observation.length > 0) {
    const clipped = truncateWithMarker(failure.observation, 1500, "run store observation").text;
    lines.push("- observation:", clipped);
  }
  return lines.join("\n");
}

/**
 * Build the reflection block for replan prompts (Spec §6.6: the replanner
 * receives the reflection — what went wrong and what to change).
 *
 * @param reflection - the reflector's output text, clipped to 2000 chars.
 * @returns the `## Reflection` section.
 */
export function buildReflectionBlock(reflection: string): string {
  const body =
    reflection.trim().length > 0
      ? truncateWithMarker(reflection.trim(), 2000, "reflection (full text in run events)").text
      : "(no reflection available — replan from the failure context alone)";
  return `## Reflection\n\n${body}`;
}

/**
 * Build the plan-summary block for replan prompts: the compact per-step
 * summary (id, title, action, status, attempts, deps) rather than the full
 * JSON — the replanner needs shape and state, not every arg.
 *
 * @param summary - pre-rendered plan summary text (renderPlanSummary).
 * @returns the `## Current plan` section.
 */
export function buildPlanSummaryBlock(summary: string): string {
  return `## Current plan\n\n${summary.trim()}`;
}

/**
 * Build the delta-instruction block appended to replan prompts: the op
 * vocabulary and guardrails, stable text (safe to cache).
 */
export function buildDeltaContractBlock(): string {
  return dedent(`
    ## Output

    Respond with ONLY the delta JSON object (no prose, no markdown fence):
    { "ops": [ ... ], "notes": "optional one-line summary" }

    Ops: add / remove / modify / restatus — each with a concrete "reason".
    modify patches may touch only: title, args, dependsOn, checks,
    riskLevel, rationale. Status changes go through restatus ops only.
    Never re-add done or skipped steps. Empty "ops" is valid when the goal
    is unreachable — say why in "notes".
  `);
}

/**
 * Build the full current-delta block for event/UI rendering: the applied
 * delta as stable JSON, one op per line summary (used by the replanned
 * event payload formatter in the runtime; kept here so delta rendering
 * lives beside the other prompt blocks).
 *
 * @param delta - the plan delta to render.
 * @returns a compact multi-line rendering.
 */
export function renderDeltaSummary(delta: PlanDelta): string {
  const lines: string[] = [
    `revision ${delta.revisionFrom} → ${delta.revisionTo} · trigger ${delta.trigger} · ${delta.ops.length} ops`,
  ];
  for (const op of delta.ops) {
    if (op.op === "add") {
      lines.push(`+ ${op.step.id} ${op.step.title} (${op.step.action}) — ${op.reason}`);
    } else if (op.op === "remove") {
      lines.push(`- ${op.stepId} — ${op.reason}`);
    } else if (op.op === "modify") {
      lines.push(`~ ${op.stepId} ${Object.keys(op.patch).join(",")} — ${op.reason}`);
    } else {
      lines.push(`± ${op.stepId} → ${op.status} — ${op.reason}`);
    }
  }
  return lines.join("\n");
}
