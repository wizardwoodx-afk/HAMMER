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

/** Text-line widths, varied like a paragraph skeleton. */
const LINE_WIDTHS = [0.86, 0.62, 0.76, 0.44];
/** Normalized moment the scan bar crosses each line's center. */
const LINE_HITS = [0.02, 0.25, 0.5, 0.74];
const CYCLE = 2.4;

/**
 * ScanLineLoader — muted text lines with a bright scan bar sweeping
 * down them; each line flares exactly as the bar passes over it.
 */
export function ScanLineLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const travel = size * 0.8 * 0.87;

  return (
    <LoaderStage name="scan line" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        <div className="absolute inset-x-[6%] inset-y-[10%] flex flex-col justify-between">
          {LINE_WIDTHS.map((width, i) => {
            const hit = LINE_HITS[i];
            const overlayClass = cn(
              "absolute inset-0 rounded-full",
              TONE_CLASSES[tone].bg,
            );
            if (reduce) {
              return (
                <span
                  key={i}
                  className="relative h-[11%] rounded-full bg-muted-foreground/25"
                  style={{ width: `${width * 100}%` }}
                >
                  <span
                    className={overlayClass}
                    style={{ opacity: 0.1 + 0.75 * (i / 3) }}
                  />
                </span>
              );
            }
            return (
              <span
                key={i}
                className="relative h-[11%] rounded-full bg-muted-foreground/25"
                style={{ width: `${width * 100}%` }}
              >
                <motion.span
                  className={overlayClass}
                  animate={{ opacity: [0, 0, 0.95, 0, 0] }}
                  transition={{
                    duration: CYCLE * mult,
                    times: [
                      0,
                      Math.max(0, hit - 0.06),
                      hit,
                      Math.min(1, hit + 0.06),
                      1,
                    ],
                    ease: "linear",
                    repeat: Infinity,
                  }}
                />
              </span>
            );
          })}

          {/* the scan bar */}
          {reduce ? null : (
            <motion.span
              className={cn(
                "absolute left-[-3%] right-[-3%] top-0 h-[13%] rounded-full",
                "shadow-[0_0_10px_var(--glow)]",
                TONE_CLASSES[tone].bg,
              )}
              animate={{
                y: [0, travel, travel],
                opacity: [0, 1, 1, 0, 0],
              }}
              transition={{
                duration: CYCLE * mult,
                y: { times: [0, 0.74, 1] },
                opacity: { times: [0, 0.05, 0.72, 0.84, 1] },
                ease: "easeInOut",
                repeat: Infinity,
              }}
            />
          )}
        </div>
      </div>
    </LoaderStage>
  );
}
