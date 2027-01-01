/**
 * SelfImpulse OS — tools/home/brief
 *
 * daily_brief_compose (supplement: free) — the one proactive product
 * surface Home is allowed by default: a daily summary of appointments, bills,
 * birthdays and reminders (plan §3.7). The composer READS five tables
 * (reminders, people, bills, goals, calendar events) and returns composed
 * sections; it writes nothing, keeps quiet-hours-respecting reminders at
 * their gentle wording, and never invents items that are not on record.
 */

import { z } from "zod";
import { zIso } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import { guarded, nowIso, openEnv, plusDays, previewOf } from "./support";
import { billsOf, calendarOf, goalsOf, peopleOf, remindersOf } from "./support";

/** Input accepted by daily_brief_compose. */
const briefInput = z
  .object({
    /** Compose around this instant (default: now). */
    at: zIso.optional(),
    /** Max items per section (default 5). */
    maxItems: z.number().int().min(1).max(20).optional(),
  })
  .passthrough();

/** Args type for daily_brief_compose. */
export type BriefArgs = z.infer<typeof briefInput>;

/** Next occurrence (ISO) of a `YYYY-MM-DD` anniversary within a horizon. */
function nextOccurrence(day: string, from: Date, horizonDays: number): Date | null {
  const month = Number.parseInt(day.slice(5, 7), 10) - 1;
  const dom = Number.parseInt(day.slice(8, 10), 10);
  if (!Number.isFinite(month) || !Number.isFinite(dom)) return null;
  const candidates = [0, 1].map((yearShift) => new Date(Date.UTC(from.getUTCFullYear() + yearShift, month, dom, 9)));
  const horizon = plusDays(from.toISOString(), horizonDays);
  const hit = candidates.find((candidate) => candidate >= from && candidate.toISOString() <= horizon);
  return hit ?? null;
}

/**
 * daily_brief_compose — assemble the day's brief from five tables: due
 * reminders, upcoming birthdays and important dates, bills inside the money
 * window, goals with a check-in due and today's calendar events. Read-only
 * and content-blind in summary; the full text returns in data.
 */
export const dailyBriefCompose: ToolDef<BriefArgs> = {
  name: "daily_brief_compose",
  title: "Compose the daily brief",
  description:
    "Compose today's brief — reminders due, birthdays and important dates, bills, goal check-ins and " +
    "today's events — from what is actually on record. Reads only; nothing is scheduled or sent.",
  space: "home",
  level: "free",
  reversible: true,
  input: briefInput,
  preview() {
    return previewOf("Compose today's brief", { dataDestination: "reply only — nothing is written" });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const at = args.at ?? nowIso();
      const from = new Date(at);
      const maxItems = args.maxItems ?? 5;
      const reminderHorizon = plusDays(at, 7);
      const billHorizon = plusDays(at, 10);

      // Reminders due within a week (not done).
      const reminderRows = await remindersOf(tctx.store).find({ orderBy: { field: "dueAt", order: "asc" }, limit: 500 });
      const reminders = reminderRows
        .filter((row) => row.doneAt === null && row.dueAt <= reminderHorizon)
        .slice(0, maxItems)
        .map((row) => {
          const label = openEnv(row.labelEnc).split("\n")[0] ?? row.labelBlind;
          return `- ${label} — ${row.dueAt < at ? "due" : "coming up"} (${row.dueAt.slice(0, 10)})`;
        });

      // Birthdays and important dates inside two weeks.
      const people = await peopleOf(tctx.store).all();
      const dates: string[] = [];
      for (const person of people) {
        for (const important of [person.birthday ? { label: "Birthday", date: person.birthday } : null, ...person.importantDates]) {
          if (important === null) continue;
          const hit = nextOccurrence(important.date, from, 14);
          if (hit !== null) {
            dates.push(`- ${person.name}: ${important.label} on ${important.date.slice(5)} (${hit.toISOString().slice(0, 10)})`);
          }
        }
      }

      // Open bills inside the money window (overdue always first-class).
      const billRows = await billsOf(tctx.store).find({ orderBy: { field: "dueAt", order: "asc" }, limit: 500 });
      const bills = billRows
        .filter((row) => row.status === "overdue" || (row.status !== "paid" && row.dueAt <= billHorizon))
        .slice(0, maxItems)
        .map((row) => `- ${row.name} — ${row.amount.currency} ${row.amount.value} (${row.status === "overdue" ? "overdue" : `due ${row.dueAt.slice(0, 10)}`})`);

      // Goals with a check-in window that has elapsed.
      const goalRows = await goalsOf(tctx.store).find({ where: { status: "active" }, limit: 200 });
      const goals = goalRows
        .filter((row) => row.checkIn.enabled)
        .filter((row) => {
          const last = row.progressLog.length > 0 ? Date.parse(row.progressLog[row.progressLog.length - 1].at) : 0;
          return Date.now() - last > row.checkIn.cadenceDays * 86_400_000;
        })
        .slice(0, maxItems)
        .map((row) => `- ${row.title} — check-in due (gentle; ignore freely)`);

      // Today's calendar events.
      const todayEnd = plusDays(at, 1);
      const eventRows = await calendarOf(tctx.store).find({ orderBy: { field: "at", order: "asc" }, limit: 500 });
      const events = eventRows
        .filter((row) => row.at >= at && row.at <= todayEnd)
        .slice(0, maxItems)
        .map((row) => `- ${row.title} — ${row.at.slice(11, 16)}${row.location ? `, ${row.location}` : ""}`);

      const sections: string[] = [];
      if (events.length > 0) sections.push(`Today:\n${events.join("\n")}`);
      if (reminders.length > 0) sections.push(`Reminders:\n${reminders.join("\n")}`);
      if (dates.length > 0) sections.push(`Dates:\n${dates.join("\n")}`);
      if (bills.length > 0) sections.push(`Money:\n${bills.join("\n")}`);
      if (goals.length > 0) sections.push(`Goals (gentle):\n${goals.join("\n")}`);
      const brief = sections.length > 0 ? sections.join("\n\n") : "Nothing needs you today. That's allowed too.";

      return {
        ok: true,
        summary:
          `Daily brief — ${reminders.length} reminder(s), ${dates.length} date(s), ${bills.length} bill(s), ` +
          `${goals.length} goal check-in(s), ${events.length} event(s)`,
        data: {
          brief,
          at,
          counts: {
            reminders: reminders.length,
            dates: dates.length,
            bills: bills.length,
            goals: goals.length,
            events: events.length,
          },
        },
      };
    });
  },
};

/** All brief-domain tools (see tools/home/index.ts for the barrel). */
export const BRIEF_TOOLS: readonly ToolDef[] = [dailyBriefCompose];
