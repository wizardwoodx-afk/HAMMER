"use client";

/* ============================================================================
   ATELIER · DATA VIZ (round seventeen)
   ----------------------------------------------------------------------------
   Two honest little instruments, fed only real numbers:

     MiniBars — a row of bars that grow from the baseline in a cascade.
       The peak bar burns brighter; today's bar is ringed. The whole row
       carries one spoken summary (role="img" + aria-label), so the chart
       never depends on colour or height alone.
     ProgressOrbit — a value (0–100) drawn as a ring of light around its
       own number. The number is text; the ring is decoration, and the
       wrapper says the value out loud.

   No fake series, no invented trends: callers pass the numbers they
   already have (session counts, shares, completion), or nothing renders.
   ========================================================================= */

import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function MiniBars({
  values,
  label,
  labels,
  todayIndex,
  className,
}: {
  /** the real series, in order */
  values: number[];
  /** spoken name of what the bars count, e.g. "Sessions per day" */
  label: string;
  /** optional per-bar captions (weekday initials, months…) */
  labels?: string[];
  /** index of the current bar, drawn stronger */
  todayIndex?: number;
  className?: string;
}) {
  if (values.length === 0) return null;
  const max = Math.max(...values, 1);
  const peak = Math.max(...values);
  const spoken = values
    .map((v, i) => (labels?.[i] ? `${labels[i]}: ${v}` : `${v}`))
    .join(", ");
  return (
    <div
      className={cn("atelier-minibars", className)}
      role="img"
      aria-label={`${label}: ${spoken}`}
    >
      {values.map((value, i) => (
        <div
          key={i}
          className="atelier-minibar-col"
          data-today={todayIndex === i ? "" : undefined}
          data-peak={value === peak && peak > 0 ? "" : undefined}
        >
          <span className="atelier-minibar-val" aria-hidden>
            {value}
          </span>
          <span className="atelier-minibar-track" aria-hidden>
            <span
              className="atelier-minibar"
              style={
                {
                  height: `${Math.max(6, (value / max) * 100)}%`,
                  "--i": i,
                } as CSSProperties
              }
            />
          </span>
          {labels?.[i] != null && (
            <span className="atelier-minibar-lab" aria-hidden>
              {labels[i]}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function ProgressOrbit({
  value,
  label,
  size = 76,
  stroke = 7,
  className,
  children,
}: {
  /** 0–100, clamped; the ring and the spoken label both use it */
  value: number;
  /** what the percentage is of, e.g. "of sessions completed" */
  label: string;
  size?: number;
  stroke?: number;
  className?: string;
  children?: ReactNode;
}) {
  const clamped = Math.max(0, Math.min(100, value));
  const radius = size / 2 - stroke / 2 - 2;
  const circumference = 2 * Math.PI * radius;
  const center = size / 2;
  return (
    <div
      className={cn("atelier-orbit-ring", className)}
      style={{ width: size, height: size }}
      role="img"
      aria-label={`${Math.round(clamped)}% ${label}`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle
          className="atelier-ring-track"
          cx={center}
          cy={center}
          r={radius}
          strokeWidth={stroke}
        />
        <circle
          className="atelier-ring-value"
          cx={center}
          cy={center}
          r={radius}
          strokeWidth={stroke}
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - clamped / 100)}
        />
      </svg>
      <div className="atelier-ring-center" aria-hidden>
        {children ?? (
          <span className="text-[length:var(--t-14)] font-semibold tabular-nums text-foreground">
            {Math.round(clamped)}%
          </span>
        )}
      </div>
    </div>
  );
}
