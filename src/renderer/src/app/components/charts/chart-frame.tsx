"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { ChartMargins } from "./types";

/* ============================================================================
   CHARTS — CHART FRAME · THE HOUSE EVERY CHART LIVES IN
   ----------------------------------------------------------------------------
   One responsive SVG shell shared by every renderer: a fixed logical viewBox
   that scales to its container's width, aspect-locked so nothing ever
   stretches, role="img" carrying the caller's aria-label. Margins resolve
   into the dims every chart needs. Also home to the token color wheel and
   the shared axis furniture — hairline gridlines and quiet tick labels.
   ========================================================================= */

/* ——— the color wheel (a calm one) ——— */

const COLOR_VARS = [
  "var(--ring)",
  "var(--success)",
  "var(--warning)",
  "var(--destructive)",
  "var(--muted-foreground)",
] as const;

const COLOR_TOKENS = [
  "ring",
  "success",
  "warning",
  "destructive",
  "muted-foreground",
] as const;

function mod(i: number, n: number): number {
  return ((i % n) + n) % n;
}

/** Stroke/fill var for series i — ring, success, warning, destructive, muted, repeat. */
export function chartColorVar(i: number): string {
  return COLOR_VARS[mod(i, COLOR_VARS.length)];
}

/** The Tailwind token name for series i — the same slot chartColorVar paints. */
export function chartColorToken(i: number): string {
  return COLOR_TOKENS[mod(i, COLOR_TOKENS.length)];
}

/* ——— the frame ——— */

/** Everything a renderer needs: the canvas, the gutters, and the plot area. */
export interface FrameDims {
  width: number;
  height: number;
  left: number;
  top: number;
  innerW: number;
  innerH: number;
}

const DEFAULT_MARGINS: ChartMargins = { top: 12, right: 14, bottom: 24, left: 36 };

/**
 * The shared SVG shell. The viewBox stays at fixed logical size while the
 * wrapper locks its aspect ratio and fills the container's width — charts
 * respond to their column, never distort, and always carry their aria-label.
 */
export function ChartFrame({
  width,
  height,
  margins,
  ariaLabel,
  className,
  children,
}: {
  width: number;
  height: number;
  margins?: ChartMargins;
  ariaLabel: string;
  className?: string;
  children: (dims: FrameDims) => ReactNode;
}) {
  const m = margins ? { ...DEFAULT_MARGINS, ...margins } : DEFAULT_MARGINS;
  const dims: FrameDims = {
    width,
    height,
    left: m.left,
    top: m.top,
    innerW: Math.max(0, width - m.left - m.right),
    innerH: Math.max(0, height - m.top - m.bottom),
  };
  return (
    <div className={cn("w-full", className)} style={{ aspectRatio: `${width} / ${height}` }}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel} className="h-full w-full">
        {children(dims)}
      </svg>
    </div>
  );
}

/* ——— axis furniture ——— */

/**
 * Hairline gridlines at the given tick positions (in inner-plot pixels).
 * orient "y" draws horizontal lines, "x" vertical. Crisp by decree —
 * gridlines are the only element allowed shapeRendering="crispEdges".
 */
export function ChartGridlines({
  dims,
  ticks,
  orient,
}: {
  dims: FrameDims;
  ticks: number[];
  orient: "x" | "y";
}) {
  return (
    <g transform={`translate(${dims.left} ${dims.top})`} shapeRendering="crispEdges" aria-hidden>
      {ticks.map((t) =>
        orient === "y" ? (
          <line key={`gy-${t}`} x1={0} x2={dims.innerW} y1={t} y2={t} stroke="var(--border)" strokeWidth={1} />
        ) : (
          <line key={`gx-${t}`} x1={t} x2={t} y1={0} y2={dims.innerH} stroke="var(--border)" strokeWidth={1} />
        ),
      )}
    </g>
  );
}

/** A quiet axis label — 10px, tabular, muted by default, anchored by caller. */
export function ChartAxisLabel({
  x,
  y,
  text,
  anchor = "start",
  className,
  fill = "var(--muted-foreground)",
}: {
  x: number;
  y: number;
  text: string;
  anchor?: "start" | "middle" | "end";
  className?: string;
  fill?: string;
}) {
  return (
    <text x={x} y={y} textAnchor={anchor} fill={fill} className={cn("text-[length:var(--t-11)] tabular-nums", className)}>
      {text}
    </text>
  );
}

/* ——— the data-table alternative ——— */

/**
 * The same numbers the picture draws, as a real table. Always rendered (a
 * screen reader gets the whole story), and a caller can reveal it visually
 * for keyboard users with the `sr-only` toggle when it is closed.
 */
export function ChartDataTable({
  id,
  caption,
  columns,
  rows,
  className,
}: {
  id?: string;
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly (string | number)[])[];
  className?: string;
}) {
  return (
    <div id={id} className={cn("overflow-auto", className)}>
      <table className="w-full border-collapse text-[length:var(--t-11)]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column, i) => (
              <th
                key={`${column}-${i}`}
                scope="col"
                className="border-b border-border px-1.5 py-1 text-left font-medium text-muted-foreground"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) =>
                c === 0 ? (
                  <th
                    key={c}
                    scope="row"
                    className="border-b border-border/60 px-1.5 py-1 text-left font-normal tabular-nums text-muted-foreground"
                  >
                    {cell}
                  </th>
                ) : (
                  <td key={c} className="border-b border-border/60 px-1.5 py-1 tabular-nums text-foreground">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
