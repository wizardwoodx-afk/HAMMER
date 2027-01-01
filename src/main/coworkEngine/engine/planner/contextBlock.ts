// planner/contextBlock.ts — deterministic rendering of planner context blocks.

/**
 * Deterministic prompt-section renderers for the planner.
 *
 * Everything rendered here is cache-friendly by construction (Spec §6.3:
 * stable blocks, immutable ordering, never a timestamp at the head): the
 * same {@link PlannerContext} always renders to the byte-identical string,
 * because clipping rules, section order and line formats are all fixed.
 *
 * The file also re-exports the context line types so prompt-building code
 * has one import site for the shapes and their renderer.
 */

import type { Plan, PlanStep } from "../shared/plan";
import { oneLineDigest, truncateWithMarker } from "../shared/text";
import type { MemoryDigestLine, PlannerContext, SkillDigestLine } from "./types";

// Re-exported for convenience: prompt builders import shapes and renderers
// from this module (the canonical definitions live in ./types.ts).
export type { MemoryDigestLine, PlannerContext, SkillDigestLine };

// ---------------------------------------------------------------------------
// Budgets — fixed so renders are deterministic and prompts bounded
// ---------------------------------------------------------------------------

/** Memory digest lines rendered into a prompt (contract: top-5). */
export const MEMORY_DIGEST_MAX_LINES = 5;
/** Recent event lines rendered into a prompt (contract: last 20). */
export const RECENT_EVENT_MAX_LINES = 20;
/** Character budget for the todo.md block (it can grow large mid-run). */
export const TODO_MD_MAX_CHARS = 2000;
/** Character budget for a single memory line. */
export const MEMORY_LINE_MAX_CHARS = 200;
/** Character budget for a single skill description line. */
export const SKILL_LINE_MAX_CHARS = 160;
/** Character budget for a single recent-event line. */
export const EVENT_LINE_MAX_CHARS = 160;
/** Run-store pointer cited when the todo.md block is clipped. */
const TODO_POINTER = "workspace todo.md (full content on disk)";

// ---------------------------------------------------------------------------
// Line formatters (pure, one per digest kind)
// ---------------------------------------------------------------------------

/**
 * Render one memory digest line: `- [kind] content` with the content
 * clipped to {@link MEMORY_LINE_MAX_CHARS}.
 *
 * @param line - memory digest entry.
 * @returns single line, no trailing newline.
 */
export function formatMemoryLine(line: MemoryDigestLine): string {
  const kind = oneLineDigest(line.kind || "memory", 32);
  const content = oneLineDigest(line.content || "", MEMORY_LINE_MAX_CHARS);
  return `- [${kind}] ${content}`;
}

/**
 * Render one skill digest line: `- name (score 0.82): description`.
 * Scores render with two decimals so the line is stable across locales.
 *
 * @param line - skill digest entry.
 * @returns single line, no trailing newline.
 */
export function formatSkillLine(line: SkillDigestLine): string {
  const name = oneLineDigest(line.name || "skill", 64);
  const score = Number.isFinite(line.score) ? line.score.toFixed(2) : "0.00";
  const desc = oneLineDigest(line.description || "", SKILL_LINE_MAX_CHARS);
  return `- ${name} (score ${score}): ${desc}`;
}

/**
 * Render one recent-event line, clipped to {@link EVENT_LINE_MAX_CHARS}.
 * The context engine produces `seq type digest` lines; this only enforces
 * the budget (pointer discipline: events carry digests, not payloads).
 *
 * @param line - compact event line, e.g. `#000042 step.observation s3 ok`.
 * @returns single line, no trailing newline.
 */
export function formatRecentEventLine(line: string): string {
  return oneLineDigest(line || "", EVENT_LINE_MAX_CHARS);
}

/**
 * Clip a todo.md body to the prompt budget with an explicit pointer to the
 * full file (Spec §3.3 observation hygiene: pointer, not the blob).
 *
 * @param todoMd - raw todo.md content; may be undefined.
 * @returns the clipped body, or `null` when there is nothing to render.
 */
export function clipTodoMd(todoMd: string | undefined): string | null {
  if (todoMd === undefined || todoMd.trim().length === 0) return null;
  return truncateWithMarker(todoMd.trim(), TODO_MD_MAX_CHARS, TODO_POINTER).text;
}

// ---------------------------------------------------------------------------
// Context section renderer
// ---------------------------------------------------------------------------

/** Options for {@link renderPlannerContext}. */
export interface RenderContextOptions {
  /**
   * Include the `### Goal` section (default true). Replan prompts restate
   * the goal at the very top of the user message per Spec §6.6, so they
   * pass `includeGoal: false` here to avoid stating it twice.
   */
  includeGoal?: boolean;
}

/**
 * Render a {@link PlannerContext} as a deterministic markdown prompt
 * section. Section order is fixed: workspace → memory → skills → recent
 * events → todo.md (→ goal when included). Empty sections are omitted
 * entirely rather than rendered as empty headers.
 *
 * Determinism: input lines keep their given (already-ranked) order; clipping
 * budgets are constants; no timestamps anywhere.
 *
 * @param ctx - the planner context (defensively tolerated: nullish arrays
 *   are treated as empty).
 * @param options - rendering options; defaults described on the type.
 * @returns the section text, newline-terminated.
 */
export function renderPlannerContext(ctx: PlannerContext, options: RenderContextOptions = {}): string {
  const includeGoal = options.includeGoal ?? true;
  const lines: string[] = [];

  lines.push("## Context", "");

  if (typeof ctx.workspaceRoot === "string" && ctx.workspaceRoot.length > 0) {
    lines.push("### Workspace", "", `- root: ${ctx.workspaceRoot}`, "");
  }

  const memory = (Array.isArray(ctx.memoryDigest) ? ctx.memoryDigest : []).slice(
    0,
    MEMORY_DIGEST_MAX_LINES,
  );
  if (memory.length > 0) {
    lines.push(`### Memory (top ${memory.length})`, "");
    for (const line of memory) lines.push(formatMemoryLine(line));
    lines.push("");
  }

  const skills = Array.isArray(ctx.skillsDigest) ? ctx.skillsDigest : [];
  if (skills.length > 0) {
    lines.push(`### Retrieved skills (${skills.length})`, "");
    for (const line of skills) lines.push(formatSkillLine(line));
    lines.push("");
  }

  const events = (Array.isArray(ctx.recentEvents) ? ctx.recentEvents : [])
    .slice(-RECENT_EVENT_MAX_LINES);
  if (events.length > 0) {
    lines.push(`### Recent events (last ${events.length})`, "");
    for (const line of events) lines.push(`- ${formatRecentEventLine(line)}`);
    lines.push("");
  }

  const todo = clipTodoMd(ctx.todoMd);
  if (todo !== null) {
    lines.push("### Current todo.md", "", todo, "");
  }

  if (includeGoal && typeof ctx.goal === "string" && ctx.goal.length > 0) {
    lines.push("### Goal", "", ctx.goal.trim(), "");
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Plan summary renderer (replan prompts, critique prompts)
// ---------------------------------------------------------------------------

/** Status glyph per step status — mirrors todo.md marks (shared/plan.ts). */
const STATUS_GLYPHS: Readonly<Record<string, string>> = {
  pending: " ",
  ready: "r",
  running: ">",
  done: "x",
  failed: "!",
  skipped: "-",
  awaiting_approval: "?",
};

/**
 * Render one plan step as a compact single summary line for replan and
 * critique prompts: `s3 [x] add rate-limit middleware · fs.patch · tries 2 ·
 * after s1,s2`. Args are summarized by a digest only — never inlined, both
 * for determinism and token economy (Spec §6.6: the replanner sees a
 * compact per-step summary, not the full plan JSON).
 *
 * @param step - the step to render.
 * @returns single line, no trailing newline.
 */
export function renderStepSummaryLine(step: PlanStep): string {
  const glyph = STATUS_GLYPHS[step.status] ?? "?";
  const deps = step.dependsOn.length > 0 ? ` · after ${step.dependsOn.join(",")}` : "";
  const tries = step.attempts > 0 ? ` · tries ${step.attempts}` : "";
  const risk = step.riskLevel !== "low" ? ` · risk ${step.riskLevel}` : "";
  const checks =
    step.checks.length > 0
      ? ` · checks ${step.checks.map((c) => `${c.id}:${c.kind}${c.strict ? "" : "~"}`).join(" ")}`
      : "";
  const title = oneLineDigest(step.title, 90);
  return `${step.id} [${glyph}] ${title} · ${step.action}${tries}${deps}${risk}${checks}`;
}

/**
 * Render a whole plan as a compact deterministic summary: header with goal /
 * revision / depth, then one {@link renderStepSummaryLine} per step, then
 * assumptions and open questions when present.
 *
 * This is the plan representation used by replan prompts (Spec §6.6) and by
 * critique prompts (Spec §6.2 deep mode) — compact enough to leave room for
 * the failure context and reflection in the same message.
 *
 * @param plan - the plan to summarize.
 * @returns the summary text, newline-terminated.
 */
export function renderPlanSummary(plan: Plan): string {
  const lines: string[] = [];
  lines.push(`Plan revision ${plan.revision} · depth ${plan.depth} · ${plan.steps.length} steps`);
  lines.push(`Goal: ${oneLineDigest(plan.goal, 200)}`);
  lines.push("");
  if (plan.steps.length === 0) {
    lines.push("(no steps)");
  } else {
    for (const step of plan.steps) lines.push(renderStepSummaryLine(step));
  }
  lines.push("");
  if (plan.assumptions.length > 0) {
    lines.push("Assumptions:");
    for (const a of plan.assumptions) lines.push(`- ${oneLineDigest(a, 160)}`);
    lines.push("");
  }
  if (plan.openQuestions.length > 0) {
    lines.push("Open questions:");
    for (const q of plan.openQuestions) lines.push(`- ? ${oneLineDigest(q, 160)}`);
    lines.push("");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Context normalization (contract enforcement at the boundary)
// ---------------------------------------------------------------------------

/**
 * Normalize a {@link PlannerContext} to its declared contract: memory top-5,
 * events last-20, skill scores clamped to [0,1], strings trimmed, malformed
 * lines dropped. Runtimes assemble the context from several sources (memory
 * engine, skills retriever, event ledger); this is the single choke point
 * that guarantees the rendering budgets and the prompt-shape stability the
 * cache-friendly prompt assembly depends on.
 *
 * Pure: returns a new object; the input is never mutated.
 *
 * @param input - the context as assembled by the runtime.
 * @returns a contract-conforming copy (defensive: a nullish input yields an
 *   empty-but-valid context).
 * @example
 * ```ts
 * const ctx = normalizePlannerContext({
 *   goal, workspaceRoot,
 *   memoryDigest: memoryEngine.top(5),       // may return more
 *   skillsDigest: retriever.top(10),          // clamped here
 *   recentEvents: ledger.tail(100),           // clamped here
 * });
 * ```
 */
export function normalizePlannerContext(input: PlannerContext): PlannerContext {
  const source =
    input !== null && typeof input === "object"
      ? input
      : ({ goal: "", workspaceRoot: "", memoryDigest: [], skillsDigest: [], recentEvents: [] } as PlannerContext);

  const memoryDigest: MemoryDigestLine[] = [];
  for (const line of Array.isArray(source.memoryDigest) ? source.memoryDigest : []) {
    if (line === null || typeof line !== "object") continue;
    const content = typeof line.content === "string" ? line.content : "";
    if (content.trim().length === 0) continue;
    memoryDigest.push({
      kind: typeof line.kind === "string" && line.kind.trim().length > 0 ? line.kind.trim() : "memory",
      content,
    });
    if (memoryDigest.length >= MEMORY_DIGEST_MAX_LINES) break;
  }

  const skillsDigest: SkillDigestLine[] = [];
  for (const line of Array.isArray(source.skillsDigest) ? source.skillsDigest : []) {
    if (line === null || typeof line !== "object") continue;
    if (typeof line.name !== "string" || line.name.trim().length === 0) continue;
    const rawScore = typeof line.score === "number" && Number.isFinite(line.score) ? line.score : 0;
    skillsDigest.push({
      name: line.name.trim(),
      description: typeof line.description === "string" ? line.description : "",
      score: Math.min(1, Math.max(0, rawScore)),
    });
  }

  const recentEvents: string[] = [];
  for (const line of Array.isArray(source.recentEvents) ? source.recentEvents : []) {
    if (typeof line !== "string" || line.trim().length === 0) continue;
    recentEvents.push(line);
  }
  const clippedEvents = recentEvents.slice(-RECENT_EVENT_MAX_LINES);

  const todoMd =
    typeof source.todoMd === "string" && source.todoMd.trim().length > 0
      ? source.todoMd
      : undefined;

  return {
    goal: typeof source.goal === "string" ? source.goal.trim() : "",
    workspaceRoot: typeof source.workspaceRoot === "string" ? source.workspaceRoot : "",
    memoryDigest,
    skillsDigest,
    recentEvents: clippedEvents,
    ...(todoMd !== undefined ? { todoMd } : {}),
  };
}
