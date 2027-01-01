/**
 * Graceful degradation — the routing ladder of the Context Economics
 * Governor (Spec §5.5 U5: "the executor picks cheaper paths as budget
 * depletes — graceful degradation, not hard failure").
 *
 * PHILOSOPHY (why a ladder instead of a kill switch):
 * A run that has burned 75% of its budget still has 25% of its value left.
 * Killing it wastes the spend; letting it run unchanged wastes the REMAINING
 * budget at big-model prices. The ladder walks the cost/quality frontier
 * DOWN one rung at a time, each rung trading quality the user can afford to
 * lose:
 *
 * - **L1 (75%)** — the "judgment-light" tasks go small: summarize, extract,
 *   grade, reflect. These are exactly the default-small tasks of Spec §4.1's
 *   routing posture; big-model versions of them are a luxury, not a need.
 *   Planning, critique, reasoning and synthesis stay big — the run keeps its
 *   intelligence where it matters.
 * - **L2 (90%)** — additionally, planning is forced small AND deep planning
 *   (draft→critique→revise) is disabled: the planner emits fast one-call
 *   plans only. The degraded marker is surfaced to the planner through the
 *   `PlanningDepthPort` ("fast") and the `degraded` field on rewritten
 *   rules; the planner reads the marker and skips its critique pass.
 * - **L3 (100%)** — pause + notify (governor.ts). Not a routing state: the
 *   run stops with a user-facing explanation (Spec §4.1: never silent).
 *
 * `degradedRouting` is a PURE function: it never mutates the input table
 * and never reads the environment — same table + level → same output, so
 * degradation decisions replay deterministically (Spec §5.3).
 */

import { assertNever } from "../shared/errors";
import type { ModelTask, RoutingRule } from "../shared/gateway";
import type { DegradationLevel, DegradationStep } from "./types";

// ---------------------------------------------------------------------------
// Degraded task sets
// ---------------------------------------------------------------------------

/**
 * Tasks forced to the small model class at L1 — the judgment-light set
 * (Spec §4.1 default posture: "small model for summarization, extraction,
 * check grading, and compaction"; `reflect` is grading-shaped).
 */
export const DEGRADED_TASKS_L1: readonly ModelTask[] = ["summarize", "extract", "grade", "reflect"];

/**
 * Tasks forced to small at L2 — the L1 set plus `plan` (deep planning is
 * additionally disabled via the PlanningDepthPort; the routing drop is the
 * belt to that suspenders: even a hand-rolled big-model plan call routes
 * small).
 */
export const DEGRADED_TASKS_L2: readonly ModelTask[] = [...DEGRADED_TASKS_L1, "plan"];

/** The degraded task set per level (1-based ladder). */
export const DEGRADED_TASKS_BY_LEVEL: Readonly<Record<1 | 2, readonly ModelTask[]>> = {
  1: DEGRADED_TASKS_L1,
  2: DEGRADED_TASKS_L2,
};

/**
 * The degraded-task set for a ladder level.
 *
 * @param level - Ladder level (1 or 2; L3 is a pause, not a routing state).
 * @returns The tasks that must route small at that level.
 */
export function degradedTasksForLevel(level: 1 | 2): readonly ModelTask[] {
  return DEGRADED_TASKS_BY_LEVEL[level];
}

// ---------------------------------------------------------------------------
// Degraded routing rules
// ---------------------------------------------------------------------------

/**
 * A routing rule as rewritten by the ladder. Structurally a `RoutingRule`
 * (the gateway accepts it unchanged) plus an optional `degraded` marker the
 * planner/router may surface in warnings — this is the "warning flag" of the
 * L2 plan→small forcing.
 */
export interface DegradedRoutingRule extends RoutingRule {
  /** Set on rules the ladder rewrote or synthesized; absent on untouched ones. */
  degraded?: {
    level: 1 | 2;
    /** The task this rule was forced to serve at small class. */
    forcedTask: ModelTask;
    /** Human-readable reason (lands in warnings/logs). */
    note: string;
  };
}

/** Priority headroom placed above every big-model rule (shadow margin). */
const SHADOW_PRIORITY_MARGIN = 10;

/**
 * Rewrite a routing table for a degradation level — PURE.
 *
 * Mechanics (why this is table-editing and not just deletion):
 * 1. DROP every `big` rule that specifically serves a degraded task. Those
 *    tasks must never see a big model again this run.
 * 2. GUARANTEE small coverage: for each degraded task, if a SPECIFIC small
 *    rule exists, bump its priority above every big rule (so it shadows
 *    wildcard big rules under priority-first routers); otherwise SYNTHESIZE
 *    a specific small rule cloned from the highest-priority small rule in
 *    the table (its provider/model provably serves the small class), or —
 *    table with no small rules at all — from the dropped big rule with
 *    `modelClass` rewritten (last resort, documented in the marker note).
 * 3. NEVER touch wildcard (`task: "*"`) rules: bumping a wildcard small rule
 *    above the big rules would force EVERY task small, which is L3-style
 *    behavior; leaving wildcards untouched keeps non-degraded tasks routing
 *    exactly as before. The specific small rules (bumped/synthesized)
 *    outrank the wildcards, so degraded tasks still go small under both
 *    priority-first and specificity-first routers.
 *
 * @param rules - The current routing table (not mutated).
 * @param level - Ladder level 1 or 2.
 * @returns A new rules array (input order preserved for untouched rules,
 *          synthesized rules appended); never longer than
 *          `rules.length + degradedTasks.length`.
 * @example
 * ```ts
 * gateway.setRouting(degradedRouting(gateway.routing(), 1));
 * ```
 */
export function degradedRouting(rules: readonly RoutingRule[], level: 1 | 2): DegradedRoutingRule[] {
  if (rules.length === 0) return [];
  const degradedTasks = new Set<ModelTask>(degradedTasksForLevel(level));

  // Pass 1 — split: big rules specifically serving a degraded task are dropped.
  const dropped: RoutingRule[] = [];
  const kept: RoutingRule[] = [];
  for (const rule of rules) {
    const servesDegradedTask = rule.task !== "*" && degradedTasks.has(rule.task);
    if (rule.modelClass === "big" && servesDegradedTask) {
      dropped.push(rule);
    } else {
      kept.push(rule);
    }
  }

  // Pass 2 — compute the shadow priority and the small-template to clone.
  let maxBigPriority = 0;
  for (const rule of kept) {
    if (rule.modelClass === "big" && rule.priority > maxBigPriority) maxBigPriority = rule.priority;
  }
  const shadowPriority = maxBigPriority + SHADOW_PRIORITY_MARGIN;
  const smallTemplate =
    [...kept]
      .filter((rule) => rule.modelClass === "small")
      .sort((a, b) => b.priority - a.priority || (a.provider < b.provider ? -1 : 1))[0] ??
    dropped[0] ??
    null;

  // Pass 3 — rebuild: bump specific small rules that serve degraded tasks.
  const out: DegradedRoutingRule[] = [];
  const covered = new Set<ModelTask>();
  let bumpCounter = 0;
  for (const rule of kept) {
    const isSpecificSmallForDegraded =
      rule.modelClass === "small" && rule.task !== "*" && degradedTasks.has(rule.task);
    if (!isSpecificSmallForDegraded) {
      out.push({ ...rule });
      continue;
    }
    // SAFETY: narrowed to ModelTask by the !== "*" check above.
    const task = rule.task as ModelTask;
    covered.add(task);
    if (rule.priority > maxBigPriority) {
      out.push({ ...rule }); // already shadows every big rule — leave untouched
      continue;
    }
    out.push({
      ...rule,
      priority: shadowPriority + bumpCounter,
      degraded: {
        level,
        forcedTask: task,
        note: `priority raised to force task "${task}" onto the small model class (degradation L${level})`,
      },
    });
    bumpCounter += 1;
  }

  // Pass 4 — synthesize coverage for degraded tasks with no specific small rule.
  let synthCounter = 0;
  for (const task of degradedTasksForLevel(level)) {
    if (covered.has(task)) continue;
    const template =
      smallTemplate ??
      dropped.find((rule) => rule.task === task) ??
      null;
    if (!template) continue; // nothing cloneable — the router keeps its default posture
    out.push({
      modelClass: "small",
      task,
      provider: template.provider,
      model: template.model,
      fallbacks: [...template.fallbacks],
      priority: shadowPriority + SHADOW_PRIORITY_MARGIN + synthCounter,
      degraded: {
        level,
        forcedTask: task,
        note: `synthesized small route for task "${task}" from the "${template.modelClass}" rule for ${template.provider}/${template.model} (degradation L${level})`,
      },
    });
    synthCounter += 1;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Ladder step builders (the governor applies these)
// ---------------------------------------------------------------------------

/** Budget facts a ladder step is built from. */
export interface DegradationContext {
  runId: string;
  spentUsd: number;
  maxCostUsd: number;
  spentTokens: number;
  maxTokens: number;
  /** max(costRatio, tokenRatio) — the band input that tripped this rung. */
  usageRatio: number;
}

/**
 * Build the ladder step for a level — the governor's single source of truth
 * for what each rung DOES. Applying the step is the governor's exhaustive
 * switch over `step.kind`.
 *
 * @param level - The rung being built (1, 2 or 3).
 * @param ctx - Budget facts for the reason strings and the L3 message.
 * @returns The typed ladder step.
 * @throws {Error} (assertNever) on an unknown level — programmer error.
 */
export function buildDegradationStep(level: 1 | 2 | 3, ctx: DegradationContext): DegradationStep {
  const pct = `${Math.round(ctx.usageRatio * 100)}%`;
  switch (level) {
    case 1:
      return {
        level: 1,
        kind: "route_small_only",
        tasks: DEGRADED_TASKS_L1,
        reason: `budget ${pct} consumed ($${ctx.spentUsd.toFixed(2)} of $${ctx.maxCostUsd.toFixed(2)} or ${ctx.spentTokens} of ${ctx.maxTokens} tokens) — routing ${DEGRADED_TASKS_L1.join(", ")} to small models`,
      };
    case 2:
      return {
        level: 2,
        kind: "planning_fast_depth",
        reason: `budget ${pct} consumed ($${ctx.spentUsd.toFixed(2)} of $${ctx.maxCostUsd.toFixed(2)} or ${ctx.spentTokens} of ${ctx.maxTokens} tokens) — deep planning disabled and planning forced to small models`,
      };
    case 3:
      return {
        level: 3,
        kind: "pause_and_notify",
        reason: `budget exhausted (100%: $${ctx.spentUsd.toFixed(4)} of $${ctx.maxCostUsd.toFixed(2)}, ${ctx.spentTokens} of ${ctx.maxTokens} tokens) — run paused with a user-facing explanation`,
        message: buildBudgetExceededMessage(ctx),
      };
    default:
      return assertNever(level, `Unknown degradation level ${String(level)}`);
  }
}

/**
 * The actionable L3 user message (Spec §4.1: "a run that hits its cap pauses
 * with a user-facing explanation, never silently degrades"). Names the
 * numbers, the state of the run, and the three ways forward.
 *
 * @param ctx - Budget facts at the moment of exhaustion.
 * @returns The message for `EconomicsActions.notifyUser`.
 */
export function buildBudgetExceededMessage(ctx: DegradationContext): string {
  const costPct = ctx.maxCostUsd > 0 ? Math.round((ctx.spentUsd / ctx.maxCostUsd) * 100) : 100;
  const tokenPct = ctx.maxTokens > 0 ? Math.round((ctx.spentTokens / ctx.maxTokens) * 100) : 100;
  return [
    `Run ${ctx.runId} paused: its budget is exhausted.`,
    `Spend: $${ctx.spentUsd.toFixed(4)} of $${ctx.maxCostUsd.toFixed(2)} (${costPct}%); tokens: ${ctx.spentTokens} of ${ctx.maxTokens} (${tokenPct}%).`,
    `Cheaper routing and fast planning were already applied at 75%/90%; nothing is left to degrade safely.`,
    `To continue: raise the run budget and resume, narrow the goal into a fresh run, or resume read-only.`,
    `The event log, checkpoints and any draft answer are preserved for resume or replay.`,
  ].join(" ");
}

/**
 * Human-readable name of a ladder level (dashboards, logs).
 *
 * @param level - Ladder level (0 = none).
 */
export function describeDegradationLevel(level: DegradationLevel): string {
  switch (level) {
    case 0:
      return "none (full quality)";
    case 1:
      return "L1: cheap tasks on small models";
    case 2:
      return "L2: fast planning, all routine tasks small";
    case 3:
      return "L3: paused (budget exhausted)";
    default:
      return assertNever(level, `Unknown degradation level ${String(level)}`);
  }
}
