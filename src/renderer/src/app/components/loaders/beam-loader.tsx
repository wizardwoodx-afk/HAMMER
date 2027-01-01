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

const CYCLE = 1.6;

/**
 * BeamLoader — an energy packet racing along a hairline between two node
 * terminals, glowing as it travels and fading out at both ends.
 */
export function BeamLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const nodeClass = cn(
    "aspect-square w-[10%] rounded-full border border-current/40 bg-card",
  );

  return (
    <LoaderStage name="beam" size={size} speed={speed} tone={tone} {...rest}>
      <div className="flex h-full w-full items-center gap-[5%]">
        <span
          className={cn(nodeClass, !reduce && "animate-pulse-dot")}
          style={reduce ? undefined : { animationDuration: `${2 * mult}s` }}
        />
        <div className="relative h-[6%] flex-1 rounded-full bg-border">
          {reduce ? (
            <span
              className={cn(
                "absolute left-[38%] top-1/2 h-[240%] w-[24%] -translate-y-1/2 rounded-full",
                TONE_CLASSES[tone].bg,
              )}
            />
          ) : (
            <motion.span
              className={cn(
                "absolute left-0 top-1/2 h-[240%] w-[24%] -translate-y-1/2 rounded-full",
                "shadow-[0_0_9px_var(--glow)]",
                TONE_CLASSES[tone].bg,
              )}
              animate={{ left: ["-26%", "108%"], opacity: [0, 1, 1, 0] }}
              transition={{
                duration: CYCLE * mult,
                left: { times: [0, 1] },
                opacity: { times: [0, 0.12, 0.88, 1] },
                ease: "easeInOut",
                repeat: Infinity,
              }}
            />
          )}
        </div>
        <span
          className={cn(nodeClass, !reduce && "animate-pulse-dot")}
          style={reduce ? undefined : { animationDuration: `${2 * mult}s` }}
        />
      </div>
    </LoaderStage>
  );
}
