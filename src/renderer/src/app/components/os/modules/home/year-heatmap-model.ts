import type { TokenSeries } from "@/lib/types/selfimpulse";

/* ============================================================================
   HOME — Year heatmap model
   ----------------------------------------------------------------------------
   The pure calendar math behind the year heatmap (`year-heatmap.tsx`
   re-exports these helpers): local-day bucketing, daily credits off the
   boot usage series, and the 52-week grid builder. No React, no stores,
   no clock beyond an explicit `end` — so the unit tests execute the real
   logic instead of reading source text.

   Series semantics, verified against the boot shapes:
   - Sessions: boot `OsSessionSummary` carries `startedAt` + `updatedAt`;
     a session counts on the local day it started (updatedAt fallback).
   - Credits: boot `usageSeries` (`TokenSeries`) is per-day — input/output/
     cost points stamped per day — and credits are token-denominated on
     this profile (billing formats credit balances as token counts), so a
     day's credits are its input + output tokens. No series ⇒ empty map ⇒
     the component disables the tab with an honest note, never estimates.
   ========================================================================= */

export interface HeatmapCell {
  /** local calendar day, "YYYY-MM-DD" */
  dayKey: string;
  date: Date;
  count: number;
}

export const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export const DEFAULT_WEEKS = 52;

/* ——— local-day plumbing (calendar days are compared as strings, never
   parsed back through UTC, so a cell can never drift a day by timezone) ——— */

/** Local calendar day as "2026-06-05". */
export function localDayKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Count timestamps per local calendar day; unparsable stamps are skipped. */
export function bucketByDay(timestamps: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const stamp of timestamps) {
    const time = Date.parse(stamp);
    if (!Number.isFinite(time)) continue;
    const key = localDayKey(new Date(time));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Daily credits from the boot usage series: input + output tokens per day
 * (credits are token-denominated here). Points land on the local day of
 * their stamp; a present-but-empty/zero series still records its days, so
 * "reported, all quiet" stays distinguishable from "never reported".
 */
export function creditsByDay(series: TokenSeries | null): Map<string, number> {
  const counts = new Map<string, number>();
  if (!series) return counts;
  for (const points of [series.input ?? [], series.output ?? []]) {
    for (const point of points) {
      const time = Date.parse(point.t);
      if (!Number.isFinite(time)) continue;
      const key = localDayKey(new Date(time));
      counts.set(key, (counts.get(key) ?? 0) + point.v);
    }
  }
  return counts;
}

/**
 * The 52-week grid ending on `end` (default: today). Weeks run Sunday →
 * Saturday; the last column contains `end`, and days after `end` in that
 * column are `null` (the future has no cells). Every earlier day is a
 * zero-count cell when the map has no entry for it.
 */
export function buildHeatmapWeeks(
  counts: ReadonlyMap<string, number>,
  options?: { weeks?: number; end?: Date },
): Array<Array<HeatmapCell | null>> {
  const weeks = options?.weeks ?? DEFAULT_WEEKS;
  const endDay = startOfLocalDay(options?.end ?? new Date());
  const endSunday = addLocalDays(endDay, -endDay.getDay());
  const firstSunday = addLocalDays(endSunday, -(weeks - 1) * 7);

  const grid: Array<Array<HeatmapCell | null>> = [];
  for (let w = 0; w < weeks; w += 1) {
    const week: Array<HeatmapCell | null> = [];
    for (let d = 0; d < 7; d += 1) {
      const date = addLocalDays(firstSunday, w * 7 + d);
      if (date.getTime() > endDay.getTime()) {
        week.push(null);
        continue;
      }
      const dayKey = localDayKey(date);
      week.push({ dayKey, date, count: counts.get(dayKey) ?? 0 });
    }
    grid.push(week);
  }
  return grid;
}

/** Intensity 0–4 for a count against the window's maximum. */
export function heatmapLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((count / max) * 4))) as 1 | 2 | 3 | 4;
}

/** "Fri, Jun 5 · 3 sessions" — the cell's hover/focus wording. */
export function heatmapTooltip(date: Date, count: number, noun: "session" | "credit"): string {
  const day = `${WEEKDAYS_SHORT[date.getDay()]}, ${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}`;
  const unit = count === 1 ? noun : `${noun}s`;
  return `${day} · ${count} ${unit}`;
}
