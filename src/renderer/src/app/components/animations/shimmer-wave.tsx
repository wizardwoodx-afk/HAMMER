"use client";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   ShimmerWave — a row of bars carrying a traveling amplitude wave.
   ----------------------------------------------------------------------------
   The house wave-bar breathe, phase-shifted per bar: a pure sine walking
   left-to-right down the row, forever. Not an equalizer (random clocks) —
   one wave, one source, one direction. For "energy is moving through here".
   ========================================================================= */

export interface ShimmerWaveProps {
  /** Bar count. Default 9. */
  bars?: number;
  /** Row height in px. Default 18. */
  height?: number;
  /** Seconds per wave cycle. Default 1.6. */
  period?: number;
  /** Bar color — defaults to currentColor. */
  color?: string;
  className?: string;
}

export function ShimmerWave({
  bars = 9,
  height = 18,
  period = 1.6,
  color,
  className,
}: ShimmerWaveProps) {
  const reduced = useAppReducedMotion();
  const count = Math.max(2, Math.round(bars));

  return (
    <span
      role="img"
      aria-label="shimmer wave"
      className={cn("inline-flex items-end gap-[3px]", className)}
      style={{ height }}
    >
      {Array.from({ length: count }, (_, i) => {
        /* the phase offset — a wave traveling one full wavelength across the row */
        const phase = -((i / count) * period);
        /* reduced-motion: freeze the wave mid-travel as a static gradient of heights */
        const frozenScale = 0.3 + 0.7 * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / count));
        return (
          <span
            key={i}
            className="w-[3px] rounded-full"
            style={{
              height: "100%",
              background: color ?? "currentColor",
              transformOrigin: "bottom",
              ...(reduced
                ? { transform: `scaleY(${frozenScale.toFixed(3)})` }
                : {
                    animation: `wave-bar ${period}s ease-in-out ${phase.toFixed(3)}s infinite`,
                  }),
            }}
          />
        );
      })}
    </span>
  );
}
