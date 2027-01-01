/**
 * SelfImpulse OS — tools/home/goals
 *
 * goal_create (supplement: notify), goal_checkin_log (notify) and
 * goal_list (free). Product law hard-wired into the data model: check-ins
 * are GENTLE (`GoalCheckIn.gentle: true` is pinned by the zod schema) —
 * the tools never nag, never compute streaks, never editorialise; they
 * record what the user said and surface it on request.
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zGoalStatus, type Goal } from "@/main/os/schemas/home";
import { zId } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import { goalsOf, guarded, nameMatches, nowIso, previewOf, toolError, writeAudit } from "./support";

/* ---------------------------------------------------------------- */
/* goal_create                                                       */
/* ---------------------------------------------------------------- */

/** Input accepted by goal_create. */
const goalCreateInput = z
  .object({
    title: z.string().min(1).max(300),
    /** Free-form target ("10k under 55:00"). */
    target: z.string().min(1).max(300).optional(),
    /** Free-form horizon ("by summer"). */
    by: z.string().min(1).max(120).optional(),
    /** Check-in interval in days (default 7). */
    cadenceDays: z.number().int().min(1).max(365).optional(),
    /** Check-ins off entirely when false (default true). */
    checkInsEnabled: z.boolean().optional(),
  })
  .passthrough();

/** Args type for goal_create. */
export type GoalCreateArgs = z.infer<typeof goalCreateInput>;

/**
 * goal_create — record a personal goal with a gentle, opt-in check-in
 * cadence. `gentle: true` is not settable from args: it is a product law,
 * pinned by the schema.
 */
export const goalCreate: ToolDef<GoalCreateArgs> = {
  name: "goal_create",
  title: "Record a goal",
  description:
    "Record a personal goal with an optional target and horizon, plus a gentle check-in cadence you can " +
    "switch off — no streaks, no nagging.",
  space: "home",
  level: "notify",
  reversible: true,
  input: goalCreateInput,
  preview(args) {
    return previewOf(`Record a goal: ${args.title}`, {
      amountOrCount: args.by ? `by ${args.by}` : null,
      dataDestination: "goals (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const goal: Goal = {
        id: newId.goalId(),
        userId: tctx.ctx.userId,
        space: "home",
        title: args.title,
        target: args.target ?? null,
        by: args.by ?? null,
        checkIn: {
          enabled: args.checkInsEnabled ?? true,
          cadenceDays: args.cadenceDays ?? 7,
          gentle: true,
        },
        progressLog: [],
        status: "active",
        createdAt: nowIso(),
      };
      await goalsOf(tctx.store).put(goal);
      await writeAudit(tctx, "goal.create", goal.id);
      return {
        ok: true,
        summary: `Goal saved — ${goal.title}${goal.by ? `, ${goal.by}` : ""}. Gentle check-ins every ${goal.checkIn.cadenceDays} days; you can pause them anytime.`,
        data: { goalId: goal.id, title: goal.title, checkIn: goal.checkIn },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* goal_checkin_log                                                  */
/* ---------------------------------------------------------------- */

/** Input accepted by goal_checkin_log. */
const goalCheckInInput = z
  .object({
    goalId: zId.optional(),
    /** Title fragment to find the goal by. */
    title: z.string().min(1).max(300).optional(),
    /** What actually happened, in the user's words. */
    note: z.string().min(1).max(2000),
    at: z.string().min(1).optional(),
  })
  .passthrough();

/** Args type for goal_checkin_log. */
export type GoalCheckInArgs = z.infer<typeof goalCheckInInput>;

/**
 * goal_checkin_log — append a progress note to a goal. The note is kept as
 * the user said it; no scoring, no streaks, no judgement.
 */
export const goalCheckInLog: ToolDef<GoalCheckInArgs> = {
  name: "goal_checkin_log",
  title: "Log a goal check-in",
  description: "Append a progress note to a goal — your words, kept as-is.",
  space: "home",
  level: "notify",
  reversible: true,
  input: goalCheckInInput,
  preview(args) {
    return previewOf(`Log a check-in on ${args.title ?? "a goal"}`, {
      dataDestination: "goals (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const all = await goalsOf(tctx.store).all();
      const goal = args.goalId
        ? all.find((row) => row.id === args.goalId) ?? null
        : args.title
          ? all.find((row) => nameMatches(row.title, args.title)) ?? null
          : null;
      if (goal === null) {
        return toolError("not_found", "no goal matches that id or title", { tool: "goal_checkin_log" });
      }
      const at = args.at ?? nowIso();
      const updated = await goalsOf(tctx.store).update(goal.id, (row) => ({
        ...row,
        progressLog: [...row.progressLog, { at, note: args.note }],
      }));
      await writeAudit(tctx, "goal.checkin_log", goal.id);
      return {
        ok: true,
        summary: `Check-in logged on "${goal.title}" (${(updated?.progressLog.length ?? 1) - 1} before this one)`,
        data: { goalId: goal.id, title: goal.title, at, entries: updated?.progressLog.length ?? 1 },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* goal_list                                                         */
/* ---------------------------------------------------------------- */

/** Input accepted by goal_list. */
const goalListInput = z
  .object({
    status: zGoalStatus.optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .passthrough();

/** Args type for goal_list. */
export type GoalListArgs = z.infer<typeof goalListInput>;

/** goal_list — the goals on record, with check-in state, no judgement. */
export const goalList: ToolDef<GoalListArgs> = {
  name: "goal_list",
  title: "List goals",
  description: "List your goals with their status and when they were last checked in on.",
  space: "home",
  level: "free",
  reversible: true,
  input: goalListInput,
  preview(args) {
    return previewOf(`List goals${args.status ? ` (${args.status})` : ""}`, { dataDestination: "goals (this space only)" });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const rows = await goalsOf(tctx.store).find({ orderBy: { field: "createdAt", order: "desc" }, limit: 200 });
      const goals = rows
        .filter((row) => (args.status ? row.status === args.status : true))
        .slice(0, args.limit ?? 50)
        .map((row) => ({
          id: row.id,
          title: row.title,
          target: row.target,
          by: row.by,
          status: row.status,
          checkIn: row.checkIn,
          checkIns: row.progressLog.length,
          lastCheckIn: row.progressLog.length > 0 ? row.progressLog[row.progressLog.length - 1].at : null,
        }));
      const active = goals.filter((goal) => goal.status === "active").length;
      return {
        ok: true,
        summary: `${goals.length} goal${goals.length === 1 ? "" : "s"} on record (${active} active)`,
        data: { goals, count: goals.length, active },
      };
    });
  },
};

/** All goal-domain tools (see tools/home/index.ts for the barrel). */
export const GOAL_TOOLS: readonly ToolDef[] = [goalCreate, goalCheckInLog, goalList];
