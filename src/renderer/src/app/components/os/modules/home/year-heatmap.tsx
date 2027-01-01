"use client";

import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useBootData } from "@/lib/stores/os-boot-store";
import { SectionHeading } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import {
  buildHeatmapWeeks,
  bucketByDay,
  creditsByDay,
  heatmapLevel,
  heatmapTooltip,
  localDayKey,
  MONTHS_SHORT,
  WEEKDAYS_SHORT,
  DEFAULT_WEEKS,
  type HeatmapCell,
} from "./year-heatmap-model";

/* The pure calendar math lives in `year-heatmap-model` (no React/store
   imports, so its unit tests execute the real logic under Vitest, which
   has no `@/` alias); this component file re-exports the helpers. */
export {
  bucketByDay,
  buildHeatmapWeeks,
  creditsByDay,
  heatmapLevel,
  heatmapTooltip,
  localDayKey,
} from "./year-heatmap-model";
export type { HeatmapCell } from "./year-heatmap-model";

/* ============================================================================
   HOME — Year heatmap
   ----------------------------------------------------------------------------
   A GitHub-style contribution grid over the last 52 weeks (52 columns ×
   7 days, Sunday first), with two honest readings of the same calendar:

   - Sessions — boot sessions counted on the local day they started
     (`startedAt`, falling back to `updatedAt` when that is unparsable).
   - Credits — daily credit volume from the boot `usageSeries`: the series
     is per-day (input/output/cost points stamped per day), and credits on
     this profile are token-denominated (the billing surface formats credit
     balances as token counts), so a day's credits are its input + output
     tokens. When the profile reports no per-day series at all, the tab is
     disabled and says so — numbers are never estimated into existence.
   ========================================================================= */

/* ——— the ramps: violet for sessions (the app accent), success green for credits.
   Both are token steps of one neutral-plus-accent system, never raw palette
   colors, so every theme keeps its own ink. ——— */

const SESSION_RAMP = [
  "bg-foreground/[0.06]",
  "bg-ring/25",
  "bg-ring/45",
  "bg-ring/70",
  "bg-ring",
] as const;

const CREDIT_RAMP = [
  "bg-foreground/[0.06]",
  "bg-success/25",
  "bg-success/45",
  "bg-success/70",
  "bg-success",
] as const;

type HeatmapTab = "sessions" | "credits";

/** the month label a week column carries: the month of its 1st, if it has one */
function monthLabelOf(week: Array<HeatmapCell | null>): string | null {
  for (const cell of week) {
    if (cell && cell.date.getDate() === 1) return MONTHS_SHORT[cell.date.getMonth()];
  }
  return null;
}

export function YearHeatmap({ className }: { className?: string }) {
  const { sessions, usageSeries } = useBootData();
  const [tab, setTab] = useState<HeatmapTab>("sessions");
  const now = useMemo(() => new Date(), []);

  /* sessions counted on the day they started (startedAt; updatedAt only
     when the start stamp cannot be parsed) */
  const sessionCounts = useMemo(
    () =>
      bucketByDay(
        sessions.map((s) =>
          Number.isFinite(Date.parse(s.startedAt)) ? s.startedAt : s.updatedAt,
        ),
      ),
    [sessions],
  );
  const creditCounts = useMemo(() => creditsByDay(usageSeries), [usageSeries]);
  const creditsUsable = creditCounts.size > 0;

  const activeTab: HeatmapTab = tab === "credits" && creditsUsable ? "credits" : "sessions";
  const counts = activeTab === "credits" ? creditCounts : sessionCounts;
  const noun = activeTab === "credits" ? "credit" : "session";
  const ramp = activeTab === "credits" ? CREDIT_RAMP : SESSION_RAMP;

  const weeksGrid = useMemo(() => buildHeatmapWeeks(counts, { end: now }), [counts, now]);

  const { max, total } = useMemo(() => {
    let peak = 0;
    let sum = 0;
    for (const week of weeksGrid) {
      for (const cell of week) {
        if (!cell) continue;
        sum += cell.count;
        if (cell.count > peak) peak = cell.count;
      }
    }
    return { max: peak, total: sum };
  }, [weeksGrid]);

  const todayKey = localDayKey(now);

  /* ——— roving focus over the calendar: the grid is ONE tab stop ———
     Every day is a gridcell, but only the active one is tabbable; arrows move
     the active day (left/right = week, up/down = weekday), Home/End take the
     row ends, and Enter/Space have nothing to activate. Today starts active,
     and a click/focus on any cell adopts it. */
  const [activeKey, setActiveKey] = useState<string>(() => todayKey);
  const gridRef = useRef<HTMLDivElement>(null);

  const cellIndex = useMemo(() => {
    const index = new Map<string, { week: number; day: number }>();
    weeksGrid.forEach((week, w) =>
      week.forEach((cell, d) => {
        if (cell) index.set(cell.dayKey, { week: w, day: d });
      }),
    );
    return index;
  }, [weeksGrid]);

  const effectiveKey = cellIndex.has(activeKey) ? activeKey : todayKey;

  const focusDay = (dayKey: string) => {
    setActiveKey(dayKey);
    gridRef.current
      ?.querySelector<HTMLElement>(`[data-day-key="${dayKey}"]`)
      ?.focus();
  };

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = cellIndex.get(effectiveKey);
    if (!from) return;
    /* walk one cell at a time until a real day lands (future days are null) */
    const step = (deltaWeek: number, deltaDay: number) => {
      let w = from.week + deltaWeek;
      let d = from.day + deltaDay;
      while (w >= 0 && w < DEFAULT_WEEKS && d >= 0 && d < 7) {
        const cell = weeksGrid[w]?.[d];
        if (cell) {
          focusDay(cell.dayKey);
          return;
        }
        w += deltaWeek;
        d += deltaDay;
      }
    };
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        step(-1, 0);
        break;
      case "ArrowRight":
        event.preventDefault();
        step(1, 0);
        break;
      case "ArrowUp":
        event.preventDefault();
        step(0, -1);
        break;
      case "ArrowDown":
        event.preventDefault();
        step(0, 1);
        break;
      case "Home": {
        event.preventDefault();
        const cell = weeksGrid[0]?.[from.day];
        if (cell) focusDay(cell.dayKey);
        break;
      }
      case "End": {
        event.preventDefault();
        for (let w = DEFAULT_WEEKS - 1; w >= 0; w -= 1) {
          const cell = weeksGrid[w]?.[from.day];
          if (cell) {
            focusDay(cell.dayKey);
            break;
          }
        }
        break;
      }
      case "Enter":
      case " ":
        /* a day is read-only: there is nothing to activate, and Space must
           not scroll the page out from under the grid */
        event.preventDefault();
        break;
    }
  };

  const tabButtonClass = (selected: boolean) =>
    cn(
      "h-7 rounded-full px-3 text-[length:var(--t-11)] font-medium transition-colors duration-150",
      "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
      selected
        ? "bg-secondary text-foreground"
        : "text-muted-foreground hover:text-foreground",
    );

  return (
    <section aria-label="Activity" className={cn("mt-8", className)}>
      <SectionHeading
        label="Activity"
        count={`${total.toLocaleString()} ${noun}${total === 1 ? "" : "s"} · last 52 weeks`}
        actions={
          <div
            role="tablist"
            aria-label="Heatmap metric"
            className="flex items-center gap-1 rounded-full border border-border bg-card p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "sessions"}
              onClick={() => setTab("sessions")}
              className={tabButtonClass(activeTab === "sessions")}
            >
              Sessions
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "credits"}
              disabled={!creditsUsable}
              aria-disabled={!creditsUsable}
              title={
                creditsUsable
                  ? undefined
                  : "Daily credits aren't reported on this profile yet"
              }
              onClick={() => setTab("credits")}
              className={cn(
                tabButtonClass(activeTab === "credits"),
                !creditsUsable && "cursor-not-allowed opacity-40 hover:text-muted-foreground",
              )}
            >
              Credits
            </button>
          </div>
        }
      />

      <div className="surface-list mt-3 p-4">
        <p className="sr-only">
          {total.toLocaleString()} {noun}
          {total === 1 ? "" : "s"} in the last 52 weeks.
        </p>

        <div className="flex gap-2">
          {/* weekday gutter (Mon · Wed · Fri, the GitHub rhythm) — the lead
              spacer carries the month row's exact height + margin so the
              labels line up with the grid without a magic offset */}
          <div aria-hidden className="flex w-7 shrink-0 flex-col">
            <span className="mb-1.5 h-4" />
            <div className="flex flex-col gap-[3px]">
              {WEEKDAYS_SHORT.map((day, i) => (
                <span
                  key={day}
                  className="flex h-2.5 items-center text-[length:var(--t-11)] leading-none text-muted-foreground"
                >
                  {i % 2 === 1 ? day : ""}
                </span>
              ))}
            </div>
          </div>

          <div className="scrollbar-minimal min-w-0 flex-1 overflow-x-auto pb-1">
            <div style={{ width: DEFAULT_WEEKS * 10 + (DEFAULT_WEEKS - 1) * 3 }}>
              {/* ——— month labels, one per column that opens a month ——— */}
              <div
                aria-hidden
                className="mb-1.5 grid h-4"
                style={{
                  gridTemplateColumns: `repeat(${DEFAULT_WEEKS}, 10px)`,
                  gap: 3,
                }}
              >
                {weeksGrid.map((week, w) => {
                  const label = monthLabelOf(week);
                  return label ? (
                    <span
                      key={w}
                      className="whitespace-nowrap text-[length:var(--t-11)] leading-4 text-muted-foreground"
                      style={{ gridColumn: w + 1 }}
                    >
                      {label}
                    </span>
                  ) : null;
                })}
              </div>

              {/* ——— the grid: 52 week-columns × 7 weekdays, Sunday first · one
                  tab stop, arrows walk days, Home/End take the row ends ——— */}
              <div
                ref={gridRef}
                role="grid"
                aria-label={`${activeTab === "credits" ? "Credits" : "Sessions"} per day, last 52 weeks`}
                onKeyDown={onGridKeyDown}
                className="grid gap-[3px]"
                style={{ gridTemplateRows: "repeat(7, 10px)" }}
              >
                {WEEKDAYS_SHORT.map((weekday, d) => (
                  <div
                    key={weekday}
                    role="row"
                    className="grid"
                    style={{
                      gridTemplateColumns: `repeat(${DEFAULT_WEEKS}, 10px)`,
                      gap: 3,
                    }}
                  >
                    {weeksGrid.map((week, w) => {
                      const cell = week[d];
                      return cell ? (
                        <span
                          key={cell.dayKey}
                          data-day-key={cell.dayKey}
                          role="gridcell"
                          title={heatmapTooltip(cell.date, cell.count, noun)}
                          aria-label={heatmapTooltip(cell.date, cell.count, noun)}
                          aria-current={cell.dayKey === todayKey ? "date" : undefined}
                          tabIndex={cell.dayKey === effectiveKey ? 0 : -1}
                          onFocus={() => setActiveKey(cell.dayKey)}
                          className={cn(
                            "size-2.5 rounded-[2px] outline-none transition-transform duration-100 ease-out",
                            "hover:scale-125 focus-visible:ring-2 focus-visible:ring-ring/60",
                            ramp[heatmapLevel(cell.count, max)],
                            cell.dayKey === todayKey &&
                              "ring-1 ring-inset ring-foreground/30",
                          )}
                        />
                      ) : (
                        <span key={`${w}-${d}`} aria-hidden className="size-2.5" />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* ——— footer: what the cells count, and the Less → More legend ——— */}
        <div className="mt-3 flex items-end justify-between gap-4">
          <p className="min-w-0 max-w-prose flex-1 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            {activeTab === "credits" ? (
              <>How much your agents read and wrote each day.</>
            ) : (
              <>Sessions counted on the local day each one started.</>
            )}
            {!creditsUsable && (
              <>
                {" "}
                Daily credits aren&rsquo;t available yet: this profile reports no
                per-day usage series, so the Credits view stays empty rather than
                estimating.
              </>
            )}
          </p>
          <div className="flex shrink-0 items-center gap-1" aria-hidden>
            <span className="mr-0.5 text-[length:var(--t-11)] text-muted-foreground">Less</span>
            {ramp.map((tone, i) => (
              <span key={i} className={cn("size-2.5 rounded-[2px]", tone)} />
            ))}
            <span className="ml-0.5 text-[length:var(--t-11)] text-muted-foreground">More</span>
          </div>
        </div>
      </div>
    </section>
  );
}
