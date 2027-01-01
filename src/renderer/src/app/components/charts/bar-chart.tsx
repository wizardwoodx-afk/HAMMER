"use client";

import { useId, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { ChartAxisLabel, ChartFrame, ChartGridlines } from "./chart-frame";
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
   CHARTS — BAR CHART · COLUMNS OR ROWS
   ----------------------------------------------------------------------------
   One categorical measure per band, with an optional ghost bar behind each
   for the prior period (CategoryDatum.secondary). Vertical by default;
   `horizontal` turns it into ranked rows with labels in the left gutter.
   Bars grow in on mount — scaleY for columns, scaleX for rows — and every
   band carries its value to the tooltip on hover.
   ========================================================================= */

interface HoverState {
  i: number;
  xPct: number;
  yPct: number;
  title: string;
  rows: TooltipRow[];
}

export function BarChart({
  data,
  width,
  height,
  horizontal = false,
  margins,
  ariaLabel,
}: {
  data: CategoryDatum[];
  width: number;
  height: number;
  /** Rows instead of columns — labels live in the left gutter. */
  horizontal?: boolean;
  margins?: ChartMargins;
  ariaLabel: string;
}) {
  const rawId = useId();
  const anim = `bc${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const [hover, setHover] = useState<HoverState | null>(null);

  const maxValue = useMemo(
    () => data.reduce((m, d) => Math.max(m, d.value, d.secondary ?? 0), 0),
    [data],
  );

  const m = margins ?? (horizontal
    ? { top: 8, right: 16, bottom: 20, left: 64 }
    : { top: 10, right: 8, bottom: 24, left: 36 });

  const rowsFor = (d: CategoryDatum): TooltipRow[] => {
    const rows: TooltipRow[] = [{ label: "Value", value: formatCompact(d.value) }];
    if (d.secondary != null) {
      rows.push({ label: "Prior", value: formatCompact(d.secondary) });
    }
    return rows;
  };

  return (
    <div>
      <style>{`
@keyframes ${anim}-col { from { transform: scaleY(0.001); } }
@keyframes ${anim}-row { from { transform: scaleX(0.001); } }
.${anim}-col { transform-box: fill-box; transform-origin: bottom; animation: ${anim}-col .55s cubic-bezier(.2,.8,.2,1) both; }
.${anim}-row { transform-box: fill-box; transform-origin: left; animation: ${anim}-row .55s cubic-bezier(.2,.8,.2,1) both; }
@media (prefers-reduced-motion: reduce) { .${anim}-col, .${anim}-row { animation: none; } }
      `}</style>
      <div className="relative">
        <ChartFrame width={width} height={height} margins={m} ariaLabel={ariaLabel}>
          {(dims) => {
            const valueTicks = niceTicks(0, Math.max(1, maxValue), 4);
            const top = valueTicks[valueTicks.length - 1] ?? 1;
            const barFill = (i: number) =>
              cn(
                "transition-[fill] duration-200 ease-out",
                horizontal ? `${anim}-row fill-ring/55` : `${anim}-col fill-ring/55`,
                hover !== null && hover.i === i ? "fill-ring/85" : null,
              );

            /* ——— columns ——— */
            if (!horizontal) {
              const yScale = linearScale([0, top], [dims.innerH, 0]);
              const scale = bandScale(data.length, [0, dims.innerW], 0.38);
              /* Label stride widens when bands get narrow — never collide. */
              const stride = Math.max(1, Math.ceil(26 / (dims.innerW / Math.max(1, data.length))));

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

                  {data.map((d, i) => {
                    const x = scale.band(i);
                    const w = scale.bandWidth;
                    const y = yScale(d.value);
                    const h = Math.max(1, dims.innerH - y);
                    const ghostY = d.secondary != null ? yScale(d.secondary) : null;
                    return (
                      <g key={d.label}>
                        {ghostY != null && (
                          <rect
                            x={x}
                            y={ghostY}
                            width={w}
                            height={Math.max(1, dims.innerH - ghostY)}
                            rx={Math.min(2, w / 2)}
                            className="fill-secondary/60"
                            pointerEvents="none"
                            aria-hidden
                          />
                        )}
                        <path
                          d={barPath(x, y, w, h, Math.min(3, w / 2))}
                          className={barFill(i)}
                          style={{ animationDelay: `${i * 30}ms` }}
                        />
                        {i % stride === 0 && (
                          <ChartAxisLabel
                            x={x + w / 2}
                            y={dims.top + dims.innerH + 13}
                            text={truncateLabel(d.label, Math.floor((scale.step * stride * 0.92) / 5.4))}
                            anchor="middle"
                          />
                        )}
                        <rect
                          x={x}
                          y={dims.top}
                          width={w}
                          height={dims.innerH}
                          fill="transparent"
                          onMouseEnter={() =>
                            setHover({
                              i,
                              xPct: ((dims.left + x + w / 2) / width) * 100,
                              yPct: (y / height) * 100,
                              title: d.label,
                              rows: rowsFor(d),
                            })
                          }
                          onMouseLeave={() => setHover(null)}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            }

            /* ——— rows ——— */
            const xScale = linearScale([0, top], [0, dims.innerW]);
            const scale = bandScale(data.length, [0, dims.innerH], 0.42);
            const maxLabelChars = Math.floor((m.left - 10) / 5.4);

            return (
              <g>
                <ChartGridlines dims={dims} ticks={valueTicks.map((t) => xScale(t))} orient="x" />
                {valueTicks.map((t) => (
                  <ChartAxisLabel
                    key={t}
                    x={xScale(t)}
                    y={dims.top + dims.innerH + 13}
                    text={formatCompact(t)}
                    anchor="middle"
                  />
                ))}

                {data.map((d, i) => {
                  const y = scale.band(i);
                  const h = scale.bandWidth;
                  const w = Math.max(1, xScale(d.value));
                  const ghostW = d.secondary != null ? Math.max(1, xScale(d.secondary)) : null;
                  return (
                    <g key={d.label}>
                      <ChartAxisLabel
                        x={dims.left - 8}
                        y={y + h / 2 + 3}
                        text={truncateLabel(d.label, maxLabelChars)}
                        anchor="end"
                      />
                      {ghostW != null && (
                        <rect
                          x={dims.left}
                          y={y + h * 0.18}
                          width={ghostW}
                          height={h * 0.64}
                          rx={Math.min(2, h / 4)}
                          className="fill-secondary/60"
                          pointerEvents="none"
                          aria-hidden
                        />
                      )}
                      <path
                        d={barPath(dims.left, y + h * 0.18, w, h * 0.64, Math.min(3, h / 4), "right")}
                        className={barFill(i)}
                        style={{ animationDelay: `${i * 30}ms` }}
                      />
                      <rect
                        x={dims.left}
                        y={y}
                        width={dims.innerW}
                        height={h}
                        fill="transparent"
                        onMouseEnter={() =>
                          setHover({
                            i,
                            xPct: ((dims.left + w) / width) * 100,
                            yPct: ((dims.top + y + h / 2) / height) * 100,
                            title: d.label,
                            rows: rowsFor(d),
                          })
                        }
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
