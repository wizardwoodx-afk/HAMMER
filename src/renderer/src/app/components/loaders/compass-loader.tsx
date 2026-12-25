"use client";

import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const CYCLE = 2.4;

/** Needle wobble: fast seek, overshoot, settle — then re-scan. */
const SWEEP = [0, 318, 352, 344, 358];
const SWEEP_TIMES = [0, 0.5, 0.7, 0.82, 1];

/** Tick marks every 30° — cardinals run longer and brighter. */
const TICKS = Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  const major = i % 3 === 0;
  const r1 = major ? 17.6 : 19.4;
  const r2 = 21.4;
  return {
    key: i,
    major,
    x1: 24 + r1 * Math.sin(a),
    y1: 24 - r1 * Math.cos(a),
    x2: 24 + r2 * Math.sin(a),
    y2: 24 - r2 * Math.cos(a),
  };
});

/**
 * CompassLoader — a schematic dial with 30° ticks; the needle seeks,
 * overshoots by a few degrees and wobbles to rest before scanning again.
 */
export function CompassLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage name="compass" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        <circle
          cx="24"
          cy="24"
          r="21.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1"
          opacity="0.22"
        />
        {TICKS.map((t) => (
          <line
            key={t.key}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            stroke="currentColor"
            strokeWidth={t.major ? 1.3 : 1}
            opacity={t.major ? 0.75 : 0.4}
          />
        ))}

        {reduce ? (
          <g transform="rotate(44 24 24)">
            <path d="M24 8.5 L25.6 24 H22.4 Z" fill="currentColor" />
            <path
              d="M24 39.5 L25.6 24 H22.4 Z"
              fill="currentColor"
              opacity="0.32"
            />
          </g>
        ) : (
          <motion.g
            animate={{ rotate: SWEEP }}
            transition={{
              duration: CYCLE * mult,
              times: SWEEP_TIMES,
              ease: "easeInOut",
              repeatDelay: 0.9 * mult,
              repeat: Infinity,
            }}
          >
            <path d="M24 8.5 L25.6 24 H22.4 Z" fill="currentColor" />
            <path
              d="M24 39.5 L25.6 24 H22.4 Z"
              fill="currentColor"
              opacity="0.32"
            />
          </motion.g>
        )}

        {/* pivot cap */}
        <circle
          cx="24"
          cy="24"
          r="2.3"
          className="fill-card"
          stroke="currentColor"
          strokeWidth="1.4"
        />
      </svg>
    </LoaderStage>
  );
}
