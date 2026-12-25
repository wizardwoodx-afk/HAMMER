"use client";

import { motion } from "framer-motion";
import { LoaderStage, SPEED, type LoaderProps } from "./_primitives";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

const CYCLE = 2.6;

/** 12 tick marks around the ring — cardinals run longer and brighter. */
const TICKS = Array.from({ length: 12 }, (_, i) => {
  const a = (i * Math.PI) / 6;
  const major = i % 3 === 0;
  const r1 = major ? 20.2 : 21.6;
  const r2 = major ? 23.6 : 23.3;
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
 * CountdownRingLoader — a progress arc sweeping a full 360° from north,
 * framed by 12 tick marks, with a pulsing dot at its heart.
 */
export function CountdownRingLoader({
  size = 48,
  speed = "normal",
  ...rest
}: LoaderProps) {
  const reduce = useAppReducedMotion() ?? false;
  const mult = SPEED[speed];

  return (
    <LoaderStage name="countdown ring" size={size} speed={speed} {...rest}>
      <svg
        viewBox="0 0 48 48"
        className="block h-full w-full"
        aria-hidden="true"
      >
        <circle
          cx="24"
          cy="24"
          r="18.5"
          fill="none"
          className="stroke-border"
          strokeWidth="2"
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
            opacity={t.major ? 0.8 : 0.45}
          />
        ))}

        {reduce ? (
          <g transform="rotate(-90 24 24)">
            <circle
              cx="24"
              cy="24"
              r="18.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeDasharray="112 4.5"
            />
            <circle cx="24" cy="24" r="2.2" fill="currentColor" />
          </g>
        ) : (
          <g transform="rotate(-90 24 24)">
            <motion.circle
              cx="24"
              cy="24"
              r="18.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              animate={{ pathLength: [0, 0, 1, 1] }}
              transition={{
                duration: CYCLE * mult,
                times: [0, 0.05, 0.88, 1],
                ease: "easeInOut",
                repeatDelay: 0.45 * mult,
                repeat: Infinity,
              }}
            />
            <motion.circle
              cx="24"
              cy="24"
              r="2.2"
              fill="currentColor"
              animate={{ scale: [1, 1.4, 1], opacity: [1, 0.5, 1] }}
              transition={{
                duration: 1.3 * mult,
                ease: "easeInOut",
                repeat: Infinity,
              }}
            />
          </g>
        )}
      </svg>
    </LoaderStage>
  );
}
