"use client";


import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const TURN = 1.15;
const GLINT = 4.6;

/**
 * GlassRingLoader — a glass ring: an arc with a deliberate gap racing the
 * perimeter (whirl), while a pair of faint highlights crosses it on a slower
 * clock, like reflections sliding over a polished rim.
 */
export function GlassRingLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const thickness = Math.max(2, size * 0.075);

  return (
    <LoaderStage name="glass ring" size={size} speed={speed} {...rest}>
      <div className="relative h-full w-full">
        {/* the glass body — a faint full ring with inner bevel */}
        <div
          className="absolute inset-[14%] rounded-full"
          style={{
            background:
              "conic-gradient(from 20deg, color-mix(in oklch, currentColor 16%, transparent), color-mix(in oklch, currentColor 4%, transparent) 40%, color-mix(in oklch, currentColor 14%, transparent) 78%, color-mix(in oklch, currentColor 4%, transparent))",
            boxShadow:
              "inset 0 1px 1px oklch(1 0 0 / 0.3), inset 0 -1px 1px oklch(0 0 0 / 0.3)",
          }}
        />

        {/* the racing arc — conic gradient with a gap, masked to the rim */}
        <div
          className="absolute inset-[14%] rounded-full"
          style={{
            background:
              "conic-gradient(from 0deg, currentColor 0deg, currentColor 255deg, transparent 255deg, transparent 360deg)",
            ...(reduce
              ? { transform: "rotate(45deg)" }
              : { animation: `whirl ${TURN * mult}s linear infinite` }),
            maskImage: `radial-gradient(farthest-side, transparent calc(100% - ${thickness}px), black calc(100% - ${thickness - 1}px))`,
            WebkitMaskImage: `radial-gradient(farthest-side, transparent calc(100% - ${thickness}px), black calc(100% - ${thickness - 1}px))`,
          }}
        />

        {/* the glass glints — two short bright arcs drifting the other way */}
        <div
          className="absolute inset-[14%] rounded-full"
          style={{
            background:
              "conic-gradient(from 150deg, transparent 0deg, oklch(1 0 0 / 0.55) 22deg, transparent 46deg, transparent 300deg)",
            ...(reduce
              ? { opacity: 0.5 }
              : {
                  animation: `whirl ${GLINT * mult}s linear infinite`,
                  animationDirection: "reverse",
                }),
            maskImage: `radial-gradient(farthest-side, transparent calc(100% - ${thickness}px), black calc(100% - ${thickness - 1}px))`,
            WebkitMaskImage: `radial-gradient(farthest-side, transparent calc(100% - ${thickness}px), black calc(100% - ${thickness - 1}px))`,
          }}
        />
      </div>
    </LoaderStage>
  );
}
