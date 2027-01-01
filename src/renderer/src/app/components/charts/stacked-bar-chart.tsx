"use client";

import { useId, useMemo, useState, type MouseEvent } from "react";
import { cn } from "@/lib/utils";
import {
  ChartAxisLabel,
  ChartFrame,
  ChartGridlines,
  chartColorToken,
  chartColorVar,
} from "./chart-frame";
import { ChartLegend, useActiveSeries } from "./chart-legend";
import { ChartTooltip, type TooltipRow } from "./chart-tooltip";
import {
  barPath,
  bandScale,
  formatCompact,
  linearScale,
  niceTicks,
  truncateLabel,
} from "./scales";
import type { CategoryDatum, ChartMargins } from "./types";

/* ============================================================================
   CHARTS — STACKED BAR CHART · THE COMPOSITION READ
   ----------------------------------------------------------------------------
   Categories on the x axis, segments stacked to their total. The legend is a
   live mute — pull a segment and the stacks re-sum honestly, colors pinned
   to original slots. Hovering highlights the one segment under the pointer
   and dims the rest of its column's stack while the tooltip reads the whole
   composition, total included.
   ========================================================================= */

interface HoverState {
  /** hovered segment slot within its column's stack */
  si: number;
  xPct: number;
  yPct: number;
  title: string;
  rows: TooltipRow[];
}

export function StackedBarChart({
  data,
  segments,
  width,
  height,
  yTicks = 4,
  margins,
  ariaLabel,
}: {
  /** Category labels + row totals (the x axis and the tooltip headline). */
  data: CategoryDatum[];
  /** One stack layer; values[i] belongs to data[i]. */
  segments: { id: string; label: string; values: number[] }[];
  width: number;
  height: number;
  yTicks?: number;
  margins?: ChartMargins;
  ariaLabel: string;
}) {
  const rawId = useId();
  const anim = `sb${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const { active, toggle } = useActiveSeries(segments.map((s) => s.id));
  const [hover, setHover] = useState<HoverState | null>(null);

  /* Colors bind to the segment's original slot, muted or not. */
  const palette = useMemo(
    () =>
      new Map(
        segments.map((s, i) => [s.id, { var: chartColorVar(i), token: chartColorToken(i) }]),
      ),
    [segments],
  );
  const visible = useMemo(
    () => segments.filter((s) => active.has(s.id)),
    [segments, active],
  );

  const maxTotal = useMemo(
    () =>
      data.reduce(
        (m, _, ci) =>
          Math.max(
            m,
            visible.reduce((sum, s) => sum + (s.values[ci] ?? 0), 0),
          ),
        0,
      ),
    [data, visible],
  );

  const m = margins ?? { top: 10, right: 8, bottom: 24, left: 36 };

  return (
    <div>
      <style>{`
@keyframes ${anim}-col { from { transform: scaleY(0.001); } }
.${anim}-col { transform-box: fill-box; transform-origin: bottom; animation: ${anim}-col .55s cubic-bezier(.2,.8,.2,1) both; }
@media (prefers-reduced-motion: reduce) { .${anim}-col { animation: none; } }
      `}</style>
      <ChartLegend
        series={segments.map((s) => ({
          id: s.id,
          label: s.label,
          colorToken: palette.get(s.id)?.token,
        }))}
        active={active}
        onToggle={toggle}
        className="mb-2"
      />
      <div className="relative">
        <ChartFrame width={width} height={height} margins={m} ariaLabel={ariaLabel}>
          {(dims) => {
            const valueTicks = niceTicks(0, Math.max(1, maxTotal), yTicks);
            const top = valueTicks[valueTicks.length - 1] ?? 1;
            const yScale = linearScale([0, top], [dims.innerH, 0]);
            const scale = bandScale(data.length, [0, dims.innerW], 0.38);
            const stride = Math.max(1, Math.ceil(26 / (dims.innerW / Math.max(1, data.length))));

            /* Pre-compute each column's stack edges so hover hit-testing,
               rendering, and the tooltip all agree on one truth. */
            const stacks = data.map((d, ci) => {
              let cumulative = 0;
              const parts = visible.map((s) => {
                const v = s.values[ci] ?? 0;
                const bottom = cumulative;
                cumulative += v;
                return { seg: s, y: yScale(cumulative), h: Math.max(0, yScale(bottom) - yScale(cumulative)), v };
              });
              return { datum: d, parts, total: cumulative };
            });

            const onMove = (e: MouseEvent<SVGRectElement>, ci: number) => {
              const r = e.currentTarget.getBoundingClientRect();
              const vy = ((e.clientY - r.top) / r.height) * dims.innerH;
              const stack = stacks[ci];
              /* Which segment does the pointer's y fall inside? */
              let si = stack.parts.length - 1;
              for (let k = 0; k < stack.parts.length; k++) {
                if (vy >= stack.parts[k].y) {
                  si = k;
                  break;
                }
              }
              setHover({
                si,
                xPct: ((dims.left + scale.band(ci) + scale.bandWidth / 2) / width) * 100,
                yPct:
                  (stack.parts.length > 0 ? yScale(stack.total) : dims.innerH) /
                  height *
                  100,
                title: stack.datum.label,
                rows: [
                  ...stack.parts.map((p) => ({
                    label: p.seg.label,
                    value: formatCompact(p.v),
                  })),
                  { label: "Total", value: formatCompact(stack.total) },
                ],
              });
            };

            return (
              <g>
                <ChartGridlines dims={dims} ticks={valueTicks.map((t) => yScale(t))} orient="y" />
                {valueTicks.map((t) => (
                  <ChartAxisLabel
                    key={t}
                    x={dims.left - 8}
                    y={yScale(t) + 3}
                    text={formatCompact(t)}
                    anchor="end"
                  />
                ))}

                {stacks.map((stack, ci) => {
                  const x = scale.band(ci);
                  const w = scale.bandWidth;
                  const hoveredSi = hover ? hover.si : undefined;
                  const dim = (k: number) =>
                    hoveredSi != null && hoveredSi !== k ? "opacity-40" : "opacity-100";
                  return (
                    <g
                      key={stack.datum.label}
                      className={`${anim}-col`}
                      style={{ animationDelay: `${ci * 40}ms` }}
                    >
                      {stack.parts.map((p, k) => {
                        const color = palette.get(p.seg.id)?.var ?? "var(--ring)";
                        const isTopOfStack = k === stack.parts.length - 1;
                        return isTopOfStack ? (
                          <path
                            key={p.seg.id}
                            d={barPath(x, p.y, w, Math.max(1, p.h), Math.min(3, w / 2))}
                            fill={color}
                            fillOpacity={0.82}
                            className={cn("transition-opacity duration-200 ease-out", dim(k))}
                          />
                        ) : (
                          <rect
                            key={p.seg.id}
                            x={x}
                            y={p.y}
                            width={w}
                            height={Math.max(1, p.h)}
                            fill={color}
                            fillOpacity={0.62}
                            className={cn("transition-opacity duration-200 ease-out", dim(k))}
                          />
                        );
                      })}
                      {ci % stride === 0 && (
                        <ChartAxisLabel
                          x={x + w / 2}
                          y={dims.top + dims.innerH + 13}
                          text={truncateLabel(
                            stack.datum.label,
                            Math.floor((scale.step * stride * 0.92) / 5.4),
                          )}
                          anchor="middle"
                        />
                      )}
                      <rect
                        x={x}
                        y={dims.top}
                        width={w}
                        height={dims.innerH}
                        fill="transparent"
                        onMouseMove={(e) => onMove(e, ci)}
                        onMouseLeave={() => setHover(null)}
                      />
                    </g>
                  );
                })}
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
