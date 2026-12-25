"use client";


import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const RUN = 1.9;

/** The three spectral strands — tones are theme tokens, so every theme splits its own light. */
const STRANDS = [
  { color: "var(--ring)", delay: 0 },
  { color: "var(--warning)", delay: 0.18 },
  { color: "var(--success)", delay: 0.36 },
] as const;

/**
 * PrismBarLoader — a track crossed by three spectral strands: each leaves at
 * its own moment, runs the length, and fades at the far edge — light being
 * sorted as it crosses the glass.
 */
export function PrismBarLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage name="prism bar" aspect={2.1} size={size} speed={speed} {...rest}>
      <div className="relative h-full w-full">
        {/* the track */}
        <div
          className="absolute inset-x-0 top-1/2 h-[14%] min-h-[3px] -translate-y-1/2 overflow-hidden rounded-full"
          style={{ background: "color-mix(in oklch, currentColor 12%, transparent)" }}
        >
          {reduce ? (
            /* static: three strands resting mid-track */
            STRANDS.map((s, i) => (
              <span
                key={s.color}
                className="absolute inset-y-[15%] w-[26%] rounded-full"
                style={{
                  left: `${10 + i * 26}%`,
                  background: `linear-gradient(90deg, transparent, ${s.color})`,
                }}
              />
            ))
          ) : (
            STRANDS.map((s) => (
              <span
                key={s.color}
                className="absolute inset-y-[15%] left-0 block w-[30%] rounded-full"
                style={{
                  background: `linear-gradient(90deg, transparent 4%, color-mix(in oklch, ${s.color} 90%, transparent) 84%, ${s.color})`,
                  animation: `strand-run ${RUN * mult}s var(--ease-swift) ${s.delay * mult}s infinite`,
                }}
              />
            ))
          )}
        </div>

        {/* the prism tick at the left edge — where the light enters */}
        <span
          className="absolute left-0 top-1/2 block h-[34%] w-[3.5%] min-w-[2px] -translate-y-1/2 rounded-[2px]"
          style={{ background: "currentColor", opacity: 0.45 }}
        />
      </div>
    </LoaderStage>
  );
}
