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

const CYCLE = 1.5;
const PARKED_LEFT = ["12%", "46%", "74%"];

/**
 * StreamLoader — the "agent is composing tokens" state: three token
 * dashes stream down a hairline track into a gently blinking `»` bracket.
 */
export function StreamLoader({
  size = 48,
  speed = "normal",
  tone = "primary",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage
      name="stream"
      aspect={1.7}
      size={size}
      speed={speed}
      tone={tone}
      {...rest}
    >
      <div className="flex h-full w-full items-center gap-[7%]">
        <div className="relative h-full flex-1">
          {/* hairline track */}
          <span className="absolute inset-x-0 top-1/2 h-[5%] -translate-y-1/2 rounded-full bg-border" />
          {reduce
            ? PARKED_LEFT.map((left, i) => (
                <span
                  key={i}
                  className={cn(
                    "absolute top-1/2 h-[150%] w-[14%] -translate-y-1/2 rounded-full",
                    TONE_CLASSES[tone].bg,
                  )}
                  style={{ left, opacity: 0.9 - i * 0.28 }}
                />
              ))
            : [0, 1, 2].map((i) => (
                <motion.span
                  key={i}
                  className={cn(
                    "absolute top-1/2 h-[150%] w-[14%] -translate-y-1/2 rounded-full",
                    "shadow-[0_0_8px_var(--glow)]",
                    TONE_CLASSES[tone].bg,
                  )}
                  animate={{
                    left: ["-16%", "106%"],
                    opacity: [0, 1, 1, 0],
                  }}
                  transition={{
                    duration: CYCLE * mult,
                    delay: i * 0.5 * mult,
                    left: { times: [0, 1] },
                    opacity: { times: [0, 0.14, 0.86, 1] },
                    ease: "easeInOut",
                    repeat: Infinity,
                  }}
                />
              ))}
        </div>
        {reduce ? (
          <span
            className="font-mono font-semibold leading-none"
            style={{ fontSize: size * 0.36 }}
          >
            »
          </span>
        ) : (
          <motion.span
            className="font-mono font-semibold leading-none"
            style={{ fontSize: size * 0.36 }}
            animate={{ opacity: [0.35, 1, 0.35] }}
            transition={{
              duration: 1.8 * mult,
              ease: "easeInOut",
              repeat: Infinity,
            }}
          >
            »
          </motion.span>
        )}
      </div>
    </LoaderStage>
  );
}
