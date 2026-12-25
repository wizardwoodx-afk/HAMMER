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

/** Static bar heights — the center bar runs the full stage. */
const HEIGHTS = [0.72, 0.86, 1, 0.86, 0.72];
const CYCLE = 1.1;

/**
 * WaveformLoader — five rounded bars pulsing on staggered sine phases;
 * the center bar is the tallest, like a voice reacting mid-thought.
 */
export function WaveformLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const barClass = cn("w-[15%] rounded-full", TONE_CLASSES[tone].bg);

  return (
    <LoaderStage name="waveform" size={size} speed={speed} tone={tone} {...rest}>
      <div className="flex h-full w-full items-center justify-center gap-[6%]">
        {HEIGHTS.map((height, i) =>
          reduce ? (
            <span
              key={i}
              className={barClass}
              style={{
                height: `${height * 100}%`,
                opacity: 0.35 + 0.65 * height,
              }}
            />
          ) : (
            <motion.span
              key={i}
              className={barClass}
              style={{ height: `${height * 100}%` }}
              animate={{ scaleY: [0.25, 1, 0.35, 0.8, 0.25] }}
              transition={{
                duration: CYCLE * mult,
                times: [0, 0.32, 0.56, 0.78, 1],
                delay: i * 0.13 * mult,
                ease: "easeInOut",
                repeat: Infinity,
              }}
            />
          ),
        )}
      </div>
    </LoaderStage>
  );
}
