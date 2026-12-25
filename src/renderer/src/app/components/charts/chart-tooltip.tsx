"use client";

import { cn } from "@/lib/utils";

/* ============================================================================
   CHARTS — CHART TOOLTIP · THE HOVER LEDGER
   ----------------------------------------------------------------------------
   One absolutely positioned read-out shared by every chart: a card-surface
   chip with a quiet uppercase title and label/value rows in tabular numerals.
   Anchored in percent of the chart wrapper so it tracks the responsive viewBox
   perfectly, clamps itself at the edges, flips below the point when there is
   no room above, and fades in and out on the house 200ms ease-out.
   ========================================================================= */

/** One label/value line in the tooltip body. Value arrives pre-formatted. */
export interface TooltipRow {
  label: string;
  value: string;
  /** Optional category colour for a leading swatch. */
  color?: string;
}

export function ChartTooltip({
  x,
  y,
  title,
  rows,
  visible,
  flip = false,
}: {
  /** Anchor position as a percentage of the chart wrapper (0–100). */
  x: number;
  /** Anchor position as a percentage of the chart wrapper (0–100). */
  y: number;
  title?: string;
  rows: TooltipRow[];
  visible: boolean;
  /** Place below the anchor instead of above — for points near the top edge. */
  flip?: boolean;
}) {
  /* Edge-aware translation: stay inside the card near the left and right rims. */
  const tx = x > 88 ? "calc(-100% - 8px)" : x < 12 ? "8px" : "-50%";
  const ty = flip ? "14px" : "calc(-100% - 10px)";

  return (
    <div
      aria-hidden={!visible}
      className={cn(
        "pointer-events-none absolute z-20 w-max min-w-28 rounded-lg border border-border bg-card px-2.5 py-2 text-[length:var(--t-11)] shadow-md",
        "transition-opacity duration-200 ease-out",
        visible ? "opacity-100" : "opacity-0",
      )}
      style={{ left: `${x}%`, top: `${y}%`, transform: `translate(${tx}, ${ty})` }}
    >
      {title && (
        <p className="mb-1.5 text-[length:var(--t-11)] font-semibold text-muted-foreground">
          {title}
        </p>
      )}
      <div className="space-y-1">
        {rows.map((row, i) => (
          <div key={`${row.label}-${i}`} className="flex items-center justify-between gap-4">
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              {row.color && (
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: row.color }}
                />
              )}
              <span className="truncate">{row.label}</span>
            </span>
            <span className="shrink-0 font-medium tabular-nums text-foreground">{row.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
