"use client";

/* ============================================================================
   SCHEDULE · New automation
   ----------------------------------------------------------------------------
   The manual door onto the same cron schedules chat creates: a prompt plus
   a "when" preset, mapped client-side to the 5-field cron the scheduler
   runs, and created through the real bridge
   (window.selfimpulse.createSchedule → schedule:create). Nothing here is
   optimistic — the list refreshes from the backend after the create lands,
   and a failed create keeps the draft and says why.
   ========================================================================= */

import { useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { whenWords } from "./when";

import { cn } from "@/lib/utils";

type Frequency = "once" | "daily" | "weekdays" | "weekly" | "custom";

const FREQUENCY_OPTIONS: { value: Frequency; label: string }[] = [
  { value: "once", label: "Once at" },
  { value: "daily", label: "Daily at" },
  { value: "weekdays", label: "Weekdays at" },
  { value: "weekly", label: "Weekly on" },
  { value: "custom", label: "By hand (cron)" },
];

/** cron weekday numbers: 0 = Sunday … 6 = Saturday */
const DAY_OPTIONS: { value: number; label: string }[] = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 0, label: "Sunday" },
];

const FIELD_CLASS =
  "h-9 w-full rounded-[var(--shape-control)] border border-border bg-background/60 px-3 text-[length:var(--t-13)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring/40";

const LABEL_CLASS = "mb-1 block text-[length:var(--t-11)] font-medium text-foreground/80";

/** the schedule title the store would derive from the prompt, capped the
    same way (schema: title 1–200 chars) */
function titleFromPrompt(prompt: string): string {
  const t = prompt.trim().replace(/\s+/g, " ");
  return t.length <= 64 ? t : `${t.slice(0, 61)}…`;
}

function parseClock(value: string): { hour: number; minute: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

interface BuiltSchedule {
  cron: string;
  oneShot?: boolean;
  error?: string;
}

/** What an idea fills in before the form opens. */
export interface AutomationDraft {
  prompt?: string;
  frequency?: Frequency;
  time?: string;
  weekday?: number;
}

export function NewAutomationForm({
  draft,
  onClose,
  onCreated,
}: {
  draft: AutomationDraft;
  onClose: () => void;
  onCreated: () => void | Promise<void>;
}) {
  const [prompt, setPrompt] = useState(draft.prompt ?? "");
  const [frequency, setFrequency] = useState<Frequency>(draft.frequency ?? "daily");
  const [when, setWhen] = useState("");
  const [time, setTime] = useState(draft.time ?? "09:00");
  const [weekday, setWeekday] = useState(draft.weekday ?? 1);
  const [customCron, setCustomCron] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const build = (): BuiltSchedule => {
    if (frequency === "once") {
      if (!when) return { cron: "", error: "Choose the date and time it should run once." };
      const at = new Date(when);
      if (Number.isNaN(at.getTime())) return { cron: "", error: "That date and time is not valid." };
      if (at.getTime() <= Date.now()) {
        return { cron: "", error: "That time is already past — pick a future date and time." };
      }
      return {
        cron: `${at.getMinutes()} ${at.getHours()} ${at.getDate()} ${at.getMonth() + 1} *`,
        oneShot: true,
      };
    }
    if (frequency === "custom") {
      const cron = customCron.trim().replace(/\s+/g, " ");
      if (cron.split(" ").length !== 5) {
        return {
          cron: "",
          error: "Custom cron needs 5 fields: minute hour day month weekday — e.g. 30 8 * * 1-5",
        };
      }
      return { cron };
    }
    const clock = parseClock(time);
    if (!clock) return { cron: "", error: "Choose a time of day." };
    if (frequency === "daily") return { cron: `${clock.minute} ${clock.hour} * * *` };
    if (frequency === "weekdays") return { cron: `${clock.minute} ${clock.hour} * * 1-5` };
    return { cron: `${clock.minute} ${clock.hour} * * ${weekday}` };
  };

  const built = build();

  const submit = async () => {
    const promptText = prompt.trim();
    if (!promptText) {
      toast.error("Automation not created", { description: "Write what the agent should do when it runs." });
      return;
    }
    if (built.error || !built.cron) {
      toast.error("Automation not created", {
        description: built.error ?? "Choose when it should run.",
      });
      return;
    }
    const api = window.selfimpulse;
    if (!api?.createSchedule) {
      toast.error("Scheduling is unavailable", {
        description: "This build has no desktop scheduler bridge.",
      });
      return;
    }
    setSubmitting(true);
    try {
      const record = await api.createSchedule({
        title: titleFromPrompt(promptText),
        prompt: promptText,
        cron: built.cron,
        permissionMode: "auto",
        ...(built.oneShot ? { oneShot: true } : {}),
      });
      toast.success(`Scheduled "${record.title}"`, {
        description: built.oneShot ? "Runs once." : (whenWords(record.cron) ?? `Runs on ${record.cron}`),
      });
      onClose();
      await onCreated();
    } catch (err) {
      toast.error("Could not create the automation", {
        description: err instanceof Error ? err.message : "the scheduler did not answer",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
        <form
          aria-label="New automation"
          className="mt-5 space-y-3 rounded-xl border border-border bg-card p-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div>
            <label htmlFor="new-automation-prompt" className={LABEL_CLASS}>
              What should be done
            </label>
            <textarea
              id="new-automation-prompt"
              autoFocus
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={3}
              placeholder="Check the late payments and write a reminder for each one"
              className={cn(
                FIELD_CLASS,
                "h-auto resize-y py-2 leading-relaxed",
              )}
            />
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="w-44 shrink-0">
              <label htmlFor="new-automation-frequency" className={LABEL_CLASS}>
                When
              </label>
              <select
                id="new-automation-frequency"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as Frequency)}
                className={FIELD_CLASS}
              >
                {FREQUENCY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            {frequency === "once" && (
              <div className="min-w-52 flex-1">
                <label htmlFor="new-automation-when" className={LABEL_CLASS}>
                  Date and time
                </label>
                <input
                  id="new-automation-when"
                  type="datetime-local"
                  value={when}
                  onChange={(e) => setWhen(e.target.value)}
                  className={FIELD_CLASS}
                />
              </div>
            )}

            {(frequency === "daily" || frequency === "weekdays") && (
              <div className="w-36 shrink-0">
                <label htmlFor="new-automation-time" className={LABEL_CLASS}>
                  Time
                </label>
                <input
                  id="new-automation-time"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className={FIELD_CLASS}
                />
              </div>
            )}

            {frequency === "weekly" && (
              <>
                <div className="w-44 shrink-0">
                  <label htmlFor="new-automation-day" className={LABEL_CLASS}>
                    Day
                  </label>
                  <select
                    id="new-automation-day"
                    value={weekday}
                    onChange={(e) => setWeekday(Number(e.target.value))}
                    className={FIELD_CLASS}
                  >
                    {DAY_OPTIONS.map((day) => (
                      <option key={day.value} value={day.value}>
                        {day.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="w-36 shrink-0">
                  <label htmlFor="new-automation-time" className={LABEL_CLASS}>
                    Time
                  </label>
                  <input
                    id="new-automation-time"
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className={FIELD_CLASS}
                  />
                </div>
              </>
            )}

            {frequency === "custom" && (
              <div className="min-w-52 flex-1">
                <label htmlFor="new-automation-cron" className={LABEL_CLASS}>
                  Cron — minute hour day month weekday
                </label>
                <input
                  id="new-automation-cron"
                  type="text"
                  value={customCron}
                  onChange={(e) => setCustomCron(e.target.value)}
                  placeholder="30 8 * * 1-5"
                  spellCheck={false}
                  className={cn(FIELD_CLASS, "font-mono")}
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-[length:var(--t-11)] text-muted-foreground">
              {built.cron ? (
                built.oneShot ? "Runs once." : whenWords(built.cron) ? `${whenWords(built.cron)}.` : (
                  <>
                    Runs on <span className="font-mono text-foreground/80">{built.cron}</span>.
                  </>
                )
              ) : (
                (built.error ?? "Choose when it should run.")
              )}
            </p>
            <button
              type="button"
              onClick={() => {
                onClose();
              }}
              disabled={submitting}
              className="h-8 rounded-[var(--shape-control)] px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !prompt.trim()}
              className={cn(
                "inline-flex h-8 items-center rounded-[var(--shape-control)] bg-foreground px-3",
                "text-[length:var(--t-12)] font-medium text-background transition-opacity hover:opacity-85",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                "disabled:cursor-not-allowed disabled:opacity-40",
              )}
            >
              {submitting ? "Scheduling…" : "Create automation"}
            </button>
          </div>
        </form>
  );
}
