"use client";

import { cn } from "@/lib/utils";
import { ShimmerBone, type ShimmerBoneVariant } from "./ShimmerBone";
import { PulseRings, boneSeed, pickVariant } from "./motion";

/* ============================================================================
   SELFIMPULSE — Calendar skeleton (living edition)
   ----------------------------------------------------------------------------
   Mirrors a month view: a toolbar (month title in tide + blinking view
   doors), the weekday header rail, and the six-week grid of day cells —
   each cell breathing on its own detuned clock, weekend columns tinted,
   and one cell carrying outward rings: today, coming online. Below the
   grid, an agenda list of upcoming events speaking mixed dialects.
   ========================================================================= */

export interface CalendarSkeletonProps {
  className?: string;
}

const WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"] as const;
const CELL_DIALECTS: readonly ShimmerBoneVariant[] = [
  "tide",
  "sheen",
  "blink",
] as const;
/* the day number bone for each of 42 cells — deterministic widths so the
   grid reads as a month without a single real date */
const DAY_WIDTHS = [38, 52, 44, 30, 50, 36, 46] as const;

export function CalendarSkeleton({ className }: CalendarSkeletonProps) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-3",
        className
      )}
      role="status"
      aria-label="Loading calendar"
    >
      {/* ——— toolbar — month title + blinking view doors ——— */}
      <div className="flex flex-wrap items-center gap-3">
        <ShimmerBone
          variant="tide"
          seed={boneSeed("cal", "toolbar:month", 0)}
          className="h-5 w-36"
          rounded="md"
        />
        <div className="ml-auto flex items-center gap-1">
          {[0, 1, 2].map((i) => (
            <ShimmerBone
              key={i}
              variant="blink"
              seed={boneSeed("cal", "toolbar:door", i)}
              className="h-6 w-16 rounded-full"
              rounded="full"
            />
          ))}
        </div>
      </div>

      {/* ——— the month grid card ——— */}
      <div className="rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)] p-3 sm:p-4">
        {/* weekday rail */}
        <div className="grid grid-cols-7 gap-1.5 pb-2.5">
          {WEEKDAYS.map((_, i) => (
            <ShimmerBone
              key={i}
              variant="tide"
              seed={boneSeed("cal", "rail:day", i)}
              className="mx-auto h-1.5 w-6"
              rounded="sm"
            />
          ))}
        </div>

        {/* the 6-week grid — today (cell 10) carries the outward rings */}
        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: 42 }, (_, cell) => {
            const cellSeed = boneSeed("cal", "cell", cell);
            const isWeekend = cell % 7 === 0 || cell % 7 === 6;
            return (
              <div
                key={cell}
                className={cn(
                  "relative flex aspect-square min-h-10 flex-col gap-1.5 rounded-[6px] border p-1.5",
                  isWeekend
                    ? "border-border/50 bg-secondary/25"
                    : "border-border/60 bg-background/30"
                )}
              >
                {cell === 10 ? (
                  /* today — a presence coming online */
                  <PulseRings
                    seed={`${cellSeed}:today`}
                    className="size-4"
                  />
                ) : (
                  <ShimmerBone
                    variant={pickVariant(cellSeed, CELL_DIALECTS)}
                    seed={`${cellSeed}:day`}
                    className="h-2"
                    rounded="sm"
                    style={{ width: DAY_WIDTHS[cell % 7] }}
                  />
                )}
                {/* a whisper of events on a few cells */}
                {cell % 5 === 2 && (
                  <ShimmerBone
                    variant="tide"
                    seed={`${cellSeed}:event`}
                    className="h-1.5 w-full"
                    rounded="sm"
                  />
                )}
                {cell % 7 === 3 && (
                  <ShimmerBone
                    variant="blink"
                    seed={`${cellSeed}:dot`}
                    className="h-1.5 w-1/2"
                    rounded="sm"
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ——— the agenda — three upcoming events ——— */}
      <div className="rounded-xl border border-border bg-card/45 shadow-[var(--shadow-tint)] p-3 sm:p-4">
        <ShimmerBone
          variant="tide"
          seed={boneSeed("cal", "agenda:head", 0)}
          className="h-2.5 w-28"
          rounded="sm"
        />
        <div className="mt-3 space-y-2.5">
          {[0, 1, 2].map((i) => {
            const evSeed = boneSeed("cal", "agenda:event", i);
            return (
              <div key={i} className="flex items-center gap-3">
                {/* the tone circle — a small presence */}
                <PulseRings seed={`${evSeed}:tone`} className="size-4 shrink-0" />
                <ShimmerBone
                  variant={pickVariant(evSeed, CELL_DIALECTS)}
                  seed={`${evSeed}:title`}
                  className="h-2.5 flex-1"
                  rounded="sm"
                  style={{ maxWidth: `${[72, 58, 66][i]}%` }}
                />
                <ShimmerBone
                  variant="pulse"
                  seed={`${evSeed}:time`}
                  className="h-2 w-12 shrink-0"
                  rounded="sm"
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
