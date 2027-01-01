"use client";


import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const SWIRL = 3.2;
const BLOOM = 3.6;

/**
 * LiquidOrbLoader — a glass orb: two blurred currents counter-swirling inside
 * (whirl, opposite directions), a rim highlight like a meniscus, and a halo
 * blooming in counterphase behind it.
 */
export function LiquidOrbLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage name="liquid orb" size={size} speed={speed} {...rest}>
      <div className="relative h-full w-full">
        {/* the breathing bloom behind the glass */}
        <div
          className="absolute inset-[-12%] rounded-full bg-current opacity-20"
          style={{
            filter: `blur(${Math.max(3, size * 0.2)}px)`,
            ...(reduce
              ? null
              : { animation: `bloom-breathe ${BLOOM * mult}s ease-in-out infinite` }),
          }}
        />

        {/* the glass orb */}
        <div
          className="absolute inset-[12%] overflow-hidden rounded-full border border-current/25"
          style={{
            background:
              "radial-gradient(circle at 32% 26%, color-mix(in oklch, currentColor 9%, transparent), transparent 58%), color-mix(in oklch, currentColor 4%, transparent)",
            boxShadow:
              "inset 0 1.5px 1px oklch(1 0 0 / 0.35), inset 0 -2px 4px oklch(0 0 0 / 0.3)",
          }}
        >
          {/* internal currents — two blurred streaks counter-swirling */}
          <div
            className="absolute inset-0"
            style={
              reduce
                ? undefined
                : { animation: `whirl ${SWIRL * mult}s linear infinite` }
            }
          >
            <span
              className="absolute left-[8%] top-[30%] block h-[34%] w-[52%] rounded-full bg-current opacity-45"
              style={{ filter: `blur(${Math.max(2, size * 0.12)}px)` }}
            />
          </div>
          <div
            className="absolute inset-0"
            style={
              reduce
                ? undefined
                : {
                    animation: `whirl ${SWIRL * mult}s linear infinite`,
                    animationDirection: "reverse",
                  }
            }
          >
            <span
              className="absolute right-[10%] top-[44%] block h-[26%] w-[46%] rounded-full bg-current opacity-30"
              style={{ filter: `blur(${Math.max(2, size * 0.14)}px)` }}
            />
          </div>

          {/* the specular pin — light on the meniscus */}
          <span
            className="absolute left-[20%] top-[14%] block h-[14%] w-[22%] rounded-full"
            style={{
              background: "oklch(1 0 0 / 0.5)",
              filter: `blur(${Math.max(0.5, size * 0.015)}px)`,
            }}
          />
        </div>
      </div>
    </LoaderStage>
  );
}
