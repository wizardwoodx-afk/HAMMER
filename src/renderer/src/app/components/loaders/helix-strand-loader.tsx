"use client";


import { cn } from "@/lib/utils";
import { LoaderStage, SPEED, TONE_CLASSES, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const WEAVE = 1.9;
const BEADS = 4;

/**
 * HelixStrandLoader — two strands of beads weaving through each other: each
 * bead rides the axis (helix-phase, translateX oscillation) with depth
 * scaling — beads shrink and dim as they swing behind — and the two strands
 * run in perfect counter-phase. DNA, front elevation.
 */
export function HelixStrandLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const period = WEAVE * mult;
  const amp = Math.max(3, size * 0.15);
  const bead = Math.max(2.5, size * 0.095);
  const beadClass = cn("block rounded-full", TONE_CLASSES[tone].bg);

  return (
    <LoaderStage name="helix strand" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative flex h-full w-full flex-col items-center justify-around py-[4%]">
        {Array.from({ length: BEADS }, (_, i) => {
          /* the twist — phase walks down the strand */
          const twist = -(i / BEADS) * period;
          /* strand B runs a half turn against strand A */
          const counter = -(i / BEADS) * period - period / 2;

          if (reduce) {
            /* static: the double helix frozen mid-twist */
            const off = Math.cos((2 * Math.PI * i) / BEADS);
            return (
              <div key={i} className="relative flex w-full items-center justify-center">
                <span
                  className={beadClass}
                  style={{ width: bead, height: bead, transform: `translateX(${off * amp}px)`, opacity: 0.95 }}
                />
                <span
                  className={beadClass}
                  style={{ width: bead, height: bead, transform: `translateX(${-off * amp}px)`, opacity: 0.5 }}
                />
              </div>
            );
          }

          return (
            <div key={i} className="relative flex w-full items-center justify-center">
              {/* strand A */}
              <span
                className={beadClass}
                style={
                  {
                    width: bead,
                    height: bead,
                    "--hx-amp": `${amp}px`,
                    animation: `helix-phase ${period}s ease-in-out ${twist}s infinite`,
                  } as React.CSSProperties
                }
              />
              {/* strand B — counter-phase, dimmer: the far side of the helix */}
              <span
                className={beadClass}
                style={
                  {
                    width: bead,
                    height: bead,
                    "--hx-amp": `${amp}px`,
                    animation: `helix-phase ${period}s ease-in-out ${counter}s infinite`,
                    opacity: 0.65,
                  } as React.CSSProperties
                }
              />
            </div>
          );
        })}
      </div>
    </LoaderStage>
  );
}
