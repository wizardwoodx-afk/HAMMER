"use client";

/* ============================================================================
   AUTOMATIONS · Background routines
   ----------------------------------------------------------------------------
   The autonomous engine's own routines: a name, an objective, and a fixed
   interval in minutes. Every read and write goes through the real bridge
   (autonomousListRoutines / autonomousScheduleRoutine / autonomousCancelRoutine).
   Nothing is optimistic: the list is re-read after a create or cancel, and a
   failed call keeps the form open and says why.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { InlineActivity } from "@/components/loaders";
import { Clock, Plus, RefreshCw, Trash2 } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";

export interface AutonomousRoutineView {
  id: string;
  name: string;
  taskObjective: string;
  intervalMinutes: number;
  cronOrInterval?: string;
  enabled: boolean;
  lastRun?: string;
  nextRun?: string;
}

const FIELD_CLASS =
  "h-9 w-full rounded-[var(--shape-control)] border border-border bg-background/60 px-3 text-[length:var(--t-13)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring/40";

const LABEL_CLASS = "mb-1 block text-[length:var(--t-11)] font-medium text-foreground/80";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The bridge answers with unknown[]; keep only rows that carry a real id and name. */
function normalizeRoutines(raw: unknown[]): AutonomousRoutineView[] {
  const rows: AutonomousRoutineView[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== "string" || !item.id) continue;
    if (typeof item.name !== "string" || !item.name) continue;
    const minutes = typeof item.intervalMinutes === "number" && Number.isFinite(item.intervalMinutes)
      ? item.intervalMinutes
      : 0;
    rows.push({
      id: item.id,
      name: item.name,
      taskObjective: typeof item.taskObjective === "string" ? item.taskObjective : "",
      intervalMinutes: minutes,
      cronOrInterval: typeof item.cronOrInterval === "string" ? item.cronOrInterval : undefined,
      enabled: item.enabled !== false,
      lastRun: typeof item.lastRun === "string" ? item.lastRun : undefined,
      nextRun: typeof item.nextRun === "string" ? item.nextRun : undefined,
    });
  }
  return rows;
}

function intervalWords(minutes: number, fallback?: string): string {
  if (minutes > 0) {
    if (minutes % 60 === 0 && minutes >= 60) {
      const hours = minutes / 60;
      return `Every ${hours} ${hours === 1 ? "hour" : "hours"}`;
    }
    return `Every ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  return fallback ? `On ${fallback}` : "No interval set";
}

function runWords(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  return at.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

function formErrorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function AutonomousRoutinesPanel() {
  const [routines, setRoutines] = useState<AutonomousRoutineView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const api = window.selfimpulse;
    if (!api || typeof api.autonomousListRoutines !== "function") {
      setUnavailable(true);
      setRoutines(null);
      setLoadError(null);
      return;
    }
    setUnavailable(false);
    setLoadError(null);
    try {
      const raw = await api.autonomousListRoutines();
      if (!mounted.current) return;
      setRoutines(normalizeRoutines(Array.isArray(raw) ? raw : []));
    } catch (err) {
      if (!mounted.current) return;
      setRoutines(null);
      setLoadError(formErrorText(err, "The autonomous engine did not answer."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async () => {
    const cleanName = name.trim();
    const cleanObjective = objective.trim();
    const interval = Number(minutes);
    if (!cleanName) {
      setFormError("Give the routine a name.");
      return;
    }
    if (!cleanObjective) {
      setFormError("Describe what the routine should do on each run.");
      return;
    }
    if (!Number.isFinite(interval) || interval <= 0 || !Number.isInteger(interval)) {
      setFormError("Interval must be a whole number of minutes greater than zero.");
      return;
    }
    if (interval > 60 * 24 * 365) {
      setFormError("Interval cannot be longer than a year.");
      return;
    }
    const api = window.selfimpulse;
    if (!api || typeof api.autonomousScheduleRoutine !== "function") {
      setUnavailable(true);
      setFormError("The autonomous routine bridge is unavailable in this window.");
      return;
    }
    setFormError(null);
    setSubmitting(true);
    try {
      await api.autonomousScheduleRoutine({
        name: cleanName,
        taskObjective: cleanObjective,
        intervalMinutes: interval,
      });
      toast.success(`Scheduled "${cleanName}"`, { description: `Runs every ${interval} minutes.` });
      setName("");
      setObjective("");
      setMinutes("60");
      setFormOpen(false);
      await load();
    } catch (err) {
      const message = formErrorText(err, "the autonomous engine did not answer");
      if (mounted.current) setFormError(message);
      toast.error("Could not schedule the routine", { description: message });
    } finally {
      if (mounted.current) setSubmitting(false);
    }
  };

  const cancel = async (routine: AutonomousRoutineView) => {
    const api = window.selfimpulse;
    if (!api || typeof api.autonomousCancelRoutine !== "function") {
      setUnavailable(true);
      return;
    }
    setCancellingId(routine.id);
    try {
      const cancelled = await api.autonomousCancelRoutine(routine.id);
      if (cancelled) {
        toast.success(`Cancelled "${routine.name}"`);
      } else {
        toast.error("Routine was not found", { description: "The list may be out of date." });
      }
      await load();
    } catch (err) {
      toast.error("Could not cancel the routine", {
        description: formErrorText(err, "the autonomous engine did not answer"),
      });
    } finally {
      if (mounted.current) setCancellingId(null);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    await load();
    if (mounted.current) setRefreshing(false);
  };

  return (
    <section aria-labelledby="autonomous-routines" className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="autonomous-routines" className="font-serif text-[length:var(--t-18)] text-foreground">
            Background routines
          </h2>
          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            Autonomous routines run on a fixed interval in the background, without a chat open.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={() => void refresh()} disabled={refreshing || unavailable}>
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden />
            {refreshing ? "Refreshing" : "Refresh"}
          </Button>
          <Button size="sm" variant="outline" aria-expanded={formOpen} onClick={() => setFormOpen((open) => !open)}>
            <Plus className="size-3.5" aria-hidden />
            New routine
          </Button>
        </div>
      </div>

      {formOpen && (
        <form
          aria-label="New autonomous routine"
          className="mt-4 space-y-3 rounded-xl border border-border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-wrap gap-3">
            <div className="min-w-52 flex-1">
              <label htmlFor="autonomous-routine-name" className={LABEL_CLASS}>
                Name
              </label>
              <input
                id="autonomous-routine-name"
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Nightly backup check"
                className={FIELD_CLASS}
              />
            </div>
            <div className="w-40 shrink-0">
              <label htmlFor="autonomous-routine-interval" className={LABEL_CLASS}>
                Every (minutes)
              </label>
              <input
                id="autonomous-routine-interval"
                type="number"
                min={1}
                step={1}
                value={minutes}
                onChange={(event) => setMinutes(event.target.value)}
                className={cn(FIELD_CLASS, "tabular-nums")}
              />
            </div>
          </div>
          <div>
            <label htmlFor="autonomous-routine-objective" className={LABEL_CLASS}>
              Objective
            </label>
            <textarea
              id="autonomous-routine-objective"
              rows={2}
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              placeholder="Review the Desk for anything overdue and leave a summary for me."
              className={cn(FIELD_CLASS, "h-auto resize-y py-2 leading-relaxed")}
            />
          </div>
          {formError && (
            <p role="alert" className="text-[length:var(--t-12)] text-destructive">
              {formError}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              type="button"
              disabled={submitting}
              onClick={() => {
                setFormOpen(false);
                setFormError(null);
              }}
            >
              Close
            </Button>
            <Button size="sm" type="submit" disabled={submitting}>
              {submitting ? "Scheduling" : "Schedule routine"}
            </Button>
          </div>
        </form>
      )}

      <div className="mt-4">
        {unavailable ? (
          <p className="rounded-xl border border-border bg-card px-3.5 py-3 text-[length:var(--t-13)] text-muted-foreground">
            Background routines are unavailable in this window.
          </p>
        ) : loadError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5"
          >
            <span className="text-[length:var(--t-12)] font-medium text-destructive">unavailable</span>
            <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-destructive">
              Could not read background routines: {loadError}
            </span>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        ) : routines === null ? (
          <InlineActivity label="Reading background routines" />
        ) : routines.length === 0 ? (
          <p className="text-[length:var(--t-14)] leading-relaxed text-muted-foreground">
            No background routines yet. Create one above to have the agent work on an objective every few minutes.
          </p>
        ) : (
          <ul aria-label="Background routines" className="divide-y divide-border/60">
            {routines.map((routine) => (
              <li key={routine.id} className="flex items-start gap-3 py-3">
                <span
                  aria-hidden
                  className="mt-1 h-8 w-1 shrink-0 rounded-full"
                  style={{ background: routine.enabled ? "var(--success)" : "var(--border)" }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p
                      className={cn(
                        "truncate text-[length:var(--t-14)] font-medium",
                        routine.enabled ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {routine.name}
                    </p>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[length:var(--t-11)] font-medium",
                        routine.enabled
                          ? "bg-success/10 text-success"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {routine.enabled ? "On" : "Paused"}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[length:var(--t-12)] text-muted-foreground">
                      <Clock className="size-3" aria-hidden />
                      {intervalWords(routine.intervalMinutes, routine.cronOrInterval)}
                    </span>
                  </div>
                  <p
                    title={routine.taskObjective}
                    className="mt-0.5 line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground"
                  >
                    {routine.taskObjective || "No objective recorded."}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[length:var(--t-11)] text-muted-foreground">
                    <span>
                      {routine.nextRun ? `Next run ${runWords(routine.nextRun)}` : "No next run scheduled"}
                    </span>
                    <span>
                      {routine.lastRun ? `Last ran ${timeAgo(routine.lastRun)}` : "Has not run yet"}
                    </span>
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={`Cancel routine ${routine.name}`}
                  disabled={cancellingId === routine.id}
                  onClick={() => void cancel(routine)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  <span className="sr-only">Cancel</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
