/**
 * SelfImpulse OS — tools/desk/board
 *
 * The task board cluster: create/update the agent loop's own TaskRecords
 * (`tasks` shared table), read the board back, and drop checkpoint notes
 * (`checkpoints` shared table) so long tasks pause/resume without losing
 * progress. Summaries always reference the task id (content-blind audit rows
 * carry ids, never goals).
 */

import { osConfig } from "@/main/os/kernel/config";
import { newId } from "@/main/os/kernel/ids";
import type { CheckpointRecord, TaskRecord, TaskStatus } from "@/main/os/schemas/shared";
import { z } from "zod";
import { zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk, pickStr, sealDesk } from "./support";

/* ---------------------------------------------------------------- */
/* task_board_update                                                  */
/* ---------------------------------------------------------------- */

const TaskBoardUpdateInput = z
  .object({
    /** Planner spelling: what to do with the board row ('add' | 'update'). */
    action: z.string().min(1).optional(),
    /** Planner spelling for the goal text. */
    title: z.string().min(1).optional(),
    /** Canonical goal text (takes precedence over title). */
    goal: z.string().min(1).optional(),
    /** Optional ISO due date — the planner may pass null when none was said. */
    due: z.string().nullable().optional(),
    /** Planner priority hint ('low' | 'normal' | 'high'). */
    priority: z.string().min(1).optional(),
    /** Board status: queued | running | done. */
    status: z.enum(["queued", "running", "done"]).optional(),
    /** When set, the existing task row is updated instead of created. */
    taskId: zId.optional(),
  })
  .passthrough();
type TaskBoardUpdateArgs = z.infer<typeof TaskBoardUpdateInput>;

/**
 * `task_board_update` — create-or-update one TaskRecord on the Desk board.
 * Level `notify` (seed). The goal comes from `goal` or the planner's `title`;
 * status is queued/running/done; the summary always carries the task id.
 */
const taskBoardUpdate: ToolDef<TaskBoardUpdateArgs> = {
  name: "task_board_update",
  title: "Task board update",
  description:
    "Create or update a task on the Desk board (status queued/running/done). " +
    "Accepts {goal, status} or the planner shape {action, title, due, priority}.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: TaskBoardUpdateInput,
  preview: (args) => ({
    headline: `Update the task board: ${args.goal ?? args.title ?? "new task"} → ${args.status ?? "queued"}`,
    recipient: null,
    amountOrCount: "1 task",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("task_board_update", async () => {
      const tasks = tctx.store.table<TaskRecord>("tasks");
      const now = deskNow();
      const goal = pickStr(args, "goal", "title") ?? "Untitled task";
      const status: TaskStatus = args.status ?? "queued";

      if (args.taskId !== undefined) {
        const existing = await tasks.get(args.taskId);
        if (existing === null || existing.space !== "desk") {
          return errDesk("not_found", `task '${args.taskId}' not found on the desk board`, { tool: "task_board_update" });
        }
        const updated: TaskRecord = {
          ...existing,
          goal: args.goal ?? existing.goal,
          status,
          finishedAt: status === "done" ? now : existing.finishedAt,
          startedAt: existing.startedAt ?? (status === "running" ? now : null),
        };
        await tasks.put(updated);
        return okDesk(`task ${updated.id} → ${status} (${updated.goal})`, {
          taskId: updated.id,
          status,
          created: false,
        });
      }

      const task: TaskRecord = {
        id: newId.taskId(),
        userId: tctx.ctx.userId,
        space: "desk",
        goal,
        status,
        steps: 0,
        budgetLimitUnits: osConfig().limits.maxTaskCostUnits,
        spentUnits: 0,
        startedAt: status === "queued" ? null : now,
        finishedAt: status === "done" ? now : null,
        lastErrorBlind: null,
        checkpointRef: null,
        createdAt: now,
      };
      await tasks.put(task);
      return okDesk(`task ${task.id} → ${status} (${task.goal})`, {
        taskId: task.id,
        status,
        created: true,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* task_board_read                                                    */
/* ---------------------------------------------------------------- */

const TaskBoardReadInput = z
  .object({
    status: z.enum(["queued", "running", "awaiting_approval", "done", "failed", "stopped"]).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .passthrough();
type TaskBoardReadArgs = z.infer<typeof TaskBoardReadInput>;

/**
 * `task_board_read` — read the board back (optionally by status). Level `free`
 * (read-only). Returns id/status/steps rows; goals stay out of the data
 * payload, the count summary is content-blind.
 */
const taskBoardRead: ToolDef<TaskBoardReadArgs> = {
  name: "task_board_read",
  title: "Task board read",
  description: "Read the Desk task board — all tasks or one status; ids, statuses and progress only.",
  space: "desk",
  level: "free",
  reversible: true,
  input: TaskBoardReadInput,
  preview: (args) => ({
    headline: `Read the task board${args.status !== undefined ? ` (${args.status})` : ""}`,
    recipient: null,
    amountOrCount: args.status ?? "all tasks",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("task_board_read", async () => {
      const tasks = tctx.store.table<TaskRecord>("tasks");
      const where = args.status !== undefined ? { status: args.status, space: "desk" } : { space: "desk" };
      const rows = await tasks.find({ where, orderBy: { field: "createdAt", order: "desc" }, limit: args.limit ?? 50 });
      const counts = { queued: 0, running: 0, done: 0, other: 0 } as Record<string, number>;
      for (const row of rows) {
        if (row.status === "queued" || row.status === "running" || row.status === "done") counts[row.status] += 1;
        else counts.other += 1;
      }
      return okDesk(
        `board: ${rows.length} tasks (queued ${counts.queued}, running ${counts.running}, done ${counts.done})`,
        {
          count: rows.length,
          counts,
          tasks: rows.map((row) => ({
            id: row.id,
            status: row.status,
            steps: row.steps,
            spentUnits: row.spentUnits,
            createdAt: row.createdAt,
          })),
        }
      );
    }),
};

/* ---------------------------------------------------------------- */
/* task_checkpoint_note                                               */
/* ---------------------------------------------------------------- */

const TaskCheckpointNoteInput = z
  .object({
    taskId: zId,
    note: z.string().min(1),
    stepIndex: z.number().int().min(0).optional(),
  })
  .passthrough();
type TaskCheckpointNoteArgs = z.infer<typeof TaskCheckpointNoteInput>;

/**
 * `task_checkpoint_note` — persist a sealed checkpoint for a running task and
 * link it from `TaskRecord.checkpointRef` (pause/resume support). Level
 * `notify`; the note body only ever exists sealed (`stateEnc`).
 */
const taskCheckpointNote: ToolDef<TaskCheckpointNoteArgs> = {
  name: "task_checkpoint_note",
  title: "Task checkpoint note",
  description: "Save a sealed checkpoint note on a task for pause/resume; links TaskRecord.checkpointRef.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: TaskCheckpointNoteInput,
  preview: (args) => ({
    headline: `Save a checkpoint on task ${args.taskId}`,
    recipient: null,
    amountOrCount: "1 checkpoint",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("task_checkpoint_note", async () => {
      const tasks = tctx.store.table<TaskRecord>("tasks");
      const checkpoints = tctx.store.table<CheckpointRecord>("checkpoints");
      const task = await tasks.get(args.taskId);
      if (task === null || task.space !== "desk") {
        return errDesk("not_found", `task '${args.taskId}' not found on the desk board`, {
          tool: "task_checkpoint_note",
        });
      }
      const now = deskNow();
      const checkpoint: CheckpointRecord = {
        id: newId.checkpointId(),
        taskId: task.id,
        space: "desk",
        stateEnc: sealDesk(args.note),
        stepIndex: args.stepIndex ?? task.steps,
        createdAt: now,
      };
      await checkpoints.put(checkpoint);
      await tasks.put({ ...task, checkpointRef: checkpoint.id });
      return okDesk(`checkpoint ${checkpoint.id} saved for task ${task.id} at step ${checkpoint.stepIndex}`, {
        checkpointId: checkpoint.id,
        taskId: task.id,
        stepIndex: checkpoint.stepIndex,
      });
    }),
};

/** The board cluster — exported through tools/desk/index.ts. */
export const BOARD_TOOLS: readonly ToolDef[] = [taskBoardUpdate, taskBoardRead, taskCheckpointNote];
