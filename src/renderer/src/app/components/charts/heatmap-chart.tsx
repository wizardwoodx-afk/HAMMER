"use client";

import { useId, useMemo } from "react";
import { ChartFrame } from "./chart-frame";
import { normalize } from "./scales";
import type { ChartMargins, HeatCell } from "./types";

/* ============================================================================
   CHARTS — HEATMAP · THE CALENDAR OF EFFORT
   ----------------------------------------------------------------------------
   A month-calendar grid of rounded cells — rows are weeks, columns are days.
   Intensity runs a five-step ladder of var(--ring) from 8% to 75%, so the
   eye reads magnitude without reading a single number. Native title tooltips
   carry the exact cell, and a hover outline sharpens the cell under the
   pointer. Pure CSS motion: a quick staggered fade on mount.
   ========================================================================= */

/** The five-step intensity ladder, in percent of var(--ring). */
const STEP_ALPHAS = [8, 20, 38, 55, 75] as const;

const DAY_INITIALS = ["M", "T", "W", "T", "F", "S", "S"] as const;

export function HeatmapChart({
  cells,
  rows,
  cols,
  rowLabels,
  colLabels,
  width,
  height,
  margins,
  ariaLabel,
}: {
  cells: HeatCell[];
  rows: number;
  cols: number;
  /** Week labels down the left edge; omit for a clean grid. */
  rowLabels?: string[];
  /** Day labels across the top; omit for a clean grid. */
  colLabels?: string[];
  width: number;
  height: number;
  margins?: ChartMargins;
  ariaLabel: string;
}) {
  const rawId = useId();
  const anim = `hm${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;

  const m = margins ?? {
    top: colLabels ? 16 : 6,
    right: 6,
    bottom: 6,
    left: rowLabels ? 26 : 6,
  };

  const cellMap = useMemo(() => {
    const map = new Map<string, HeatCell>();
    for (const cell of cells) map.set(`${cell.row}-${cell.col}`, cell);
    return map;
  }, [cells]);
  const maxV = useMemo(
    () => cells.reduce((mx, c) => Math.max(mx, c.value), 0) || 1,
    [cells],
  );

  return (
    <div>
      <style>{`
@keyframes ${anim}-in { from { opacity: 0; } }
.${anim}-in { animation: ${anim}-in .4s ease-out both; }
@media (prefers-reduced-motion: reduce) { .${anim}-in { animation: none; } }
      `}</style>
      <ChartFrame width={width} height={height} margins={m} ariaLabel={ariaLabel}>
        {(dims) => {
          const gap = 2;
          const cw = Math.max(1, (dims.innerW - (cols - 1) * gap) / cols);
          const ch = Math.max(1, (dims.innerH - (rows - 1) * gap) / rows);
          const rx = Math.min(2.5, cw / 2, ch / 2);

          const rowsArr = Array.from({ length: rows }, (_, r) => r);
          const colsArr = Array.from({ length: cols }, (_, c) => c);

          return (
            <g>
              {rowsArr.map((r) =>
                colsArr.map((c) => {
                  const cell = cellMap.get(`${r}-${c}`);
                  const norm = cell ? normalize(cell.value, [0, maxV]) : 0;
                  const level = Math.min(STEP_ALPHAS.length - 1, Math.floor(norm * 5));
                  const x = dims.left + c * (cw + gap);
                  const y = dims.top + r * (ch + gap);
                  const rowLabel = rowLabels?.[r] ?? `W${r + 1}`;
                  const colLabel = colLabels?.[c] ?? DAY_INITIALS[c % 7];
                  return (
                    <rect
                      key={`${r}-${c}`}
                      x={x}
                      y={y}
                      width={cw}
                      height={ch}
                      rx={rx}
                      fill={`color-mix(in oklch, var(--ring) ${STEP_ALPHAS[level]}%, transparent)`}
                      className={`${anim}-in stroke-foreground/0 transition-[stroke] duration-200 ease-out hover:stroke-foreground/30`}
                      style={{ animationDelay: `${(r * cols + c) * 3}ms` }}
                    >
                      <title>{`${rowLabel} · ${colLabel} — ${Math.round(norm * 100)}%`}</title>
                    </rect>
                  );
                }),
              )}

              {colLabels &&
                colsArr.map((c) => (
                  <text
                    key={`cl-${c}`}
                    x={dims.left + c * (cw + gap) + cw / 2}
                    y={dims.top - 5}
                    textAnchor="middle"
                    fill="var(--muted-foreground)"
                    className="text-[length:var(--t-11)]"
                  >
                    {colLabels[c] ?? ""}
                  </text>
                ))}
              {rowLabels &&
                rowsArr.map((r) => (
                  <text
                    key={`rl-${r}`}
                    x={dims.left - 6}
                    y={dims.top + r * (ch + gap) + ch / 2 + 3}
                    textAnchor="end"
                    fill="var(--muted-foreground)"
                    className="text-[length:var(--t-11)] tabular-nums"
                  >
                    {rowLabels[r] ?? ""}
                  </text>
                ))}
            </g>
          );
        }}
      </ChartFrame>
    </div>
  );
}
