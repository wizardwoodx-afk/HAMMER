"use client";

import { useCallback, useMemo, useState } from "react";
import { cn } from "@/lib/utils";

/* ============================================================================
   CHARTS — CHART LEGEND · THE MUTE BUTTONS
   ----------------------------------------------------------------------------
   The shared legend row: a small rounded swatch per series, painted from the
   same token the chart drew with. Give it an `onToggle` and it becomes an
   interactive mute — click a series to strike it out and pull it from the
   plot. `useActiveSeries` is the little state machine that pairs with it.
   ========================================================================= */

/* ——— token → swatch ——— */

const SWATCH_BG: Record<string, string> = {
  ring: "bg-ring",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  foreground: "bg-foreground",
  "muted-foreground": "bg-muted-foreground",
  secondary: "bg-secondary",
  border: "bg-border",
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
  "chart-5": "bg-chart-5",
  "chart-6": "bg-chart-6",
};

/** One legend entry — id for state, colorToken for the swatch. */
export interface LegendSeries {
  id: string;
  label: string;
  colorToken?: string;
}

export function ChartLegend({
  series,
  active,
  onToggle,
  className,
}: {
  series: LegendSeries[];
  /** When provided (with onToggle), entries outside the set render struck out. */
  active?: ReadonlySet<string>;
  onToggle?: (id: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3.5 gap-y-1.5", className)}>
      {series.map((s) => {
        const isOn = active ? active.has(s.id) : true;
        const swatch = SWATCH_BG[s.colorToken ?? "ring"] ?? "bg-ring";

        /* Quiet mode — a caption, not a control. */
        if (!onToggle) {
          return (
            <span
              key={s.id}
              className="flex items-center gap-1.5 text-[length:var(--t-11)] font-medium text-muted-foreground"
            >
              <span className={cn("size-2 rounded-sm", swatch)} aria-hidden />
              {s.label}
            </span>
          );
        }

        /* Loud mode — a mute button per series. */
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => onToggle(s.id)}
            aria-pressed={isOn}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-[length:var(--t-11)] font-medium",
              "transition-colors duration-200 ease-out",
              "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
              isOn
                ? "text-muted-foreground hover:text-foreground"
                : "text-muted-foreground line-through",
            )}
          >
            <span
              className={cn(
                "size-2 rounded-sm transition-opacity duration-200 ease-out",
                swatch,
                isOn ? "opacity-100" : "opacity-30",
              )}
              aria-hidden
            />
            {s.label}
          </button>
        );
      })}
    </div>
  );
}

/* ——— the paired state machine ——— */

/**
 * The toggle state for an interactive legend: every id starts active, `toggle`
 * flips one id, and the set is handed back to ChartLegend and the chart body.
 *
 * The state is the *muted* set, not the active one: a chart's ids arrive with
 * its data, and a series that appears after mount (an async load, a new
 * segment) must start visible instead of being silently absent from a set
 * seeded once at mount. Removed ids simply stop matching; toggles for them are
 * kept so a series that comes back stays where the operator left it.
 */
export function useActiveSeries(ids: readonly string[]): {
  active: ReadonlySet<string>;
  toggle: (id: string) => void;
} {
  const [muted, setMuted] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((id: string) => {
    setMuted((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const active = useMemo(
    () => new Set(ids.filter((id) => !muted.has(id))),
    [ids, muted],
  );
  return { active, toggle };
}
