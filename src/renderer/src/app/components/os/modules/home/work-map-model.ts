import type { OsSessionSummary } from "@/lib/types/selfimpulse";

/* ============================================================================
   HOME — Work map model
   ----------------------------------------------------------------------------
   The pure math behind the work-map treemap (`work-map.tsx`): squarified
   layout (Bruls–Huizing–van Wijk) over per-agent turn totals from the boot
   sessions. No React, no stores, no clock beyond an explicit `now` — so
   the unit tests execute the real layout instead of reading source text.
   ========================================================================= */

export interface TreemapRect<T> {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
}

function worstAspect(areas: readonly number[], side: number): number {
  let sum = 0;
  let max = 0;
  let min = Infinity;
  for (const area of areas) {
    sum += area;
    if (area > max) max = area;
    if (area < min) min = area;
  }
  if (!sum || !Number.isFinite(min)) return Infinity;
  const squared = sum * sum;
  const sideSquared = side * side;
  return Math.max((sideSquared * max) / squared, squared / (sideSquared * min));
}

/**
 * Squarified treemap layout: tiles fill the box completely, each tile's
 * area proportional to its value, arranged in near-square rows along the
 * shorter side. Items sort descending by value internally; zero/negative
 * values drop out. Returns rects in the box's own units.
 */
export function squarify<T>(
  items: readonly T[],
  value: (item: T) => number,
  width: number,
  height: number,
): TreemapRect<T>[] {
  if (width <= 0 || height <= 0) return [];
  const entries = items
    .map((item) => ({ item, value: Math.max(0, value(item)) }))
    .filter((entry) => entry.value > 0);
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  if (!total) return [];

  const scale = (width * height) / total;
  const scaled = entries
    .map((entry) => ({ ...entry, area: entry.value * scale }))
    .sort((a, b) => b.area - a.area);

  const rects: TreemapRect<T>[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let row: typeof scaled = [];

  const flushRow = (): void => {
    if (row.length === 0) return;
    const rowArea = row.reduce((sum, entry) => sum + entry.area, 0);
    if (w >= h) {
      const rowWidth = rowArea / h;
      let cy = y;
      for (const entry of row) {
        const cellHeight = entry.area / rowWidth;
        rects.push({ item: entry.item, x, y: cy, w: rowWidth, h: cellHeight });
        cy += cellHeight;
      }
      x += rowWidth;
      w -= rowWidth;
    } else {
      const rowHeight = rowArea / w;
      let cx = x;
      for (const entry of row) {
        const cellWidth = entry.area / rowHeight;
        rects.push({ item: entry.item, x: cx, y, w: cellWidth, h: rowHeight });
        cx += cellWidth;
      }
      y += rowHeight;
      h -= rowHeight;
    }
    row = [];
  };

  for (const entry of scaled) {
    if (row.length > 0) {
      const side = Math.min(w, h);
      const withEntry = worstAspect([...row.map((r) => r.area), entry.area], side);
      const without = worstAspect(row.map((r) => r.area), side);
      if (withEntry > without) flushRow();
    }
    row.push(entry);
  }
  flushRow();
  return rects;
}

export interface AgentWork {
  agentId: string;
  turns: number;
  sessions: number;
}

/**
 * Turns and session counts per agent over the last `days` days, counted on
 * the local day each session started (the same semantics as the year
 * heatmap). Agents with no sessions in the window are absent — the map
 * never draws empty tiles. Sorted by turns; the component falls back to
 * session counts when an engine reports no turn totals at all, and says
 * so in its heading rather than drawing an honest-looking blank.
 */
export function workByAgent(
  sessions: readonly OsSessionSummary[],
  days: number,
  now: Date = new Date(),
): AgentWork[] {
  const start = now.getTime() - days * 86_400_000;
  const byAgent = new Map<string, AgentWork>();
  for (const session of sessions) {
    const started = Date.parse(session.startedAt);
    if (!Number.isFinite(started) || started < start || started > now.getTime()) continue;
    const work = byAgent.get(session.agentId) ?? { agentId: session.agentId, turns: 0, sessions: 0 };
    work.turns += Math.max(0, session.turns ?? 0);
    work.sessions += 1;
    byAgent.set(session.agentId, work);
  }
  return [...byAgent.values()].sort((a, b) => b.turns - a.turns || b.sessions - a.sessions);
}
