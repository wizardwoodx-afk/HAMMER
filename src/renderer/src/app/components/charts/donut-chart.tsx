"use client";

import { useId, useMemo, useState } from "react";
import {
  ChartFrame,
  chartColorToken,
  chartColorVar,
} from "./chart-frame";
import { ChartLegend, useActiveSeries } from "./chart-legend";
import { ChartTooltip, type TooltipRow } from "./chart-tooltip";
import { arcPath, formatCompact } from "./scales";
import type { ChartMargins, PieDatum } from "./types";

/* ============================================================================
   CHARTS — DONUT CHART · SHARE, WITHOUT THE PIE NOISE
   ----------------------------------------------------------------------------
   Annular sectors from arcPath, riding the token color wheel with a hairline
   gap between slices. Hover a sector and it swells 3% around its own centroid
   while the center reads the slice; leave it and the center reads the whole.
   The legend beneath mutes slices — pull one and the shares re-sum honestly.
   ========================================================================= */

const GAP_DEGREES = 1.6;

interface HoverState {
  xPct: number;
  yPct: number;
  title: string;
  rows: TooltipRow[];
}

export function DonutChart({
  data,
  width,
  height,
  thickness = 22,
  centerLabel,
  centerValue,
  margins,
  ariaLabel,
}: {
  data: PieDatum[];
  width: number;
  height: number;
  thickness?: number;
  centerLabel?: string;
  centerValue?: string;
  margins?: ChartMargins;
  ariaLabel: string;
}) {
  const rawId = useId();
  const anim = `dc${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const [hover, setHover] = useState<HoverState | null>(null);
  const [hoveredSlice, setHoveredSlice] = useState<number | null>(null);

  const ids = useMemo(() => data.map((_, i) => `slice-${i}`), [data]);
  const { active, toggle } = useActiveSeries(ids);
  const visible = useMemo(
    () => data.map((d, i) => ({ d, i })).filter(({ i }) => active.has(ids[i])),
    [data, active, ids],
  );
  const total = visible.reduce((s, v) => s + v.d.value, 0);

  const m = margins ?? { top: 6, right: 6, bottom: 6, left: 6 };

  /* The center reads the hovered slice when there is one, the whole otherwise. */
  const center = (() => {
    const hovered = hoveredSlice != null ? data[hoveredSlice] : null;
    if (hovered) {
      const share = total > 0 ? Math.round((hovered.value / total) * 100) : 0;
      return { value: formatCompact(hovered.value), label: `${hovered.label} · ${share}%` };
    }
    return {
      value: centerValue ?? (total > 0 ? formatCompact(total) : "—"),
      label: centerLabel ?? "",
    };
  })();

  return (
    <div>
      <style>{`
@keyframes ${anim}-in { from { opacity: 0; } }
.${anim}-in { animation: ${anim}-in .5s ease-out both; }
@media (prefers-reduced-motion: reduce) { .${anim}-in { animation: none; } }
      `}</style>
      <div className="relative">
        <ChartFrame width={width} height={height} margins={m} ariaLabel={ariaLabel}>
          {(dims) => {
            const cx = dims.left + dims.innerW / 2;
            const cy = dims.top + dims.innerH / 2;
            const rOuter = Math.min(dims.innerW, dims.innerH) / 2;
            const rInner = Math.max(0, rOuter - thickness);

            let angle = -90;
            return (
              <g>
                {visible.map(({ d, i }, vi) => {
                  const sweep = total > 0 ? (d.value / total) * 360 : 0;
                  const gap =
                    visible.length > 1 && sweep > GAP_DEGREES * 2 ? GAP_DEGREES / 2 : 0;
                  const a0 = angle + gap;
                  const a1 = angle + sweep - gap;
                  angle += sweep;
                  if (a1 <= a0) return null;

                  /* The computed centroid is the sector's scale origin —
                     hovering swells outward from its own center of mass. */
                  const mid = ((a0 + a1) / 2) * (Math.PI / 180);
                  const rr = (rOuter + rInner) / 2;
                  const ox = cx + rr * Math.cos(mid);
                  const oy = cy + rr * Math.sin(mid);
                  const color = chartColorVar(i);

                  return (
                    <g
                      key={ids[i]}
                      className={`${anim}-in transition-transform duration-200 ease-out`}
                      style={{
                        transformOrigin: `${ox}px ${oy}px`,
                        transform: hoveredSlice === i ? "scale(1.03)" : "scale(1)",
                        animationDelay: `${vi * 70}ms`,
                      }}
                    >
                      <path
                        d={arcPath(cx, cy, rOuter, rInner, a0, a1)}
                        fill={color}
                        fillOpacity={hoveredSlice === i ? 1 : 0.85}
                        stroke="none"
                        onMouseEnter={() => {
                          setHoveredSlice(i);
                          setHover({
                            xPct: (ox / width) * 100,
                            yPct: (oy / height) * 100,
                            title: d.label,
                            rows: [
                              { label: "Value", value: formatCompact(d.value) },
                              {
                                label: "Share",
                                value: total > 0
                                  ? `${Math.round((d.value / total) * 100)}%`
                                  : "0%",
                              },
                            ],
                          });
                        }}
                        onMouseLeave={() => {
                          setHoveredSlice(null);
                          setHover(null);
                        }}
                      />
                    </g>
                  );
                })}

                {/* the center read-out — the donut's whole point */}
                <g pointerEvents="none">
                  <text
                    x={cx}
                    y={cy + 3}
                    textAnchor="middle"
                    fill="var(--foreground)"
                    className="text-[length:var(--t-15)] font-semibold tabular-nums"
                  >
                    {center.value}
                  </text>
                  {center.label && (
                    <text
                      x={cx}
                      y={cy + 17}
                      textAnchor="middle"
                      fill="var(--muted-foreground)"
                      className="text-[length:var(--t-11)]"
                    >
                      {center.label}
                    </text>
                  )}
                </g>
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
          flip={(hover?.yPct ?? 50) < 30}
        />
      </div>
      <ChartLegend
        series={data.map((d, i) => ({
          id: ids[i],
          label: d.label,
          colorToken: chartColorToken(i),
        }))}
        active={active}
        onToggle={toggle}
        className="mt-3"
      />
    </div>
  );
}
