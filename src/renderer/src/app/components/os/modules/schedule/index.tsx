"use client";

/* ============================================================================
   AUTOMATIONS
   ----------------------------------------------------------------------------
   What runs by itself on this computer. Three parts, top to bottom: the week
   ahead, each automation with its next run, and ideas that open the form
   already filled in. Everything drawn comes from listSchedules; the times are
   worked out from each schedule's own rule (./when), never made up.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { InlineActivity } from "@/components/loaders";
import {
  Boxes,
  CalendarDays,
  Mail,
  Newspaper,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  Wallet,
  type LucideIcon,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { PageBody, PageHeader, PageScroll, timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import type { ScheduleRecord } from "@shared/types";
import { AutonomousRoutinesPanel } from "./autonomous-routines-panel";
import { NewAutomationForm, type AutomationDraft } from "./new-automation-form";
import { TriggerRuntimePanel } from "./trigger-runtime-panel";
import { dayWords, nextRuns, whenWords } from "./when";

const HUES = ["var(--lumen-a)", "var(--success)", "var(--warning)", "var(--lumen-b)", "var(--chart-2)"];

const IDEAS: { icon: LucideIcon; title: string; when: string; draft: AutomationDraft }[] = [
  {
    icon: Wallet,
    title: "Chase late payments",
    when: "Mondays at 10:00",
    draft: {
      prompt: "Look at the Desk for invoices past their day. Write a polite reminder for each customer and leave the drafts for me to check. Do not send anything.",
      frequency: "weekly",
      weekday: 1,
      time: "10:00",
    },
  },
  {
    icon: CalendarDays,
    title: "Plan my day",
    when: "Weekdays at 8:00",
    draft: {
      prompt: "Tell me what matters today: anything due or late on the Desk, and what I left unfinished yesterday. Keep it to five lines.",
      frequency: "weekdays",
      time: "08:00",
    },
  },
  {
    icon: Boxes,
    title: "Check what is running low",
    when: "Fridays at 16:00",
    draft: {
      prompt: "Go through the stock on the Desk. List anything at or below its reorder level and write an order to the supplier for me to check.",
      frequency: "weekly",
      weekday: 5,
      time: "16:00",
    },
  },
  {
    icon: Newspaper,
    title: "News in my field",
    when: "Weekdays at 7:30",
    draft: {
      prompt: "Find the most important news from the last day about [your field]. Give me five short points with a link for each.",
      frequency: "weekdays",
      time: "07:30",
    },
  },
  {
    icon: Mail,
    title: "Write the weekly update",
    when: "Fridays at 17:00",
    draft: {
      prompt: "Write a short update on what was finished this week, what is late, and what comes next, ready to send to my team.",
      frequency: "weekly",
      weekday: 5,
      time: "17:00",
    },
  },
  {
    icon: ShieldCheck,
    title: "Tidy the downloads folder",
    when: "Sundays at 19:00",
    draft: {
      prompt: "Look through my Downloads folder. List large, old and duplicate files I could remove. Do not delete anything without asking.",
      frequency: "weekly",
      weekday: 0,
      time: "19:00",
    },
  },
];

export function ScheduleModule() {
  const [schedules, setSchedules] = useState<ScheduleRecord[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AutomationDraft | null>(null);
  const [draftNo, setDraftNo] = useState(0);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async () => {
    const api = window.selfimpulse;
    if (!api?.listSchedules) {
      setSchedules(null);
      setLoadError("The schedule bridge is unavailable in this window.");
      return;
    }
    setLoadError(null);
    try {
      setSchedules(await api.listSchedules());
    } catch (err) {
      /* a failed read is not "no schedules": keep it null and say why */
      setSchedules(null);
      setLoadError(err instanceof Error && err.message ? err.message : "The scheduler did not answer.");
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const act = async (work: Promise<unknown>, done: string, failed: string) => {
    try {
      await work;
      toast.success(done);
      await load();
    } catch (err) {
      toast.error(failed, { description: err instanceof Error ? err.message : "the scheduler did not answer" });
    }
  };

  const open = (next: AutomationDraft) => {
    setDraft(next);
    setDraftNo((no) => no + 1);
  };

  const rows = useMemo(() => {
    const year = new Date(now.getTime() + 366 * 86_400_000);
    return (schedules ?? [])
      .map((schedule) => ({
        schedule,
        next: schedule.enabled ? nextRuns(schedule.cron, now, year, 1)[0] : undefined,
      }))
      .sort((a, b) => (a.next?.getTime() ?? Infinity) - (b.next?.getTime() ?? Infinity));
  }, [schedules, now]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <PageScroll className="min-h-0 flex-1">
        <PageBody className="pb-10">
          <PageHeader
            title="Automations"
            subtitle="Work that runs by itself, at the times you choose. This computer has to be on."
            actions={
              <Button aria-expanded={draft !== null} onClick={() => (draft ? setDraft(null) : open({}))}>
                <Plus className="size-4" aria-hidden />
                New automation
              </Button>
            }
          />

          {draft && (
            <NewAutomationForm key={draftNo} draft={draft} onClose={() => setDraft(null)} onCreated={load} />
          )}

          {rows.some((row) => row.next) && <WeekAhead rows={rows.map((row) => row.schedule)} now={now} />}

          <section aria-label="Your automations" className="mt-6">
            {loadError ? (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5"
              >
                <span className="text-[length:var(--t-12)] font-medium text-destructive">unavailable</span>
                <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-destructive">
                  Could not read the scheduled runs: {loadError}
                </span>
                <Button size="sm" variant="outline" onClick={() => void load()}>
                  Retry
                </Button>
              </div>
            ) : schedules === null ? (
              <InlineActivity label="Reading schedules" />
            ) : schedules.length === 0 ? (
              <p className="text-[length:var(--t-14)] leading-relaxed text-muted-foreground">
                Nothing is scheduled yet. Start from an idea below, or ask in any chat:{" "}
                <span className="text-foreground">“remind me in 10 minutes to call Sam”</span>.
              </p>
            ) : (
              <ul className="divide-y divide-border/60">
                {rows.map(({ schedule, next }) => {
                  const words = schedule.oneShot ? "Once" : whenWords(schedule.cron);
                  const finished = !schedule.enabled && schedule.oneShot && schedule.lastRunAt;
                  return (
                    <li key={schedule.id} className="flex items-center gap-3 py-3">
                      <span
                        aria-hidden
                        className="h-8 w-1 shrink-0 rounded-full"
                        style={{ background: schedule.enabled ? hueOf(schedule, schedules) : "var(--border)" }}
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          title={schedule.prompt}
                          className={cn(
                            "truncate text-[length:var(--t-14)] font-medium",
                            schedule.enabled ? "text-foreground" : "text-muted-foreground",
                          )}
                        >
                          {schedule.title}
                        </p>
                        <p className="mt-0.5 truncate text-[length:var(--t-12)] text-muted-foreground">
                          {words ?? (
                            <>
                              Set by hand: <span className="font-mono">{schedule.cron}</span>
                            </>
                          )}
                          {schedule.lastRunAt ? `, last ran ${timeAgo(schedule.lastRunAt)}` : ", has not run yet"}
                        </p>
                      </div>
                      <span className="hidden shrink-0 text-right text-[length:var(--t-13)] text-foreground sm:block">
                        {next ? dayWords(next, now) : finished ? "Finished" : schedule.enabled ? "No run ahead" : "Paused"}
                      </span>
                      <span className="flex shrink-0 items-center">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Run ${schedule.title} now`}
                          onClick={() => void act(window.selfimpulse.runScheduleNow(schedule.id), `Started “${schedule.title}”`, "Could not start it")}
                        >
                          Run now
                        </Button>
                        {!finished && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="w-8 px-0 text-muted-foreground"
                            aria-label={`${schedule.enabled ? "Pause" : "Resume"} ${schedule.title}`}
                            onClick={() =>
                              void act(
                                window.selfimpulse.updateSchedule(schedule.id, { enabled: !schedule.enabled }),
                                schedule.enabled ? `Paused “${schedule.title}”` : `“${schedule.title}” is on again`,
                                "Could not change it",
                              )
                            }
                          >
                            {schedule.enabled ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                          </Button>
                        )}
                        {confirmingDelete === schedule.id ? (
                          <span
                            className="ml-1 flex items-center gap-1"
                            role="group"
                            aria-label={`Confirm deleting ${schedule.title}`}
                          >
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-8 text-[length:var(--t-12)]"
                              onClick={() => setConfirmingDelete(null)}
                            >
                              Keep
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              className="h-8 text-[length:var(--t-12)]"
                              onClick={() => {
                                setConfirmingDelete(null);
                                void act(
                                  window.selfimpulse.deleteSchedule(schedule.id),
                                  `Deleted “${schedule.title}”`,
                                  "Could not delete it",
                                );
                              }}
                            >
                              Confirm delete
                            </Button>
                          </span>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="w-8 px-0 text-muted-foreground hover:text-destructive"
                            aria-label={`Delete ${schedule.title}`}
                            onClick={() => setConfirmingDelete(schedule.id)}
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                          </Button>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <AutonomousRoutinesPanel />

          <TriggerRuntimePanel />

          <section aria-labelledby="automation-ideas" className="mt-10">
            <h2 id="automation-ideas" className="font-serif text-[length:var(--t-18)] text-foreground">
              Ideas to start from
            </h2>
            <ul className="mt-3 grid gap-x-8 sm:grid-cols-2">
              {IDEAS.map((idea) => (
                <li key={idea.title} className="border-t border-border/60">
                  <button
                    type="button"
                    onClick={() => open(idea.draft)}
                    className="group flex w-full items-start gap-3 rounded-lg py-3.5 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    <idea.icon className="mt-0.5 size-[18px] shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" strokeWidth={1.7} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="text-[length:var(--t-14)] font-medium text-foreground">{idea.title}</span>
                        <span className="shrink-0 text-[length:var(--t-12)] text-muted-foreground">{idea.when}</span>
                      </span>
                      <span className="mt-0.5 line-clamp-2 block text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                        {idea.draft.prompt}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </PageBody>
      </PageScroll>
    </div>
  );
}

/** An automation keeps its colour wherever it is drawn on this page. */
function hueOf(schedule: ScheduleRecord, all: readonly ScheduleRecord[]): string {
  const place = [...all].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).findIndex((other) => other.id === schedule.id);
  return HUES[place % HUES.length]!;
}

/* ——— the next seven days: one column a day, morning at the top ——— */

function WeekAhead({ rows, now }: { rows: ScheduleRecord[]; now: Date }) {
  const days = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 23, 59);
        const runs = rows
          .filter((row) => row.enabled)
          .flatMap((row) => {
            const all = nextRuns(row.cron, i === 0 ? now : new Date(start.getTime() - 1), end, row.oneShot ? 1 : 200);
            return all.map((at) => ({ row, at }));
          })
          .sort((a, b) => a.at.getTime() - b.at.getTime());
        return { start, runs };
      }),
    [rows, now],
  );
  return (
    <section aria-label="The week ahead" className="mt-6 grid grid-cols-7 overflow-hidden rounded-xl border border-border bg-card">
      {days.map(({ start, runs }, i) => (
        <div key={start.getTime()} className={cn("min-h-28 min-w-0 px-2.5 py-2.5", i > 0 && "border-l border-border/60", i === 0 && "bg-foreground/[0.04]")}>
          <p className={cn("text-[length:var(--t-12)]", i === 0 ? "font-medium text-foreground" : "text-muted-foreground")}>
            {i === 0 ? "Today" : start.toLocaleDateString(undefined, { weekday: "short" })}{" "}
            <span className="tabular-nums">{start.getDate()}</span>
          </p>
          <ul className="mt-2 space-y-1.5">
            {runs.slice(0, 3).map(({ row, at }) => (
              <li key={`${row.id}${at.getTime()}`} title={`${row.title}, ${dayWords(at, now)}`} className="flex min-w-0 gap-1.5">
                <span aria-hidden className="mt-[3px] h-2.5 w-1 shrink-0 rounded-full" style={{ background: hueOf(row, rows) }} />
                <span className="min-w-0 text-[length:var(--t-11)] leading-[1.35]">
                  <span className="block text-muted-foreground">
                    {at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                  </span>
                  <span className="line-clamp-2 text-foreground">{row.title}</span>
                </span>
              </li>
            ))}
          </ul>
          {runs.length > 3 && <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">{runs.length - 3} more</p>}
        </div>
      ))}
    </section>
  );
}

export default ScheduleModule;
