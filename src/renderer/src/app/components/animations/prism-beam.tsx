"use client";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   PrismBeam — a thin beam that sweeps across and splits into three
   spectral strands.
   ----------------------------------------------------------------------------
   One hairline track; three strands in ring / warning / success tones leave
   the prism at staggered moments and cross the frame in opacity-staggered
   formation. Built for section reveals — lay it under a headline or along a
   divider and let it run.
   ========================================================================= */

export interface PrismBeamProps {
  /** Sweep period in seconds. Default 4.2. */
  period?: number;
  className?: string;
}

/** The three spectral tones, in exit order. */
const STRANDS = [
  { color: "var(--ring)", delay: 0 },
  { color: "var(--warning)", delay: 0.14 },
  { color: "var(--success)", delay: 0.28 },
] as const;

export function PrismBeam({ period = 4.2, className }: PrismBeamProps) {
  const reduced = useAppReducedMotion();

  return (
    <span
      role="img"
      aria-label="prism beam"
      className={cn(
        "relative block h-[3px] w-full overflow-hidden rounded-full",
        className,
      )}
    >
      {/* the faint track the strands travel along */}
      <span className="absolute inset-0 rounded-full bg-border/60" />
      {reduced ? (
        /* static: the three strands resting side by side */
        STRANDS.map((s, i) => (
          <span
            key={s.color}
            className="absolute inset-y-0 rounded-full"
            style={{
              left: `${12 + i * 30}%`,
              width: "26%",
              background: `linear-gradient(90deg, transparent, ${s.color})`,
            }}
          />
        ))
      ) : (
        STRANDS.map((s) => (
          <span
            key={s.color}
            className="absolute inset-y-0 left-0 block w-[26%] rounded-full"
            style={{
              background: `linear-gradient(90deg, transparent 8%, color-mix(in oklch, ${s.color} 90%, transparent) 82%, ${s.color})`,
              boxShadow: `0 0 8px -1px color-mix(in oklch, ${s.color} 45%, transparent)`,
              animation: `prism-sweep ${period}s var(--ease-swift) ${s.delay}s infinite`,
            }}
          />
        ))
      )}
    </span>
  );
}
