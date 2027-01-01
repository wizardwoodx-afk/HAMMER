"use client";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { LoaderStage, SPEED, TONE_CLASSES, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/** Blob keyframes — every step keeps the same 8-value border-radius shape. */
const RADII = [
  "40% 60% 56% 44% / 46% 54% 46% 54%",
  "56% 44% 42% 58% / 58% 42% 60% 40%",
  "44% 56% 60% 40% / 42% 58% 44% 56%",
  "40% 60% 56% 44% / 46% 54% 46% 54%",
];

/** Token gradient per tone — molten primary→success blend by default. */
const TONE_GRADIENT = {
  primary: "from-primary to-success",
  muted: "from-muted-foreground to-muted-foreground/60",
  success: "from-success to-primary",
} as const;

/**
 * MorphOrbLoader — a molten orb breathing between blob radii while it
 * slowly rotates, haloed by a soft glow that swells in counterphase.
 */
export function MorphOrbLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const glowClass = cn("absolute rounded-full", TONE_CLASSES[tone].bg);

  return (
    <LoaderStage name="morph orb" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {/* soft glow behind the orb */}
        <div
          className={cn(glowClass, "opacity-30")}
          style={{
            inset: "-14%",
            filter: `blur(${Math.max(3, size * 0.16)}px)`,
          }}
        />
        <div className="absolute inset-[17%]">
          {reduce ? (
            <div
              className={cn("h-full w-full bg-linear-to-br", TONE_GRADIENT[tone])}
              style={{ borderRadius: RADII[0] }}
            />
          ) : (
            <motion.div
              className={cn("h-full w-full bg-linear-to-br", TONE_GRADIENT[tone])}
              animate={{ borderRadius: RADII, rotate: 360 }}
              transition={{
                borderRadius: {
                  duration: 7 * mult,
                  ease: "easeInOut",
                  repeat: Infinity,
                },
                rotate: { duration: 15 * mult, ease: "linear", repeat: Infinity },
              }}
            />
          )}
        </div>
      </div>
    </LoaderStage>
  );
}
