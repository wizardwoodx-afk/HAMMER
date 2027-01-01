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

/** Bar k lights at this cycle fraction — 1→4, then the signal holds. */
const LIGHT_AT = [0.08, 0.22, 0.36, 0.5];
const HEIGHTS = [0.3, 0.5, 0.72, 1];
const CYCLE = 2.4;

/**
 * SignalBarsLoader — four bars of rising height acquiring signal one by
 * one, holding the full lock, then releasing and re-acquiring.
 */
export function SignalBarsLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const radius = Math.max(1.5, size * 0.05);

  return (
    <LoaderStage name="signal bars" size={size} speed={speed} tone={tone} {...rest}>
      <div className="flex h-full w-full items-end justify-center gap-[13%] px-[6%]">
        {HEIGHTS.map((height, i) => {
          const at = LIGHT_AT[i];
          return (
            <span
              key={i}
              className="relative w-[14%] bg-muted-foreground/30"
              style={{ height: `${height * 100}%`, borderRadius: radius }}
            >
              {reduce ? (
                <span
                  className={cn(
                    "absolute inset-0",
                    TONE_CLASSES[tone].bg,
                  )}
                  style={{ borderRadius: radius, opacity: 0.9 }}
                />
              ) : (
                <motion.span
                  className={cn("absolute inset-0", TONE_CLASSES[tone].bg)}
                  style={{ borderRadius: radius }}
                  animate={{ opacity: [0, 0, 0.95, 0.95, 0, 0] }}
                  transition={{
                    duration: CYCLE * mult,
                    times: [0, at, at + 0.07, 0.82, 0.9, 1],
                    ease: "linear",
                    repeat: Infinity,
                  }}
                />
              )}
            </span>
          );
        })}
      </div>
    </LoaderStage>
  );
}
