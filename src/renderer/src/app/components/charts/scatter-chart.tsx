"use client";

import { useId, useMemo, useState } from "react";
import {
  ChartAxisLabel,
  ChartFrame,
  ChartGridlines,
  chartColorToken,
  chartColorVar,
} from "./chart-frame";
import { ChartLegend } from "./chart-legend";
import { ChartTooltip, type TooltipRow } from "./chart-tooltip";
import { clamp, extent, formatCompact, linearScale, niceDomain, niceTicks } from "./scales";
import type { ChartMargins, ScatterPoint } from "./types";

/* ============================================================================
   CHARTS — SCATTER · CORRELATION AT A GLANCE
   ----------------------------------------------------------------------------
   XY points with an optional bubble radius and an optional group label riding
   the house color wheel. Axes are numeric and quiet on both sides, radius is
   a real scale (not a suggestion), and every point carries its exact x, y and
   r to the tooltip in tabular numerals. Hovering dims the crowd so the point
   under the pointer is the only one shouting.
   ========================================================================= */

interface HoverState {
  xPct: number;
  yPct: number;
  title: string;
  rows: TooltipRow[];
  cx: number;
  cy: number;
  r: number;
}

/* Radius scale bounds — bubbles stay legible without swallowing neighbors. */
const R_MIN = 2.5;
const R_MAX = 7.5;

export function ScatterChart({
  points,
  width,
  height,
  xLabel,
  yLabel,
  yTicks = 4,
  margins,
  ariaLabel,
}: {
  points: ScatterPoint[];
  width: number;
  height: number;
  xLabel?: string;
  yLabel?: string;
  yTicks?: number;
  margins?: ChartMargins;
  ariaLabel: string;
}) {
  const rawId = useId();
  const anim = `sc${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const [hover, setHover] = useState<HoverState | null>(null);

  const m = margins ?? { top: 16, right: 16, bottom: 30, left: 36 };

  /* Groups bind to their original wheel slot, ungrouped stays ring. */
  const groups = useMemo(() => {
    const names: string[] = [];
    for (const p of points) {
      if (p.group && !names.includes(p.group)) names.push(p.group);
    }
    return names;
  }, [points]);

  /* Radius scale bounds are memoized; the mapping itself is a plain
     function — flat or missing r renders one honest size, spread maps
     linearly into [R_MIN, R_MAX]. */
  const [rLo, rHi] = useMemo(() => extent(points.map((p) => p.r ?? R_MIN)), [points]);
  const radiusOf = (r: number) => {
    if (rHi <= rLo) return (R_MIN + R_MAX) / 2;
    const s = linearScale([rLo, rHi], [R_MIN, R_MAX]);
    return s(clamp(r, rLo, rHi));
  };

  const domains = useMemo(() => {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const [x0, x1] = extent(xs);
    const [y0, y1] = extent(ys);
    return { x: niceDomain(x0, x1), y: niceDomain(y0, y1) };
  }, [points]);

  if (points.length === 0) {
    return (
      <div
        role="img"
        aria-label={ariaLabel}
        className="flex items-center justify-center rounded-lg border border-dashed border-border text-[length:var(--t-12)] text-muted-foreground"
        style={{ height }}
      >
        No points to plot.
      </div>
    );
  }

  return (
    <div>
      <style>{`
@keyframes ${anim}-in { from { opacity: 0; } }
.${anim}-in { animation: ${anim}-in .4s ease-out both; }
@media (prefers-reduced-motion: reduce) { .${anim}-in { animation: none; } }
      `}</style>
      {groups.length > 1 && (
        <ChartLegend
          series={groups.map((label, i) => ({
            id: `group-${label}`,
            label,
            colorToken: chartColorToken(i),
          }))}
          className="mb-2"
        />
      )}
      <div className="relative">
        <ChartFrame width={width} height={height} margins={m} ariaLabel={ariaLabel}>
          {(dims) => {
            const xScale = linearScale(domains.x, [0, dims.innerW]);
            const yScale = linearScale(domains.y, [dims.innerH, 0]);
            const xTicks = niceTicks(domains.x[0], domains.x[1], 5);
            const yTickVals = niceTicks(domains.y[0], domains.y[1], yTicks);

            return (
              <g>
                <ChartGridlines dims={dims} ticks={yTickVals.map((t) => yScale(t))} orient="y" />
                {yTickVals.map((t) => (
                  <ChartAxisLabel
                    key={t}
                    x={dims.left - 8}
                    y={yScale(t) + 3}
                    text={formatCompact(t)}
                    anchor="end"
                  />
                ))}
                {xTicks.map((t) => (
                  <ChartAxisLabel
                    key={t}
                    x={xScale(t)}
                    y={dims.top + dims.innerH + 13}
                    text={formatCompact(t)}
                    anchor="middle"
                  />
                ))}

                {/* axis captions — quiet, centered on their axes */}
                {xLabel && (
                  <ChartAxisLabel
                    x={dims.left + dims.innerW / 2}
                    y={dims.top + dims.innerH + 26}
                    text={xLabel}
                    anchor="middle"
                  />
                )}
                {yLabel && (
                  <text
                    transform={`rotate(-90 ${10} ${dims.top + dims.innerH / 2})`}
                    x={10}
                    y={dims.top + dims.innerH / 2}
                    textAnchor="middle"
                    fill="var(--muted-foreground)"
                    className="text-[length:var(--t-11)]"
                  >
                    {yLabel}
                  </text>
                )}

                {points.map((p, i) => {
                  const cx = xScale(p.x);
                  const cy = yScale(p.y);
                  const r = radiusOf(p.r ?? R_MIN);
                  const gi = p.group ? groups.indexOf(p.group) : -1;
                  const color = gi >= 0 ? chartColorVar(gi) : "var(--ring)";
                  const dim = hover !== null && hover.cx !== cx && hover.cy !== cy;
                  return (
                    <g key={i} className={`${anim}-in`} style={{ animationDelay: `${Math.min(i, 40) * 9}ms` }}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={r}
                        fill={color}
                        fillOpacity={dim ? 0.25 : 0.75}
                        stroke={color}
                        strokeWidth={dim ? 0.5 : 1}
                        className="transition-[fill-opacity,stroke-width] duration-200 ease-out"
                      />
                      {/* the generous hit plate — pointer and value agree */}
                      <circle
                        cx={cx}
                        cy={cy}
                        r={Math.max(r + 5, 9)}
                        fill="transparent"
                        onMouseEnter={() =>
                          setHover({
                            xPct: ((dims.left + cx) / width) * 100,
                            yPct: ((dims.top + cy) / height) * 100,
                            title: p.group ?? "Point",
                            rows: [
                              { label: "x", value: formatCompact(p.x) },
                              { label: "y", value: formatCompact(p.y) },
                              ...(p.r != null ? [{ label: "r", value: formatCompact(p.r) }] : []),
                            ],
                            cx,
                            cy,
                            r,
                          })
                        }
                        onMouseLeave={() => setHover(null)}
                      />
                    </g>
                  );
                })}

                {/* the hovered point gets its halo */}
                {hover && (
                  <circle
                    cx={hover.cx}
                    cy={hover.cy}
                    r={hover.r + 3}
                    fill="none"
                    stroke="var(--foreground)"
                    strokeOpacity={0.35}
                    strokeWidth={1}
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          }}
        </ChartFrame>
        <ChartTooltip
          x={hover?.xPct ?? 50}
          y={hover?.yPct ?? 50}
          visible={hover !== null}
          title={hover?.title}
          rows={hover?.rows ?? []}
          flip={(hover?.yPct ?? 50) < 26}
        />
      </div>
    </div>
  );
}
