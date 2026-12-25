"use client";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   AuroraSweep — a wide soft gradient band drifting slowly across the sky.
   ----------------------------------------------------------------------------
   Three tilted bands in ring / warning / success tones (theme hues — the
   graphite night sky, the ember furnace, the evergreen dawn), each blurred
   and edge-masked so light melts in from nothing and leaves to nothing.
   They pan out of phase (band-drift, alternate) so the sky never repeats.
   Absolute inset-0 — lay it behind a hero.
   ========================================================================= */

export interface AuroraSweepProps {
  /** 0–1 presence dial that scales the band opacities. Default 0.6. */
  intensity?: number;
  className?: string;
}

/** Band tones + geometry — hue comes from theme tokens, so each theme skies differently. */
const BANDS = [
  { tone: "var(--ring)", top: "-12%", height: "62%", rotate: -7, period: 17, delay: 0 },
  { tone: "var(--warning)", top: "18%", height: "70%", rotate: -4, period: 23, delay: -6 },
  { tone: "var(--success)", top: "44%", height: "56%", rotate: -10, period: 29, delay: -13 },
] as const;

export function AuroraSweep({ intensity = 0.6, className }: AuroraSweepProps) {
  const reduced = useAppReducedMotion();
  const dial = Math.min(1, Math.max(0, intensity));

  return (
    <div
      aria-hidden
      className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}
    >
      {BANDS.map((band, i) => (
        <div
          key={i}
          className="absolute -left-[18%] -right-[18%]"
          style={{
            top: band.top,
            height: band.height,
            opacity: dial,
            transform: `rotate(${band.rotate}deg)`,
            background:
              `linear-gradient(100deg, transparent 6%, color-mix(in oklch, ${band.tone} 13%, transparent) 38%, color-mix(in oklch, ${band.tone} 7%, transparent) 64%, transparent 94%)`,
            filter: "blur(26px)",
            maskImage:
              "linear-gradient(to right, transparent, black 18%, black 82%, transparent)",
            WebkitMaskImage:
              "linear-gradient(to right, transparent, black 18%, black 82%, transparent)",
            ...(reduced
              ? null
              : {
                  animation: `band-drift ${band.period}s ease-in-out ${band.delay}s infinite alternate`,
                }),
          }}
        />
      ))}
      {/* the vignette melts the bands into the page — atmosphere, not paint */}
      <div className="bg-vignette absolute inset-0" />
    </div>
  );
}
