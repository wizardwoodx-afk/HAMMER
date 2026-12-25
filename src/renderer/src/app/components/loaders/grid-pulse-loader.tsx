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

const CYCLE = 1.05;

/**
 * GridPulseLoader — a 3×3 lattice of rounded cells lighting in a diagonal
 * wave; each cell ignites `(row + col) × 90ms` after the wave crests.
 */
export function GridPulseLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const cellClass = cn("rounded-[22%]", TONE_CLASSES[tone].bg);

  return (
    <LoaderStage name="grid pulse" size={size} speed={speed} tone={tone} {...rest}>
      <div className="grid h-full w-full grid-cols-3 grid-rows-3 gap-[9%]">
        {Array.from({ length: 9 }, (_, i) => {
          const row = Math.floor(i / 3);
          const col = i % 3;
          const wave = row + col;
          if (reduce) {
            return (
              <span
                key={i}
                className={cellClass}
                style={{ opacity: 0.12 + (wave / 4) * 0.72 }}
              />
            );
          }
          return (
            <motion.span
              key={i}
              className={cellClass}
              animate={{
                opacity: [0.12, 1, 0.12],
                scale: [0.84, 1, 0.84],
              }}
              transition={{
                duration: CYCLE * mult,
                delay: wave * 0.09 * mult,
                ease: "easeInOut",
                repeat: Infinity,
              }}
            />
          );
        })}
      </div>
    </LoaderStage>
  );
}
