/**
 * SelfImpulse OS — tools/home/reminders
 *
 * reminder_create (seed row: notify) and reminder_list (supplement: free).
 * A reminder keeps TWO labels: `labelBlind` — the content-blind string a
 * locked surface may render ("Personal reminder", never content) — and
 * `labelEnc` — the sealed full label opened only inside the unlocked Home
 * space. The create tool also corrects a same-label reminder in place when
 * the user's new date clashes with a stored one ("I had the date wrong.
 * It's the 14th."), and the list tool surfaces the next window of nudges.
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zReminderRecurrence, type Reminder } from "@/main/os/schemas/home";
import { zIso } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import {
  dayWord,
  dueWord,
  guarded,
  nowIso,
  openEnv,
  plusDays,
  previewOf,
  remindersOf,
  seal,
  writeAudit,
} from "./support";

/** Input accepted by reminder_create (sim planner sends title/note/due). */
const reminderCreateInput = z
  .object({
    /** Preferred label (the task-spec shape). */
    label: z.string().min(1).max(300).optional(),
    /** Label alias the sim brain plans with. */
    title: z.string().min(1).max(300).optional(),
    /** Extra context folded into the sealed label. */
    note: z.string().max(4000).optional(),
    /** Due instant (sim planner alias). */
    due: zIso.nullish(),
    /** Due instant (canonical name). */
    dueAt: zIso.nullish(),
    recurrence: zReminderRecurrence.nullish(),
    /** Skip firing inside quiet hours (default true). */
    quietHoursRespect: z.boolean().optional(),
  })
  .passthrough();

/** Args type for reminder_create. */
export type ReminderCreateArgs = z.infer<typeof reminderCreateInput>;

/**
 * reminder_create — set a private reminder. Stores a content-blind lock-screen
 * label plus the sealed full label; when an existing un-done reminder with the
 * same label is present, the new date corrects it in place and the result
 * carries `correctedTo` so the reply can say what was fixed.
 */
export const reminderCreate: ToolDef<ReminderCreateArgs> = {
  name: "reminder_create",
  title: "Create a reminder",
  description:
    "Set a private one-off or recurring reminder. Undated reminders park for tomorrow morning. " +
    "If the same reminder already exists, the new date corrects it instead of duplicating it.",
  space: "home",
  level: "notify",
  reversible: true,
  input: reminderCreateInput,
  preview(args) {
    const label = args.label ?? args.title ?? "Personal reminder";
    const due = args.dueAt ?? args.due ?? null;
    return previewOf(`Set a reminder: ${label}`, {
      amountOrCount: due ? `due ${dueWord(due)}` : "due tomorrow morning",
      dataDestination: "reminders (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const label = (args.label ?? args.title ?? "Personal reminder").trim() || "Personal reminder";
      const dueAt = args.dueAt ?? args.due ?? plusDays(nowIso(), 1);
      const sealedLabel = args.note ? `${label}\n${args.note}` : label;

      // Same-label live reminder? Correct its date in place instead of duplicating.
      const existing = await remindersOf(tctx.store).all();
      const clash = existing.find(
        (row) => row.doneAt === null && openEnv(row.labelEnc).split("\n")[0]?.trim().toLowerCase() === label.toLowerCase(),
      );

      if (clash) {
        const corrected = await remindersOf(tctx.store).update(clash.id, (row) => ({
          ...row,
          labelEnc: seal(sealedLabel),
          dueAt,
          recurrence: args.recurrence ?? row.recurrence,
        }));
        await writeAudit(tctx, "reminder.correct", clash.id);
        return {
          ok: true,
          summary: `Reminder corrected — ${label} now ${dueWord(dueAt)}`,
          data: {
            reminderId: clash.id,
            dueAt,
            recurrence: args.recurrence ?? clash.recurrence,
            correctedTo: dayWord(dueAt),
            labelBlind: clash.labelBlind,
            updated: corrected !== null,
          },
        };
      }

      const reminder: Reminder = {
        id: newId.reminderId(),
        userId: tctx.ctx.userId,
        space: "home",
        labelBlind: "Personal reminder",
        labelEnc: seal(sealedLabel),
        dueAt,
        recurrence: args.recurrence ?? null,
        quietHoursRespect: args.quietHoursRespect ?? true,
        doneAt: null,
        createdAt: nowIso(),
      };
      await remindersOf(tctx.store).put(reminder);
      await writeAudit(tctx, "reminder.create", reminder.id);
      return {
        ok: true,
        summary: `Reminder set — ${label}, ${dueWord(dueAt)}`,
        data: {
          reminderId: reminder.id,
          dueAt,
          recurrence: reminder.recurrence,
          correctedTo: null,
          labelBlind: reminder.labelBlind,
        },
      };
    });
  },
};

/** Input accepted by reminder_list. */
const reminderListInput = z
  .object({
    /** Window to list (default 14 days). */
    withinDays: z.number().int().min(1).max(365).optional(),
    includeDone: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .passthrough();

/** Args type for reminder_list. */
export type ReminderListArgs = z.infer<typeof reminderListInput>;

/**
 * reminder_list — the coming window of nudges, soonest first, with the sealed
 * labels opened (in-space only). Count-only summary keeps the run timeline
 * content-blind.
 */
export const reminderList: ToolDef<ReminderListArgs> = {
  name: "reminder_list",
  title: "List reminders",
  description: "List the reminders due in the next days, soonest first, including overdue ones.",
  space: "home",
  level: "free",
  reversible: true,
  input: reminderListInput,
  preview(args) {
    return previewOf(`Read reminders due in the next ${args.withinDays ?? 14} days`, {
      dataDestination: "reminders (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const withinDays = args.withinDays ?? 14;
      const includeDone = args.includeDone ?? false;
      const limit = args.limit ?? 25;
      const rows = await remindersOf(tctx.store).find({ orderBy: { field: "dueAt", order: "asc" }, limit: 200 });
      const horizon = plusDays(nowIso(), withinDays);
      const visible = rows
        .filter((row) => (includeDone || row.doneAt === null) && row.dueAt <= horizon)
        .slice(0, limit)
        .map((row) => ({
          id: row.id,
          label: openEnv(row.labelEnc).split("\n")[0] ?? row.labelBlind,
          note: openEnv(row.labelEnc).split("\n").slice(1).join("\n") || null,
          dueAt: row.dueAt,
          due: dueWord(row.dueAt),
          recurrence: row.recurrence,
          done: row.doneAt !== null,
        }));
      return {
        ok: true,
        summary: `${visible.length} reminder${visible.length === 1 ? "" : "s"} in the next ${withinDays} days`,
        data: { reminders: visible, count: visible.length, withinDays },
      };
    });
  },
};

/** All reminder-domain tools (see tools/home/index.ts for the barrel). */
export const REMINDER_TOOLS: readonly ToolDef[] = [reminderCreate, reminderList];
