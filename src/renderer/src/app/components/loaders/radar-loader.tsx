"use client";

import { useId } from "react";
import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const CYCLE = 2.8;

/** Blip positions + the sweep fraction at which the beam first hits them. */
const BLIPS = [
  { cx: 31.5, cy: 14.5, at: 0.106 },
  { cx: 16, cy: 31, at: 0.636 },
] as const;

/**
 * RadarLoader — a schematic radar: range rings and crosshairs, a sweeping
 * beam with a gradient trail, and two blips that flare exactly as the
 * beam passes over them.
 */
export function RadarLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];
  const uid = useId().replace(/:/g, "");

  return (
    <LoaderStage name="radar" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        <defs>
          <linearGradient
            id={`sweep-${uid}`}
            gradientUnits="userSpaceOnUse"
            x1="24"
            y1="3"
            x2="7.92"
            y2="10.5"
          >
            <stop offset="0%" stopColor="currentColor" stopOpacity={0.4} />
            <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
          </linearGradient>
        </defs>

        {/* range grid */}
        <circle cx="24" cy="24" r="21" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.2" />
        <circle cx="24" cy="24" r="14" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.12" />
        <circle cx="24" cy="24" r="7" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.12" />
        <line x1="24" y1="3" x2="24" y2="45" stroke="currentColor" strokeWidth="1" opacity="0.1" />
        <line x1="3" y1="24" x2="45" y2="24" stroke="currentColor" strokeWidth="1" opacity="0.1" />

        {/* sweeping beam */}
        {reduce ? (
          <g transform="rotate(45 24 24)">
            <path d="M24 24 L24 3 A21 21 0 0 0 7.92 10.5 Z" fill={`url(#sweep-${uid})`} />
            <line x1="24" y1="24" x2="24" y2="3" stroke="currentColor" strokeWidth="1.6" opacity="0.9" />
          </g>
        ) : (
          <motion.g
            animate={{ rotate: 360 }}
            transition={{
              duration: CYCLE * mult,
              ease: "linear",
              repeat: Infinity,
            }}
          >
            <circle cx="24" cy="24" r="21" fill="none" stroke="none" />
            <path d="M24 24 L24 3 A21 21 0 0 0 7.92 10.5 Z" fill={`url(#sweep-${uid})`} />
            <line x1="24" y1="24" x2="24" y2="3" stroke="currentColor" strokeWidth="1.6" opacity="0.9" />
          </motion.g>
        )}

        {/* blips */}
        {BLIPS.map((blip, i) => {
          if (reduce) {
            return (
              <circle
                key={i}
                cx={blip.cx}
                cy={blip.cy}
                r="1.8"
                fill="currentColor"
                opacity={i === 0 ? 0.75 : 0.45}
              />
            );
          }
          return (
            <g key={i}>
              <motion.circle
                cx={blip.cx}
                cy={blip.cy}
                r="3.6"
                fill="currentColor"
                animate={{ opacity: [0, 0.35, 0.15, 0, 0] }}
                transition={{
                  duration: CYCLE * mult,
                  delay: blip.at * CYCLE * mult,
                  times: [0, 0.02, 0.1, 0.26, 1],
                  ease: "linear",
                  repeat: Infinity,
                }}
              />
              <motion.circle
                cx={blip.cx}
                cy={blip.cy}
                r="1.8"
                fill="currentColor"
                animate={{
                  opacity: [0, 1, 0.55, 0, 0],
                  scale: [0.6, 1.25, 1, 1, 1],
                }}
                transition={{
                  duration: CYCLE * mult,
                  delay: blip.at * CYCLE * mult,
                  times: [0, 0.02, 0.1, 0.26, 1],
                  ease: "linear",
                  repeat: Infinity,
                }}
              />
            </g>
          );
        })}

        <circle cx="24" cy="24" r="1.6" fill="currentColor" />
      </svg>
    </LoaderStage>
  );
}
