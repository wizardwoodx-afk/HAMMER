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

const CELLS = 36;
const CYCLE = 2.4;

/** Scan window: the bright head crosses cell i at this cycle fraction. */
const hitAt = (i: number) => 0.02 + (i / CELLS) * 0.7;

/**
 * PixelSortLoader — a 6×6 lattice sorted by a bright scanlight that
 * sweeps row by row, leaving a decaying trail of filled cells behind it.
 */
export function PixelSortLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const cellClass = cn("rounded-[20%]", TONE_CLASSES[tone].bg);

  return (
    <LoaderStage name="pixel sort" size={size} speed={speed} tone={tone} {...rest}>
      <div className="grid h-full w-full grid-cols-6 gap-[7%]">
        {Array.from({ length: CELLS }, (_, i) => {
          if (reduce) {
            return (
              <span
                key={i}
                className={cellClass}
                style={{ opacity: 0.08 + (i % 6) * 0.15 }}
              />
            );
          }
          const hit = hitAt(i);
          const settle = Math.max(hit + 0.03, Math.min(hit + 0.26, 0.97));
          return (
            <motion.span
              key={i}
              className={cellClass}
              animate={{ opacity: [0.05, 0.05, 1, 0.2, 0.05] }}
              transition={{
                duration: CYCLE * mult,
                times: [0, hit, Math.min(hit + 0.03, 0.94), settle, 1],
                ease: "linear",
                repeat: Infinity,
              }}
            />
          );
        })}
      </div>
    </LoaderStage>
  );
}
