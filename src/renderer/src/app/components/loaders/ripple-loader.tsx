"use client";

import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  LoaderStage,
  SPEED,
  TONE_CLASSES,
  type LoaderProps,
} from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const CYCLE = 1.8;
const STAGGER = 0.6;
const RINGS = [0, 1, 2];
const STATIC_SCALES = [0.52, 0.94, 1.36];
const STATIC_OPACITY = [0.65, 0.38, 0.16];

/**
 * RippleLoader — three concentric rings expanding out of a steady
 * center dot, staggered so a ripple is always mid-bloom.
 */
export function RippleLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const ringClass = cn("absolute inset-0 rounded-full border border-current");
  const ringWidth = Math.max(1.5, size * 0.055);

  return (
    <LoaderStage name="ripple" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {RINGS.map((i) =>
          reduce ? (
            <span
              key={i}
              className={ringClass}
              style={{
                borderWidth: ringWidth,
                transform: `scale(${STATIC_SCALES[i]})`,
                opacity: STATIC_OPACITY[i],
              }}
            />
          ) : (
            <motion.span
              key={i}
              className={ringClass}
              style={{ borderWidth: ringWidth }}
              animate={{ scale: [0.4, 1.6], opacity: [1, 0] }}
              transition={{
                duration: CYCLE * mult,
                delay: i * STAGGER * mult,
                ease: "easeOut",
                repeat: Infinity,
              }}
            />
          ),
        )}
        <span
          className={cn(
            "absolute left-1/2 top-1/2 w-[14%] -translate-x-1/2 -translate-y-1/2 rounded-full",
            TONE_CLASSES[tone].bg,
          )}
          style={{ aspectRatio: "1 / 1" }}
        />
      </div>
    </LoaderStage>
  );
}
