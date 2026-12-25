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

const ROWS = 7;
const CYCLE = 2.2;

/** Side elevation of a double helix: two turns over the column. */
const PHASE = (Math.PI * 2 * 2) / ROWS;

/** Sample a row's sinusoid at k×90° — 5 samples close the loop seamlessly. */
function rowSamples(index: number) {
  const phase = index * PHASE;
  return Array.from({ length: 5 }, (_, k) => Math.sin(phase + k * (Math.PI / 2)));
}

/**
 * HelixLoader — two dot columns swinging in sinusoidal counterphase with
 * vertical phase offset, laced together by rungs that bloom and fade.
 */
export function HelixLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const amplitude = size * 0.27;
  const rowHeight = size / ROWS;
  const dot = size * 0.09;
  const rungHeight = Math.max(1, size * 0.035);
  const dotClass = cn("absolute rounded-full", TONE_CLASSES[tone].bg);
  const rungClass = cn("absolute rounded-full", TONE_CLASSES[tone].bg);

  return (
    <LoaderStage name="helix" size={size} speed={speed} tone={tone} {...rest}>
      <div className="relative h-full w-full">
        {/* center axis */}
        <span className="absolute inset-y-[4%] left-1/2 w-px -translate-x-1/2 bg-border" />

        {Array.from({ length: ROWS }, (_, i) => {
          const samples = rowSamples(i);
          const top = (i + 0.5) * rowHeight;
          const swing = samples.map((s) => Math.round(amplitude * s));
          const front = samples.map((s) => 0.45 + 0.55 * ((s + 1) / 2));
          const back = samples.map((s) => 0.45 + 0.55 * ((1 - s) / 2));
          const rungWidth = samples.map((s) =>
            Math.max(1, Math.round(amplitude * Math.abs(s) * 2)),
          );
          const rungOpacity = samples.map(
            (s) => 0.1 + 0.45 * Math.abs(s),
          );

          return (
            <div key={i}>
              {/* rung between the paired dots */}
              {reduce ? (
                <span
                  className={rungClass}
                  style={{
                    top: top - rungHeight / 2,
                    left: size / 2,
                    height: rungHeight,
                    width: rungWidth[0],
                    marginLeft: -rungWidth[0] / 2,
                    opacity: rungOpacity[0],
                  }}
                />
              ) : (
                <motion.span
                  className={rungClass}
                  style={{ top: top - rungHeight / 2, left: size / 2, height: rungHeight }}
                  animate={{
                    width: rungWidth,
                    marginLeft: rungWidth.map((w) => -w / 2),
                    opacity: rungOpacity,
                  }}
                  transition={{
                    duration: CYCLE * mult,
                    ease: "easeInOut",
                    repeat: Infinity,
                  }}
                />
              )}

              {/* the paired dots */}
              {[-1, 1].map((side, d) =>
                reduce ? (
                  <span
                    key={d}
                    className={dotClass}
                    style={{
                      width: dot,
                      height: dot,
                      top: top - dot / 2,
                      left: size / 2 - dot / 2,
                      transform: `translateX(${side * swing[0]}px)`,
                      opacity: d === 0 ? front[0] : back[0],
                    }}
                  />
                ) : (
                  <motion.span
                    key={d}
                    className={dotClass}
                    style={{
                      width: dot,
                      height: dot,
                      top: top - dot / 2,
                      left: size / 2 - dot / 2,
                    }}
                    animate={{
                      x: swing.map((v) => side * v),
                      opacity: d === 0 ? front : back,
                    }}
                    transition={{
                      duration: CYCLE * mult,
                      ease: "easeInOut",
                      repeat: Infinity,
                    }}
                  />
                ),
              )}
            </div>
          );
        })}
      </div>
    </LoaderStage>
  );
}
