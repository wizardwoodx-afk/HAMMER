"use client";

/* ============================================================================
   ANALYTICS — shared kit
   ----------------------------------------------------------------------------
   The pieces every analytics tab speaks: chart cards with title + range badge,
   the KPI sparkline, hairline grids, week bucketing, tooltip formatters, and
   the data gate that holds a tab until its boot domain arrives. Monochrome
   law: transparent chart backgrounds, hairline grids in var(--border), tick
   text in var(--muted-foreground) at 10.5px, series colors only from the
   --chart-1..6 token ramp or --ring.
   ========================================================================= */

import { type ReactNode } from "react";
import { CartesianGrid } from "recharts";
import { Database } from '@/components/ui/icons';
import { OsLoader } from "@/components/loaders";
import { EmptyState } from "@/components/os/primitives";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Time & number formatting
   ———————————————————————————————————————————————————————— */

/** Parse an ISO day ("2026-12-04") as a local date; timestamps as-is. */
function asLocalDate(iso: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [year, month, day] = iso.split("-").map(Number);
    return new Date(year!, month! - 1, day!);
  }
  return new Date(iso);
}

/** "MMM d" — the short day label used on every X axis and week tick. */
export function fmtDay(iso: string): string {
  return asLocalDate(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "EEE, MMM d" — the fuller label tooltips carry. */
export function fmtDayFull(iso: string): string {
  return asLocalDate(iso).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** Exact USD with cents — tooltips, meters, and small totals. */
export function fmtUsd(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(2)}K`;
  return `$${n.toFixed(2)}`;
}

/** Compact USD for Y-axis ticks — whole dollars only. */
export function fmtUsdTick(n: number): string {
  return `$${Math.round(n)}`;
}

export const DAY_MS = 86_400_000;

/* ————————————————————————————————————————————————————————
   Week bucketing — the "last N weeks" charts
   ———————————————————————————————————————————————————————— */

export interface WeekBucket {
  /** bucket start, inclusive (ms epoch) */
  start: number;
  /** bucket end, exclusive (ms epoch) */
  end: number;
  /** "MMM d" label of the week's first day */
  label: string;
}

/** N seven-day buckets ending now, oldest first. Index N-1 is the live week. */
export function weekBuckets(count: number): WeekBucket[] {
  const now = Date.now();
  const out: WeekBucket[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const end = now - i * 7 * DAY_MS;
    const start = end - 7 * DAY_MS;
    out.push({ start, end, label: fmtDay(new Date(start).toISOString()) });
  }
  return out;
}

/** Count timestamps into their bucket — one number per bucket, oldest first. */
export function countByWeek(buckets: WeekBucket[], times: number[]): number[] {
  return buckets.map((b) => {
    let n = 0;
    for (const t of times) {
      if (t >= b.start && t < b.end) n += 1;
    }
    return n;
  });
}

/* ————————————————————————————————————————————————————————
   Chart chrome — card, range badge, dot legend
   ———————————————————————————————————————————————————————— */

/** Uppercase pill a chart header carries on its right ("60 days", "8 weeks"). */
export function RangeBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
      {children}
    </span>
  );
}

/** Inline series legend — colored squares + labels, placed in a chart header. */
export function ChartLegendDots({ items }: { items: { label: string; color: string }[] }) {
  return (
    <span className="flex shrink-0 items-center gap-2.5">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5 text-[length:var(--t-11)] text-muted-foreground">
          <span
            className="size-1.5 rounded-full"
            style={{ background: item.color }}
            aria-hidden
          />
          {item.label}
        </span>
      ))}
    </span>
  );
}

/**
 * ChartCard — panel-surface with a header (title + optional badge / legend),
 * a body that stretches, and an optional footnote. Every chart in the module
 * lives inside one so headers, ranges, and footnotes stay uniform.
 */
export function ChartCard({
  title,
  badge,
  legend,
  footer,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  badge?: ReactNode;
  legend?: ReactNode;
  footer?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("panel-surface flex flex-col p-4 sm:p-5", className)}>
      <header className="mb-3 flex min-h-6 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">{title}</h3>
        <div className="flex items-center gap-2.5">
          {legend}
          {badge != null && <RangeBadge>{badge}</RangeBadge>}
        </div>
      </header>
      <div className={cn("min-h-0 flex-1", bodyClassName)}>{children}</div>
      {footer && (
        <p className="mt-2.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">{footer}</p>
      )}
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   Hairline grid + axis + tooltip vocabulary
   ———————————————————————————————————————————————————————— */

/** CartesianGrid in the house style — hairline var(--border), nothing else. */
export function HairGrid({ direction = "horizontal" }: { direction?: "horizontal" | "vertical" }) {
  return (
    <CartesianGrid
      stroke="var(--border)"
      vertical={direction === "vertical"}
      horizontal={direction === "horizontal"}
    />
  );
}

/** Tick font shared by every axis in the module. */
export const AXIS_TICK = { fontSize: "var(--t-11)" } as const;

/**
 * Tooltip value formatter factory — renders one row (series dot, name on the
 * left, formatted value on the right) for ChartTooltipContent. Values stay
 * tabular-nums; the series dot keeps its own chart color from the payload.
 */
export function chartValueFormatter(fmt: (n: number) => string) {
  return (value: unknown, name: unknown, item: { color?: string }) => (
    <div className="flex w-full items-center justify-between gap-4 leading-none">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <span
          className="size-2 shrink-0 rounded-full"
          style={{ background: item.color }}
          aria-hidden
        />
        {String(name)}
      </span>
      <span className="font-mono text-[length:var(--t-11)] font-medium tabular-nums text-foreground">
        {fmt(Number(value))}
      </span>
    </div>
  );
}

/** Tooltip label formatter for ISO-date X axes. */
export function tooltipDayLabel(label: unknown) {
  return fmtDayFull(String(label));
}

/* ————————————————————————————————————————————————————————
   Sparkline — the tiny inline SVG a KPI card carries
   ———————————————————————————————————————————————————————— */

/**
 * Sparkline — a 0..100 viewBox stretched to its box, stroke kept hairline via
 * non-scaling-stroke, with a 10% area fill (the one sanctioned "gradient-lite").
 */
export function Sparkline({
  values,
  color,
  strokeWidth = 1.5,
  className,
}: {
  values: number[];
  color: string;
  strokeWidth?: number;
  className?: string;
}) {
  const n = values.length;
  if (n < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const points = values.map((v, i) => {
    const x = (i / (n - 1)) * 100;
    const y = 100 - ((v - min) / range) * 100;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const line = points.join(" ");
  const area = `0,100 ${line} 100,100`;
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className={cn("h-full w-full", className)}
      aria-hidden
    >
      <polygon points={area} fill={color} fillOpacity={0.1} />
      <polyline
        points={line}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/* ————————————————————————————————————————————————————————
   Data gate — hold a tab until its boot domain lands
   ———————————————————————————————————————————————————————— */

/**
 * Hold a tab until its boot domain lands. Once the boot has finished, a
 * domain the backend does not provide reads as an honest empty state rather
 * than a loader that never resolves.
 *
 * The three answers (loading / empty / ready) are keyed so each arrival plays
 * the house entrance once: the content rises in (transform + opacity only),
 * the loader and the empty state fade. No exit animation is worth blocking
 * the content on, so the new state mounts immediately.
 */
export function DataGate({
  ready,
  emptyTitle = "Nothing to chart yet",
  emptyDescription,
  children,
}: {
  ready: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  children: ReactNode;
}) {
  const loading = useOsBoot((s) => s.loading);
  const state = ready ? "ready" : loading ? "loading" : "empty";

  return (
    <div
      key={state}
      data-state={state}
      className={cn(
        "min-h-0",
        state === "ready" ? "animate-rise-in" : "animate-fade-in",
      )}
    >
      {ready ? (
        children
      ) : loading ? (
        <div className="flex h-64 items-center justify-center">
          <OsLoader label="Loading analytics" />
        </div>
      ) : (
        <EmptyState
          icon={Database}
          title={emptyTitle}
          description={emptyDescription}
          className="h-64 justify-center"
        />
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Monochrome opacity ramps — bars that fade by rank
   ———————————————————————————————————————————————————————— */

/**
 * Opacity ramp for ranked bars (provider spend, connector events): the top
 * row is full-strength and each following row sheds 9%, floored at 0.4 — a
 * single-hue ramp that reads as one series, not a rainbow.
 */
export function rampOpacity(index: number): number {
  return Math.max(0.4, 1 - index * 0.09);
}

/** Opacity for the weekly-bar pattern — past weeks at 35%, the live week full. */
export function weekOpacity(index: number, last: number): number {
  return index === last ? 1 : 0.35;
}
