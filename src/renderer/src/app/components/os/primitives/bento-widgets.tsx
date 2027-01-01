"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/* ============================================================================
   BENTO & DOT-MATRIX INSTRUMENT PRIMITIVES
   ----------------------------------------------------------------------------
   Inspired by tactile dot-matrix readouts and high-contrast editorial cards.
   Token-only: inherits every theme automatically (Black Satin, AMOLED, Paper,
   Riptide, Venom, etc.) with zero hardcoded palettes.
   ========================================================================= */

export function BentoTile({
  children,
  tone = "surface",
  className,
}: {
  children: ReactNode;
  tone?: "surface" | "inverted";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-[22px] border p-4 transition-transform duration-150 ease-out",
        tone === "inverted"
          ? "border-foreground/15 bg-foreground text-background"
          : "border-border bg-card text-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Nothing-OS inspired horizontal dot-matrix progress bar. */
export function DotMatrixBar({
  value,
  max = 100,
  dots = 20,
  rows = 2,
  label,
  className,
}: {
  value: number;
  max?: number;
  dots?: number;
  rows?: 1 | 2 | 3;
  label?: string;
  className?: string;
}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const filled = Math.round(ratio * dots);
  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className={cn("inline-flex flex-col gap-1", className)}
    >
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex items-center gap-1" aria-hidden>
          {Array.from({ length: dots }, (_, i) => (
            <span
              key={i}
              className={cn(
                "size-1.5 rounded-full transition-colors duration-150",
                i < filled ? "bg-foreground" : "bg-muted-foreground/25",
              )}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Nothing-OS inspired vertical pill/dot meter. */
export function DotMatrixMeter({
  value,
  max = 100,
  segments = 16,
  label,
  className,
}: {
  value: number;
  max?: number;
  segments?: number;
  label?: string;
  className?: string;
}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const filled = Math.round(ratio * segments);
  return (
    <div
      role="meter"
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
      className={cn("flex h-36 w-5 flex-col justify-end gap-1", className)}
    >
      {Array.from({ length: segments }, (_, i) => {
        const fromBottom = segments - 1 - i;
        return (
          <span
            key={i}
            aria-hidden
            className={cn(
              "h-1.5 w-full rounded-full transition-colors duration-150",
              fromBottom < filled ? "bg-foreground" : "bg-muted-foreground/20",
            )}
          />
        );
      })}
    </div>
  );
}

/** High-contrast Bento card with circular SVG completion ring. */
export function RingStatCard({
  title,
  subtitle,
  value,
  max = 100,
  meta,
  tone = "surface",
  className,
}: {
  title: string;
  subtitle?: string;
  value: number;
  max?: number;
  meta?: Array<{ label: string; value: string }>;
  tone?: "surface" | "inverted";
  className?: string;
}) {
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const pct = Math.round(ratio * 100);
  const r = 20;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - ratio);

  return (
    <BentoTile tone={tone} className={cn("flex flex-col justify-between gap-4", className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[length:var(--t-15)] font-semibold tracking-tight">
            {title}
          </p>
          {subtitle && (
            <p className="mt-0.5 truncate text-[length:var(--t-12)] opacity-70">{subtitle}</p>
          )}
        </div>
        <div className="relative flex size-12 shrink-0 items-center justify-center">
          <svg viewBox="0 0 48 48" className="size-12 -rotate-90" aria-hidden>
            <circle
              cx="24"
              cy="24"
              r={r}
              fill="none"
              stroke="currentColor"
              strokeWidth="3.5"
              className="opacity-20"
            />
            <circle
              cx="24"
              cy="24"
              r={r}
              fill="none"
              stroke="currentColor"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeDasharray={circ}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-300 ease-out"
            />
          </svg>
          <span className="absolute font-mono text-[length:var(--t-11)] font-semibold tabular-nums">
            {pct}%
          </span>
        </div>
      </div>

      {meta && meta.length > 0 && (
        <div className="grid grid-cols-3 gap-2 border-t border-current/12 pt-3">
          {meta.map((item) => (
            <div key={item.label} className="min-w-0">
              <p className="truncate text-[length:var(--t-11)] opacity-60">{item.label}</p>
              <p className="truncate text-[length:var(--t-12)] font-semibold tabular-nums">
                {item.value}
              </p>
            </div>
          ))}
        </div>
      )}
    </BentoTile>
  );
}

/** High-contrast Bento pill-bar chart card. */
export function PillBarCard({
  headline,
  caption,
  bars,
  className,
}: {
  headline: string;
  caption?: string;
  /** Values 0..100 */
  bars: number[];
  className?: string;
}) {
  return (
    <BentoTile className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[length:var(--t-24)] font-bold tracking-tight tabular-nums text-foreground">
          {headline}
        </span>
      </div>
      <div className="flex h-16 items-end gap-2" aria-hidden>
        {bars.map((pct, i) => (
          <div
            key={i}
            className="relative flex h-full flex-1 items-end overflow-hidden rounded-[9px] bg-secondary/70"
          >
            <div
              className="h-full w-full origin-bottom rounded-[9px] bg-primary transition-transform duration-300 ease-out"
              style={{ transform: `scaleY(${Math.max(0.08, Math.min(1, pct / 100))})` }}
            />
          </div>
        ))}
      </div>
      {caption && (
        <p className="text-[length:var(--t-12)] text-muted-foreground">{caption}</p>
      )}
    </BentoTile>
  );
}

/** High-contrast Bento streak/activity dot calendar. */
export function DotStreakCard({
  title,
  badge,
  days,
  className,
}: {
  title: string;
  badge?: string;
  days: Array<{ label: string | number; state: "active" | "today" | "idle" }>;
  className?: string;
}) {
  return (
    <BentoTile className={cn("space-y-3", className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
          {title}
        </p>
        {badge && (
          <span className="rounded-full border border-border bg-secondary/60 px-2.5 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
            {badge}
          </span>
        )}
      </div>
      <div className="grid grid-cols-6 gap-2">
        {days.map((day, idx) => (
          <span
            key={idx}
            className={cn(
              "flex aspect-square items-center justify-center rounded-full font-mono text-[length:var(--t-11)] font-semibold tabular-nums",
              day.state === "today"
                ? "bg-foreground text-background"
                : day.state === "active"
                  ? "bg-primary/90 text-primary-foreground"
                  : "bg-secondary/60 text-muted-foreground",
            )}
          >
            {day.label}
          </span>
        ))}
      </div>
    </BentoTile>
  );
}

/** Segmented Radial Wheel / Donut score card (inspired by Wheel of Life). */
export function RadialWheelCard({
  segments,
  centerLabel,
  className,
}: {
  segments: Array<{ label: string; value: number; max?: number }>;
  centerLabel?: string;
  className?: string;
}) {
  const count = Math.max(1, segments.length);
  const cx = 110;
  const cy = 110;
  const innerR = 26;
  const maxOuterR = 96;
  const gapDeg = 4;
  const stepDeg = 360 / count;

  const avg =
    segments.length > 0
      ? (
          segments.reduce((sum, s) => sum + s.value, 0) / segments.length
        ).toFixed(1)
      : "0.0";

  const wedgePath = (i: number, rOuter: number) => {
    const a0 = ((i * stepDeg + gapDeg / 2 - 90) * Math.PI) / 180;
    const a1 = (((i + 1) * stepDeg - gapDeg / 2 - 90) * Math.PI) / 180;
    const x0 = cx + rOuter * Math.cos(a0);
    const y0 = cy + rOuter * Math.sin(a0);
    const x1 = cx + rOuter * Math.cos(a1);
    const y1 = cy + rOuter * Math.sin(a1);
    const x2 = cx + innerR * Math.cos(a1);
    const y2 = cy + innerR * Math.sin(a1);
    const x3 = cx + innerR * Math.cos(a0);
    const y3 = cy + innerR * Math.sin(a0);
    const large = stepDeg - gapDeg > 180 ? 1 : 0;
    return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${rOuter} ${rOuter} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} A ${innerR} ${innerR} 0 ${large} 0 ${x3.toFixed(1)} ${y3.toFixed(1)} Z`;
  };

  return (
    <BentoTile className={cn("si-depth-card flex flex-col items-center gap-3", className)}>
      <svg viewBox="0 0 220 220" className="w-full max-w-[240px]" role="img" aria-label="Segmented radial wheel">
        {segments.map((seg, i) => {
          const ratio = Math.max(0.12, Math.min(1, seg.value / (seg.max ?? 10)));
          const rFill = innerR + (maxOuterR - innerR) * ratio;
          return (
            <g key={seg.label}>
              <path
                d={wedgePath(i, maxOuterR)}
                className="fill-secondary/50 stroke-border/60"
                strokeWidth="1"
              />
              <path
                d={wedgePath(i, rFill)}
                className="fill-foreground/85 transition-opacity duration-150 hover:fill-primary"
              >
                <title>{`${seg.label}: ${seg.value}/${seg.max ?? 10}`}</title>
              </path>
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r={innerR - 3} className="fill-card stroke-border" strokeWidth="1" />
        <text
          x={cx}
          y={cy + 4}
          textAnchor="middle"
          className="fill-foreground font-mono text-[13px] font-semibold tabular-nums"
        >
          {centerLabel ?? avg}
        </text>
      </svg>
    </BentoTile>
  );
}

/** Layered 3D depth card with a peeking folder-style tab header. */
export function LayeredTabCard({
  tabLabel,
  badge,
  children,
  className,
}: {
  tabLabel: string;
  badge?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("relative pt-7", className)}>
      <div className="absolute left-3 right-3 top-0 flex items-center justify-between gap-2">
        <span className="inline-flex h-8 items-center rounded-t-xl border border-b-0 border-border bg-secondary/70 px-3.5 text-[length:var(--t-12)] font-semibold text-foreground">
          {tabLabel}
        </span>
        {badge && (
          <span className="inline-flex h-6 items-center rounded-full border border-border bg-primary px-2.5 font-mono text-[length:var(--t-11)] font-semibold tabular-nums text-primary-foreground">
            {badge}
          </span>
        )}
      </div>
      <div className="si-depth-card relative rounded-[20px] border border-border bg-card p-4">
        {children}
      </div>
    </div>
  );
}

/** Pitch-black Live Activity capsule with segmented progress ticks & ETA. */
export function LiveActivityCard({
  title,
  value,
  meta,
  progress = 0,
  ticks = 20,
  className,
}: {
  title: string;
  value: string;
  meta?: string;
  /** 0..100 */
  progress?: number;
  ticks?: number;
  className?: string;
}) {
  const filled = Math.round((Math.max(0, Math.min(100, progress)) / 100) * ticks);
  return (
    <div
      className={cn(
        "si-specular-rim flex flex-col gap-2.5 rounded-[22px] border border-border bg-[oklch(0.06_0_0)] px-4 py-3 text-[oklch(0.96_0_0)]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="truncate text-[length:var(--t-12)] font-medium opacity-80">
          {title}
        </span>
        <span className="shrink-0 font-mono text-[length:var(--t-13)] font-semibold tabular-nums">
          {value}
        </span>
      </div>
      <div className="flex items-center gap-1" aria-hidden>
        {Array.from({ length: ticks }, (_, i) => (
          <span
            key={i}
            className={cn(
              "h-2.5 flex-1 rounded-[2px] transition-colors duration-150",
              i < filled ? "bg-primary" : "bg-white/14",
            )}
          />
        ))}
      </div>
      {meta && (
        <span className="truncate text-[length:var(--t-11)] opacity-60">{meta}</span>
      )}
    </div>
  );
}
